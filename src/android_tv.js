'use strict';

const tls = require('node:tls');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createHash, generateKeyPairSync, randomBytes, X509Certificate } = require('node:crypto');
const protobuf = require('protobufjs');
const forge = require('node-forge');
const { problem } = require('./product_store');

const pairingType = protobuf.loadSync(path.join(__dirname, 'protocol/android-pairing.proto')).lookupType('pairing.PairingMessage');
const remoteRoot = protobuf.loadSync(path.join(__dirname, 'protocol/android-remote.proto'));
const remoteType = remoteRoot.lookupType('remote.RemoteMessage');
const keyCodes = remoteRoot.lookupEnum('remote.RemoteKeyCode').values;
const REQUESTED_FEATURES = 1 | 2 | 4 | 32 | 64 | 512;
const KEYS = { UP: 'DPAD_UP', DOWN: 'DPAD_DOWN', LEFT: 'DPAD_LEFT', RIGHT: 'DPAD_RIGHT', ENTER: 'DPAD_CENTER',
  BACK: 'BACK', HOME: 'HOME', MENU: 'MENU', VOLUMEUP: 'VOLUME_UP', VOLUMEDOWN: 'VOLUME_DOWN', MUTE: 'VOLUME_MUTE',
  CHANNELUP: 'CHANNEL_UP', CHANNELDOWN: 'CHANNEL_DOWN', PLAY: 'MEDIA_PLAY', PAUSE: 'MEDIA_PAUSE', STOP: 'MEDIA_STOP',
  NEXT: 'MEDIA_NEXT', PREVIOUS: 'MEDIA_PREVIOUS', FASTFORWARD: 'MEDIA_FAST_FORWARD', REWIND: 'MEDIA_REWIND',
  POWER: 'POWER', POWERON: 'WAKEUP', POWEROFF: 'SLEEP', DELETE: 'DEL', ACCEPT: 'ENTER', SETTINGS: 'SETTINGS' };
const ANDROID_APPS = {
  youtube: { id: 'com.google.android.youtube.tv', label: 'YouTube', link: 'https://www.youtube.com/tv' },
  netflix: { id: 'com.netflix.ninja', label: 'Netflix', link: 'https://www.netflix.com' },
  spotify: { id: 'com.spotify.tv.android', label: 'Spotify', link: 'spotify://' },
  disney: { id: 'com.disney.disneyplus', label: 'Disney+', link: 'https://www.disneyplus.com' },
  max: { id: 'com.wbd.stream', label: 'Max', link: 'https://play.max.com' },
  prime: { id: 'com.amazon.amazonvideo.livingroom', label: 'Prime', link: 'https://app.primevideo.com' },
  appletv: { id: 'com.apple.atve.androidtv.appletv', label: 'Apple TV', link: 'https://tv.apple.com' },
  settings: { id: 'settings', label: 'Ajustes' }
};

function frameReader(type, onMessage) {
  let pending = Buffer.alloc(0);
  return chunk => {
    pending = Buffer.concat([pending, chunk]);
    if (pending.length > 1024 * 1024) throw new Error('Frame too large');
    while (pending.length) {
      let size = 0, offset = 0, complete = false;
      for (; offset < Math.min(4, pending.length); offset++) {
        const byte = pending[offset];
        size += (byte & 127) * 2 ** (offset * 7);
        if (!(byte & 128)) { offset++; complete = true; break; }
      }
      if (!complete) { if (pending.length >= 4) throw new Error('Invalid frame'); return; }
      if (size > 256 * 1024) throw new Error('Frame too large');
      if (pending.length < offset + size) return;
      const payload = pending.subarray(offset, offset + size);
      pending = pending.subarray(offset + size);
      onMessage(type.decode(payload));
    }
  };
}

function certificate() {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(keys.publicKey);
  cert.serialNumber = '01' + randomBytes(15).toString('hex');
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + 10 * 365 * 86400_000);
  cert.setSubject([{ name: 'commonName', value: 'Roho' }]);
  cert.setIssuer(cert.subject.attributes);
  cert.sign(forge.pki.privateKeyFromPem(keys.privateKey), forge.md.sha256.create());
  return { key: keys.privateKey, cert: forge.pki.certificateToPem(cert) };
}

