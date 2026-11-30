#!/usr/bin/env node
'use strict';

const lgtv = require('lgtv2');
const { isIPv4 } = require('net');
const readline = require('readline');
const { setTimeout: delay } = require('timers/promises');

const path = require('node:path');
const { dataDirectory, readJson } = require('./product_store');
const { tvUrl } = require('./tv_setup');
const paired = readJson(path.join(dataDirectory(), 'device.json'), null);
const defaultLg = paired?.provider === 'android' ? null : paired;

// Known App IDs
const APPS = {
  youtube: 'youtube.leanback.v4',
  spotify: 'spotify-beehive',
  netflix: 'netflix',
  prime: 'amazon',
  amazon: 'amazon',
  disney: 'com.disney.disneyplus-prod',
  disneyplus: 'com.disney.disneyplus-prod',
  hbo: 'com.hbo.hbomax',
  max: 'com.hbo.hbomax',
  browser: 'com.webos.app.browser',
  navegador: 'com.webos.app.browser',
  internet: 'com.webos.app.browser',
  settings: 'com.palm.app.settings',
  configuracion: 'com.palm.app.settings',
  ajustes: 'com.palm.app.settings',
  livetv: 'com.webos.app.livetv',
  canales: 'com.webos.app.livetv',
  television: 'com.webos.app.livetv',
  tele: 'com.webos.app.livetv',
  hdmi1: 'com.webos.app.hdmi1',
  hdmi2: 'com.webos.app.hdmi2',
  hdmi3: 'com.webos.app.hdmi3',
  apple: 'com.apple.appletv',
  appletv: 'com.apple.appletv',
  crunchyroll: 'crunchyroll',
  twitch: 'twitch'
};

let tv;
let tvIp;
const SPOTIFY_APP_IDS = new Set([APPS.spotify, 'spotify']);
const FOREGROUND_URI = 'ssap://com.webos.applicationManager/getForegroundAppInfo';
const POINTER_URI = 'ssap://com.webos.service.networkinput/getPointerInputSocket';

function disconnect() {
  if (tv) void tv.disconnect();
  tv = undefined;
  tvIp = undefined;
}

async function connect(ip, timeoutMs) {
  if (tv?.connected && tvIp === ip) return tv;
  disconnect();
  const client = lgtv({
    url: tvUrl({ ip, port: defaultLg?.ip === ip ? defaultLg.port || 3001 : 3001 }),
    handshakeTimeout: Math.min(1750, timeoutMs),
    timeout: 1800,
    reconnect: false,
    clientKey: defaultLg?.ip === ip ? defaultLg.clientKey : '',
    saveKey: (_key, cb) => cb?.()
  });
  tv = client;
  tvIp = ip;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => fail(new Error('El televisor no respondió al conectar')), timeoutMs);
    let settled = false;
    function fail(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      disconnect();
      reject(error);
    }
    client.on('error', fail);
    client.once('prompt', () => {
      const error = new Error('El televisor requiere emparejamiento');
      error.code = 'PAIRING';
      fail(error);
    });
    client.once('connect', () => {
      settled = true;
      clearTimeout(timer);
      resolve(client);
    });
  });
}

async function runCommand({ ip, command, args = [], connectTimeoutMs = 2200 }) {
  if (!isIPv4(ip) || typeof command !== 'string' || !command || !Array.isArray(args)) {
    return { ok: false, command, error: 'Solicitud inválida', errorKind: 'invalid' };
  }
  let client;
  const budget = Math.max(200, Math.min(2200, connectTimeoutMs || 2200));
  try {
    const firstAttempt = Math.min(1250, budget);
    try {
      client = await connect(ip, firstAttempt);
    } catch (error) {
      if (error.code === 'PAIRING' || budget - firstAttempt < 750) throw error;
      client = await connect(ip, budget - firstAttempt);
    }
  } catch (error) {
    return { ok: false, command, error: error.message, errorKind: error.code === 'PAIRING' ? 'pairing' : 'connect' };
  }
  return executeCommand(client, command, args);
}

