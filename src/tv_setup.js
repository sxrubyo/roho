'use strict';

const { execFile } = require('node:child_process');
const dgram = require('node:dgram');
const { isIPv4 } = require('node:net');
const os = require('node:os');
const { promisify } = require('node:util');
const lgtv = require('lgtv2');
const { problem } = require('./product_store');

const arp = promisify(execFile);
const SERVICE = 'urn:lge-com:service:webos-second-screen:1';
const MULTICAST = '239.255.255.250';
const DISCOVERY_REQUEST = Buffer.from([
  'M-SEARCH * HTTP/1.1', 'HOST: 239.255.255.250:1900', 'MAN: "ssdp:discover"',
  'MX: 2', 'ST: ' + SERVICE, '', ''
].join('\r\n'));

function privateIp(address) {
  return isIPv4(address) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(address);
}

function networks() {
  return Object.values(os.networkInterfaces()).flat()
    .filter((entry) => entry.family === 'IPv4' && !entry.internal && privateIp(entry.address));
}

function addressNumber(address) {
  return address.split('.').reduce((value, part) => (value << 8) | Number(part), 0);
}

function networkOf(ip, interfaces = networks()) {
  if (!privateIp(ip)) return null;
  const address = addressNumber(ip);
  return interfaces.find(({ address: host, netmask }) => {
    const mask = addressNumber(netmask);
    const hostBits = address & ~mask;
    return hostBits !== 0 && hostBits !== ~mask && (address & mask) === (addressNumber(host) & mask);
  }) || null;
}

function normalizeMac(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (!/^(?:[a-f\d]{12}|[a-f\d]{2}(?::[a-f\d]{2}){5}|[a-f\d]{2}(?:-[a-f\d]{2}){5})$/i.test(text)) return '';
  const hex = text.replace(/[:-]/g, '').toLowerCase();
  if (hex === '000000000000' || (parseInt(hex.slice(0, 2), 16) & 1)) return '';
  return hex.match(/../g).join(':');
}

async function neighbors() {
  try {
    const { stdout } = await arp('arp', ['-a'], { timeout: 1500, windowsHide: true });
    const peers = new Map();
    for (const line of stdout.split(/\r?\n/)) {
      const ip = line.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/)?.[0];
      const mac = normalizeMac(line.match(/\b[\da-f]{2}(?:[:-][\da-f]{2}){5}\b/i)?.[0]);
      if (mac && networkOf(ip)) peers.set(ip, mac);
    }
    return peers;
  } catch {
    return new Map();
  }
}

function discoverTelevisions() {
  const interfaces = networks();
  const devices = new Map();
  return Promise.all(interfaces.map((network) => new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const finish = () => {
      clearTimeout(timer);
      try { socket.close(); } catch {}
      resolve();
    };
    const timer = setTimeout(finish, 2700);
    socket.on('error', finish);
    socket.on('message', (buffer, remote) => {
      if (devices.size >= 16 || !networkOf(remote.address, [network])) return;
      const response = buffer.toString('utf8', 0, 5000);
      const service = response.match(/^st:[ \t]*([^\r\n]+)/im)?.[1].trim().toLowerCase();
      if (service !== SERVICE) return;
      const label = response.match(/^devicename\.lge\.com:[ \t]*([^\r\n]{1,64})/im)?.[1].trim();
      devices.set(remote.address, { ip: remote.address, name: label || 'LG webOS' });
    });
    socket.bind(0, network.address, () => {
      try {
        socket.setMulticastInterface(network.address);
        socket.setMulticastTTL(1);
        socket.send(DISCOVERY_REQUEST, 1900, MULTICAST);
      } catch { finish(); }
    });
  }))).then(() => [...devices.values()].sort((a, b) => a.ip.localeCompare(b.ip)));
}

function tvUrl({ ip, port }) {
  return (port === 3000 ? 'ws' : 'wss') + '://' + ip + ':' + port;
}

function createKonnectClient(options) {
  const client = lgtv(options);
  // lgtv2 exposes the register transport but has no option for an app-specific manifest.
  const send = client.send.bind(client);
  client.send = (type, uri, payload, callback) => {
    if (type === 'register') {
      const manifest = {
        manifestVersion: 1, appVersion: '1.0', localizedAppNames: { '': 'Roho' },
        permissions: [
          'LAUNCH', 'LAUNCH_WEBAPP', 'CONTROL_AUDIO', 'CONTROL_DISPLAY', 'CONTROL_POWER',
          'CONTROL_INPUT_TEXT', 'CONTROL_MOUSE_AND_KEYBOARD', 'CONTROL_INPUT_JOYSTICK',
          'CONTROL_INPUT_MEDIA_PLAYBACK', 'CONTROL_INPUT_TV', 'CONTROL_TV_SCREEN',
          'READ_POWER_STATE', 'READ_APP_STATUS', 'READ_RUNNING_APPS', 'READ_INSTALLED_APPS',
          'READ_NETWORK_STATE', 'READ_CURRENT_CHANNEL', 'WRITE_NOTIFICATION_TOAST'
        ]
      };
      payload = { pairingType: 'PROMPT', manifest, ...(payload['client-key'] ? { 'client-key': payload['client-key'] } : {}) };
    }
    return send(type, uri, payload, callback);
  };
  return client;
}