function pinDigest(local, peer, code) {
  const own = new X509Certificate(local).publicKey.export({ format: 'jwk' });
  const other = new X509Certificate(peer).publicKey.export({ format: 'jwk' });
  return createHash('sha256').update(Buffer.concat([own.n, own.e, other.n, other.e].map(value => Buffer.from(value, 'base64url'))))
    .update(Buffer.from(code.slice(2), 'hex')).digest();
}

function pairAndroid(ip, signal, onCode) {
  const credentials = certificate();
  let socket, finish, expectingCode = false, secretSent = false, attempts = 0;
  const promise = new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => finish(problem(408, 'Se acabó el tiempo. Vuelve a vincular y escribe el código del TV.')), 90_000);
    const abort = () => finish(problem(409, 'Vinculación cancelada.'));
    finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      socket?.destroy();
      if (error) reject(error); else resolve(result);
    };
    const send = value => socket.write(pairingType.encodeDelimited({ protocolVersion: 2, status: 200, ...value }).finish());
    socket = tls.connect({ host: ip, port: 6467, ...credentials, rejectUnauthorized: false, family: 4 });
    socket.setTimeout(15_000);
    socket.on('secureConnect', () => send({ pairingRequest: { serviceName: 'Roho', clientName: 'Roho' } }));
    const receive = frameReader(pairingType, message => {
      if (message.status !== 200) return finish(problem(409, 'El televisor rechazó la vinculación. Vuelve a intentarlo.'));
      if (message.pairingRequestAck) send({ pairingOption: { preferredRole: 1, inputEncodings: [{ type: 3, symbolLength: 6 }] } });
      else if (message.pairingOption) send({ pairingConfiguration: { clientRole: 1, encoding: { type: 3, symbolLength: 6 } } });
      else if (message.pairingConfigurationAck) { expectingCode = true; socket.setTimeout(0); onCode(); }
      else if (message.pairingSecretAck) {
        if (!secretSent) return finish(problem(409, 'El dispositivo no completó la verificación del código.'));
        finish(null, { certificate: credentials, fingerprint: socket.getPeerCertificate().fingerprint256 });
      }
    });
    socket.on('data', chunk => { try { receive(chunk); } catch { finish(problem(502, 'Respuesta de vinculación inválida.')); } });
    socket.on('error', () => finish(problem(503, 'No se pudo conectar con Android TV. Enciéndelo y revisa que esté en la misma red.')));
    socket.on('timeout', () => finish(problem(408, 'Android TV no respondió. Revisa su conexión.')));
    socket.on('close', () => finish(problem(409, 'El televisor cerró la vinculación. Intenta nuevamente.')));
    if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
  });
  function sendCode(raw) {
    const code = String(raw || '').trim().toUpperCase();
    if (!expectingCode || !socket || socket.destroyed) throw problem(409, 'Inicia otra vinculación para obtener el código.');
    if (!/^[A-F0-9]{6}$/.test(code)) throw problem(422, 'Escribe los seis caracteres que aparecen en el TV.');
    const hash = pinDigest(credentials.cert, socket.getPeerCertificate().raw, code);
    if (hash[0] !== parseInt(code.slice(0, 2), 16)) {
      if (++attempts >= 5) finish(problem(429, 'Demasiados intentos. Vuelve a vincular el televisor.'));
      throw problem(422, 'Ese código no coincide. Revísalo en la pantalla del TV.');
    }
    expectingCode = false;
    secretSent = true;
    socket.setTimeout(10_000);
    socket.write(pairingType.encodeDelimited({ protocolVersion: 2, status: 200, pairingSecret: { secret: hash } }).finish());
  }
  return { promise, sendCode };
}