async function executeCommand(client, cmd, a) {
  const req = (uri, payload = {}) => client.request(uri, payload);
  const finish = (ok, data, error) => ({
    ok, command: cmd, data, error: error ? String(error.message || error) : null
  });
  const normCmd = cmd.toLowerCase();
  try {
    switch (normCmd) {
      case 'turnoff':
      case 'poweroff':
      case 'apagar': {
        const res = await req('ssap://system/turnOff');
        return finish(true, res);
      }

      case 'screenoff':
      case 'apagarpantalla': {
        const res = await req('ssap://com.webos.service.tvpower/power/turnOffScreen');
        return finish(true, res);
      }

      case 'screenon':
      case 'encenderpantalla': {
        const res = await req('ssap://com.webos.service.tvpower/power/turnOnScreen');
        return finish(true, res);
      }

      case 'openyoutube':
      case 'youtube': {
        const res = await req('ssap://system.launcher/launch', { id: APPS.youtube });
        return finish(true, res);
      }

      case 'searchyoutube': {
        const query = a.join(' ');
        const vidMatch = query.match(/(?:v=|\/watch\?v=|^)([a-zA-Z0-9_-]{11})(?:&|$)/);
        if (vidMatch) {
          const vid = vidMatch[1];
          const contentId = `v=${vid}`;
          const url = `https://www.youtube.com/watch?v=${vid}`;
          const res = await req('ssap://system.launcher/launch', {
            id: APPS.youtube,
            contentId: contentId,
            params: { contentId: contentId, contentTarget: url }
          });
          return finish(true, { res, vid, url });
        }

        const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
        const res = await req('ssap://system.launcher/launch', {
          id: APPS.youtube,
          contentId: searchUrl,
          params: { contentId: searchUrl, contentTarget: searchUrl }
        });
        return finish(true, { res, query, url: searchUrl });
      }

      case 'playyoutube': {
        const vid = a[0];
        const { youtubeParams } = require('./youtube');
        const payload = youtubeParams(vid);
        const res = await req('ssap://system.launcher/launch', {
          id: APPS.youtube,
          ...payload
        });
        return finish(true, { res, vid, url: payload.params.contentTarget });
      }

      case 'openspotify':
      case 'spotify': {
        let res;
        try {
          res = await req('ssap://system.launcher/launch', { id: APPS.spotify });
        } catch (_) {
          // fallback to generic spotify
          res = await req('ssap://system.launcher/launch', { id: 'spotify' });
        }
        return finish(true, res);
      }

      case 'opennetflix':
      case 'netflix': {
        const res = await req('ssap://system.launcher/launch', { id: APPS.netflix });
        return finish(true, res);
      }

      case 'launch':
      case 'launchapp':
      case 'open': {
        const rawName = a[0] ? a[0].toLowerCase().trim() : '';
        const appId = APPS[rawName] || a[0];
        if (!appId) throw new Error('App identifier required');
        const res = await req('ssap://system.launcher/launch', { id: appId });
        return finish(true, { res, appId });
      }

      case 'close':
      case 'closeapp': {
        const rawName = a[0] ? a[0].toLowerCase().trim() : '';
        const appId = APPS[rawName] || a[0];
        if (!appId) throw new Error('App identifier required');
        const res = await req('ssap://system.launcher/close', { id: appId });
        return finish(true, { res, appId });
      }

      case 'volumeup':
      case 'subirvolumen': {
        const res = await req('ssap://audio/volumeUp');
        return finish(true, res);
      }

      case 'volumedown':
      case 'bajarvolumen': {
        const res = await req('ssap://audio/volumeDown');
        return finish(true, res);
      }

      case 'setvolume': {
        const vol = parseInt(a[0], 10);
        if (isNaN(vol) || vol < 0 || vol > 100) {
          throw new Error('Volume level must be between 0 and 100');
        }
        const res = await req('ssap://audio/setVolume', { volume: vol });
        return finish(true, { res, volume: vol });
      }

      case 'mute':
      case 'silenciar': {
        const res = await req('ssap://audio/setMute', { mute: true });
        return finish(true, res);
      }

      case 'unmute':
      case 'desilenciar': {
        const res = await req('ssap://audio/setMute', { mute: false });
        return finish(true, res);
      }

      case 'play': {
        const res = await req('ssap://media.controls/play');
        return finish(true, res);
      }

      case 'pause': {
        const res = await req('ssap://media.controls/pause');
        return finish(true, res);
      }

      case 'foreground': {
        const app = await req(FOREGROUND_URI);
        return finish(true, app);
      }

      case 'spotifytrack': {
        const app = await req(FOREGROUND_URI);
        if (!SPOTIFY_APP_IDS.has(app?.appId)) {
          return { ...finish(false, null, 'Spotify no está abierto en el televisor'), errorKind: 'spotify_inactive' };
        }
        const direction = a[0];
        if (direction !== 'next' && direction !== 'previous') throw new Error('Dirección de pista inválida');
        try {
          const reply = await req(`ssap://media.controls/${direction}`);
          if (reply?.returnValue === true) return finish(true, reply);
        } catch (error) {
          if (!/404|not found|no such|unknown|unsupported|not supported/i.test(error.message)) throw error;
        }
        return { ...finish(false, null, 'webOS no ofreció control directo de pista'), errorKind: 'unsupported' };
      }

      case 'spotifykeys': {
        const app = await req(FOREGROUND_URI);
        if (!SPOTIFY_APP_IDS.has(app?.appId)) {
          return { ...finish(false, null, 'Spotify no está abierto en el televisor'), errorKind: 'spotify_inactive' };
        }
        if (a.length < 1 || a.length > 6 || a.some(key => !/^(UP|DOWN|LEFT|RIGHT|ENTER)$/.test(key))) {
          throw new Error('Secuencia de Spotify inválida');
        }
        const remote = await client.getSocket(POINTER_URI);
        for (const [index, key] of a.entries()) {
          if (index > 0) await delay(300);
          remote.send('button', { name: key });
        }
        await delay(80);
        return finish(true, { buttons: a });
      }

      case 'toast':
      case 'message':
      case 'notificacion':
      case 'burbuja': {
        let msg = a.join(' ').trim() || 'Alfred a su servicio.';
        if (!/^[\p{Emoji}\u200d]+/u.test(msg)) {
          msg = `💬 ${msg}`;
        }
        const res = await req('ssap://system.notifications/createToast', { message: msg });
        return finish(true, { res, msg });
      }

      case 'button':
      case 'key': {
        const btn = (a[0] || 'ENTER').toUpperCase();
        try {
          const sock = await new Promise((resolve, reject) => {
            client.getSocket(POINTER_URI, (err, s) => {
              if (err || !s) reject(err || new Error('No pointer socket'));
              else resolve(s);
            });
          });
          if (!/^[A-Z0-9_]+$/.test(btn)) throw new Error('Botón inválido');
          sock.send('button', { name: btn });
          return finish(true, { button: btn });
        } catch (_) {
          if (btn === 'ENTER') {
            const res = await req('ssap://com.webos.service.ime/sendEnterKey');
            return finish(true, { res, button: btn, method: 'ime' });
          }
          throw new Error('Pointer socket failed for button: ' + btn);
        }
      }

      case 'getvolume': {
        const res = await req('ssap://audio/getVolume');
        return finish(true, res);
      }

      case 'getapps': {
        const res = await req('ssap://com.webos.applicationManager/listLaunchPoints');
        return finish(true, res);
      }

      case 'status':
      case 'info': {
        const [vol, app] = await Promise.all([
          req('ssap://audio/getVolume'),
          req(FOREGROUND_URI).catch(() => ({}))
        ]);
        return finish(true, { volume: vol, app });
      }

      default:
        throw new Error(`Comando desconocido: ${cmd}`);
    }
  } catch (err) {
    finish(false, null, err);
  }
}

async function main(args) {
  if (args[0] === '--stdio') {
    const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    for await (const line of input) {
      try {
        console.log(JSON.stringify(await runCommand(JSON.parse(line))));
      } catch (error) {
        console.log(JSON.stringify({ ok: false, error: error.message }));
      }
    }
  } else {
    const position = args.indexOf('--ip');
    const ip = position >= 0 ? args.splice(position, 2)[1] : defaultLg?.ip;
    const [command, ...commandArgs] = args;
    const result = await runCommand({ ip, command, args: commandArgs });
    console.log(JSON.stringify(result));
    process.exitCode = result.ok ? 0 : 1;
  }
  disconnect();
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  disconnect();
  process.exitCode = 1;
});