async function learnMac(client, ip) {
  const [peers, info] = await Promise.all([
    neighbors(), client.request('ssap://com.webos.service.connectionmanager/getinfo').catch(() => null)
  ]);
  if (peers.has(ip)) return peers.get(ip);
  const adapters = [info?.wiredInfo, info?.wifiInfo].filter((adapter) => adapter && (adapter.connected || adapter.ipAddress === ip));
  const adapter = adapters.find((entry) => entry.ipAddress === ip) || (adapters.length === 1 ? adapters[0] : null);
  return normalizeMac(adapter?.macAddress);
}

function pairTelevision(ip, signal, onPrompt) {
  return new Promise((resolve, reject) => {
    let port = 3001;
    let prompted = false;
    let registered = false;
    let finished = false;
    const client = createKonnectClient({
      host: ip,
      clientKey: '',
      reconnect: 0,
      handshakeTimeout: 2300,
      timeout: 2300,
      keepalive: false,
      learnMac: false,
      wsOptions: { perMessageDeflate: false, maxPayload: 256_000 },
      saveKey: async (clientKey, callback) => {
        registered = true;
        callback();
        try {
          const mac = await learnMac(client, ip);
          finish(null, { port, clientKey, mac });
        } catch {
          finish(null, { port, clientKey, mac: '' });
        }
      }
    });
    const timer = setTimeout(() => finish(problem(408, prompted
      ? 'Se acabó el tiempo. Intenta otra vez y elige Permitir en el televisor.'
      : 'El televisor no respondió. Revisa que esté encendido y en la misma red.')), 45_000);

    function finish(error, device) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      void client.disconnect();
      if (error) reject(error);
      else resolve(device);
    }

    function abort() {
      finish(problem(409, 'Vinculación cancelada.'));
    }

    client.on('connecting', (url) => { port = Number(new URL(url).port); });
    client.on('prompt', () => {
      prompted = true;
      onPrompt();
    });
    client.on('error', () => {
      if (registered) return;
      finish(problem(409, prompted
        ? 'El televisor rechazó la vinculación. Intenta otra vez y elige Permitir.'
        : 'No se pudo conectar. Revisa que el LG esté encendido y en la misma red.'));
    });
    client.on('close', () => {
      if (!registered) finish(problem(409, 'El televisor se desconectó. Intenta vincularlo otra vez.'));
    });
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
}

function wakeTelevision(device) {
  const mac = normalizeMac(device.mac);
  if (!mac) return Promise.reject(problem(409, 'Configura el encendido remoto en Mi TV.'));
  const network = networkOf(device.ip);
  if (!network) return Promise.reject(problem(409, 'El televisor debe estar en la misma red que este computador.'));
  const address = addressNumber(network.address) | ~addressNumber(network.netmask);
  const broadcast = [24, 16, 8, 0].map((bits) => (address >>> bits) & 255).join('.');
  const macBytes = Buffer.from(mac.replace(/:/g, ''), 'hex');
  const packet = Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(macBytes)]);
  const targets = [...new Set([broadcast, '255.255.255.255'])];

  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    let attempts = 0;
    let lastError;
    let timer;
    let finished = false;
    function finish(error) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { socket.close(); } catch {}
      if (error) reject(problem(503, 'No se pudo enviar la señal de encendido.'));
      else resolve();
    }
    socket.on('error', finish);
    socket.bind(0, network.address, () => {
      try { socket.setBroadcast(true); } catch (error) { finish(error); return; }
      function send() {
        if (finished) return;
        attempts++;
        let remaining = targets.length * 2;
        let sent = false;
        for (const target of targets) {
          for (const port of [9, 7]) {
            socket.send(packet, port, target, (error) => {
              if (error) lastError = error;
              else sent = true;
              if (--remaining === 0) {
                if (attempts < 4) timer = setTimeout(send, 120);
                else finish(sent ? null : lastError);
              }
            });
          }
        }
      }
      send();
    });
  });
}

module.exports = { privateIp, networks, networkOf, normalizeMac, neighbors, discoverTelevisions, tvUrl, pairTelevision, learnMac, wakeTelevision, createKonnectClient };