class AndroidClient extends EventEmitter {
  constructor(device) {
    super();
    this.device = device;
    this.connected = false;
    this.power = 'unknown';
    this.volume = 0;
    this.muted = false;
    this.appId = '';
    this.keyboardFocus = false;
    this.imeCounter = 0;
    this.fieldCounter = 0;
    this.hasImeCounter = false;
    this.hasFieldCounter = false;
    this.stopped = false;
    queueMicrotask(() => this.connect());
  }
  send(payload) {
    if (!this.connected || !this.socket || this.socket.destroyed) throw problem(409, 'El dispositivo está desconectado.');
    this.socket.write(remoteType.encodeDelimited(payload).finish());
  }
  connect() {
    if (this.stopped) return;
    this.features = 0;
    this.hasImeCounter = this.hasFieldCounter = false;
    this.keyboardFocus = false;
    const socket = this.socket = tls.connect({ host: this.device.ip, port: 6466, ...this.device.certificate, rejectUnauthorized: false, family: 4 });
    socket.setNoDelay(true);
    socket.setTimeout(15_000);
    socket.on('secureConnect', () => {
      if (!this.device.fingerprint || socket.getPeerCertificate().fingerprint256 !== this.device.fingerprint) {
        this.stopped = true;
        this.emit('error', problem(409, 'La identidad del dispositivo cambió. Vincúlalo de nuevo.'));
        socket.destroy();
      }
    });
    const receive = frameReader(remoteType, message => {
      const write = data => socket.write(remoteType.encodeDelimited(data).finish());
      if (message.remoteConfigure) {
        this.features = REQUESTED_FEATURES & message.remoteConfigure.code1;
        this.capabilities = { remote: Boolean(this.features & 2), keyboard: Boolean(this.features & 4), power: Boolean(this.features & 32), apps: Boolean(this.features & 512) };
        if (!this.capabilities.remote) {
          this.stopped = true;
          this.emit('error', problem(422, 'El dispositivo no habilitó el control remoto. Revisa Android TV Remote Service.'));
          socket.destroy();
          return;
        }
        write({ remoteConfigure: { code1: this.features, deviceInfo: { model: 'Roho', vendor: 'Roho', unknown1: 1, unknown2: '1', packageName: 'roho.remote', appVersion: '1.0' } } });
      }
      if (message.remoteSetActive) {
        write({ remoteSetActive: { active: this.features } });
        if (!this.capabilities?.power && !this.connected) { this.connected = true; this.emit('connect'); this.emit('power', { state: 'unknown' }); }
      }
      if (message.remotePingRequest) write({ remotePingResponse: { val1: message.remotePingRequest.val1 } });
      if (message.remoteStart) {
        this.power = message.remoteStart.started ? 'on' : 'standby';
        if (!this.connected) { this.connected = true; this.emit('connect'); }
        this.emit('power', { state: this.power });
      }
      if (message.remoteSetVolumeLevel) {
        const volume = message.remoteSetVolumeLevel;
        this.volume = Math.round(100 * volume.volumeLevel / Math.max(1, volume.volumeMax));
        this.muted = volume.volumeMuted;
        this.emit('volume', { volume: this.volume, muted: this.muted });
      }
      if (message.remoteImeKeyInject) {
        this.appId = message.remoteImeKeyInject.appInfo?.appPackage || '';
        this.keyboardFocus = Boolean(message.remoteImeKeyInject.textFieldStatus);
        this.imeCounter = message.remoteImeKeyInject.appInfo?.counter || 0;
        this.fieldCounter = message.remoteImeKeyInject.textFieldStatus?.counterField || 0;
        this.hasImeCounter = Boolean(this.imeCounter);
        this.hasFieldCounter = Boolean(this.fieldCounter);
        this.emit('foreground', { appId: this.appId });
        this.emit('keyboard', { currentWidget: { focus: this.keyboardFocus } });
      }
      if (message.remoteImeBatchEdit) {
        if (!this.hasImeCounter) this.imeCounter = message.remoteImeBatchEdit.imeCounter;
        if (!this.hasFieldCounter) this.fieldCounter = message.remoteImeBatchEdit.fieldCounter;
      }
      if (message.remoteImeShowRequest) {
        this.keyboardFocus = true;
        if (message.remoteImeShowRequest.remoteTextFieldStatus) { this.fieldCounter = message.remoteImeShowRequest.remoteTextFieldStatus.counterField; this.hasFieldCounter = true; }
        this.emit('keyboard', { currentWidget: { focus: true } });
      }
      if (message.remoteError) this.emit('error', problem(502, 'Android TV rechazó el comando.'));
    });
    socket.on('data', chunk => { try { receive(chunk); } catch { socket.destroy(); } });
    socket.on('timeout', () => socket.destroy());
    socket.on('error', () => {});
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.connected = false;
      this.emit('close');
      if (!this.stopped) this.retry = setTimeout(() => this.connect(), 2500);
    });
  }
  key(name) {
    const code = keyCodes['KEYCODE_' + (KEYS[name] || (/^\d$/.test(name) ? name : ''))];
    if (code === undefined) throw problem(422, 'Este botón no está disponible en Android TV.');
    this.send({ remoteKeyInject: { keyCode: code, direction: 3 } });
    return true;
  }
  subscribe(uri, callback) {
    const event = uri.includes('registerRemoteKeyboard') ? 'keyboard' : uri.includes('getVolume') ? 'volume' : 'foreground';
    this.removeAllListeners(event);
    this.on(event, data => callback(null, data));
  }
  subscribePowerState(callback) { this.removeAllListeners('power'); this.on('power', data => callback(null, data)); }
  async request(uri, payload = {}) {
    if (uri.includes('turnOnScreen') || uri === 'ssap://system/turnOff') {
      if (!this.capabilities?.power) throw problem(422, 'El dispositivo no habilitó el control de encendido.');
      return this.key(uri.includes('turnOnScreen') ? 'POWERON' : 'POWEROFF');
    }
    if (uri.includes('getForegroundAppInfo')) return { appId: this.appId };
    if (uri.includes('insertText')) {
      if (!this.capabilities?.keyboard) throw problem(422, 'El dispositivo no habilitó el teclado remoto.');
      if (!this.keyboardFocus) throw problem(409, 'Abre un campo de texto en el dispositivo.');
      this.send({ remoteImeBatchEdit: { imeCounter: this.imeCounter, fieldCounter: this.fieldCounter, editInfo: [{ insert: 1, textFieldStatus: { start: payload.text.length, end: payload.text.length, value: payload.text } }] } });
      return true;
    }
    if (uri.includes('deleteCharacters')) return this.key('DELETE');
    if (uri.includes('sendEnterKey')) return this.key('ACCEPT');
    if (uri === 'ssap://audio/volumeUp') return this.key('VOLUMEUP');
    if (uri === 'ssap://audio/volumeDown') return this.key('VOLUMEDOWN');
    if (uri === 'ssap://audio/setMute') { if (payload.mute !== this.muted) this.key('MUTE'); return true; }
    if (uri.startsWith('ssap://media.controls/')) return this.key({ play: 'PLAY', pause: 'PAUSE', stop: 'STOP', next: 'NEXT', prev: 'PREVIOUS', rewind: 'REWIND', fastForward: 'FASTFORWARD' }[uri.split('/').pop()]);
    if (uri === 'ssap://system.launcher/launch') {
      const app = Object.values(ANDROID_APPS).find(item => item.id === payload.id);
      if (payload.id === 'settings') return this.key('SETTINGS');
      if (!this.capabilities?.apps) throw problem(422, 'El dispositivo no habilitó la apertura de aplicaciones.');
      if (!app?.link) throw problem(422, 'Este acceso no está disponible en Android TV.');
      const videoId = app === ANDROID_APPS.youtube && /^v=([\w-]{11})$/.exec(payload.contentId || '')?.[1];
      this.send({ remoteAppLinkLaunchRequest: { appLink: videoId ? 'https://www.youtube.com/watch?v=' + videoId : app.link } });
      return true;
    }
    throw problem(422, 'Este dispositivo no ofrece esa función por la red.');
  }
  async disconnect() { this.stopped = true; clearTimeout(this.retry); this.socket?.destroy(); }
}

module.exports = { pairAndroid, AndroidClient, ANDROID_APPS, frameReader, pinDigest, certificate, pairingType, remoteType };
