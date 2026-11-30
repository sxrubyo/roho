#!/usr/bin/env node
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { WebSocketServer, WebSocket } = require('ws');
const { readJson, writeJson, problem, dataDirectory } = require('./product_store');
const { createSleepTimer, keyboardCommand } = require('./remote_tools');
const { parentPort } = require('node:worker_threads');
const { AndroidClient, ANDROID_APPS } = require('./android_tv');
const { createDeviceHub, publicDevice, CAPABILITIES } = require('./device_hub');
const { createScheduler, validateSchedule, REMOTE_BUTTONS, SCHEDULE_LIMITS, MEDIA_ACTIONS } = require('./schedules');
const { resolveYoutubeVideoId, youtubeParams } = require('./youtube');
const { captureTv } = require('./tv_capture');
const { connectHeadphones } = require('./bluetooth_menu');
const { createAppLibrary } = require('./tv_apps');
const { createIconCache } = require('./tv_app_icons');
const { privateIp, networks, networkOf, normalizeMac, neighbors, discoverTelevisions,
  tvUrl, pairTelevision, learnMac, wakeTelevision, createKonnectClient } = require('./tv_setup');

const PORT = Number(process.env.REMOTE_PORT || 3210);
const PUBLIC_PORT = Number(process.env.REMOTE_PUBLIC_PORT || PORT);
const IS_WORKER = process.env.ROHO_WORKER === '1' && Boolean(parentPort);
const ROOT_DIR = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const CONFIG_PATH = path.join(ROOT_DIR, 'config.json');
const UI_PATH = path.join(PUBLIC_DIR, 'remote_ui.html');
const DATA_DIR = dataDirectory();
const DEVICE_FILE = path.join(DATA_DIR, 'device.json');
const FAILURE_CAPTURES_DIR = path.join(DATA_DIR, 'failure-captures');
const TIME_ZONE = process.env.REMOTE_TIME_ZONE || Intl.DateTimeFormat().resolvedOptions().timeZone;
const LOGOS_DIR = path.join(PUBLIC_DIR, 'logos');
const FONTS_DIR = path.join(PUBLIC_DIR, 'fonts');
const ICONS_DIR = path.join(PUBLIC_DIR, 'icons');

function buildPhosphorSprite() {
  try {
    const files = fs.readdirSync(ICONS_DIR).filter((f) => f.endsWith('.svg'));
    const symbols = files.map((file) => {
      const id = 'ph-' + path.basename(file, '.svg');
      const raw = fs.readFileSync(path.join(ICONS_DIR, file), 'utf8');
      const inner = raw.replace(/^[\s\S]*?<svg[^>]*>/i, '').replace(/<\/svg>\s*$/i, '');
      return `<symbol id="${id}" viewBox="0 0 256 256" fill="currentColor">${inner}</symbol>`;
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" style="display:none" aria-hidden="true">${symbols.join('')}</svg>`;
  } catch {
    return '';
  }
}

const PHOSPHOR_SPRITE = buildPhosphorSprite();

const POINTER_URI = 'ssap://com.webos.service.networkinput/getPointerInputSocket';
const FOREGROUND_URI = 'ssap://com.webos.applicationManager/getForegroundAppInfo';
const VOLUME_URI = 'ssap://audio/getVolume';
const SCREEN_ON_URI = 'ssap://com.webos.service.tvpower/power/turnOnScreen';
const SCREEN_OFF_URI = 'ssap://com.webos.service.tvpower/power/turnOffScreen';

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch {
    return {};
  }
}

const cfg = loadConfig();
let device = readJson(DEVICE_FILE, null);
const isAndroid = device?.provider === 'android';
const capabilities = { ...CAPABILITIES[isAndroid ? 'android' : 'lg'] };
const spotifyNextKeys = Array.isArray(cfg.spotifyNextKeys) && cfg.spotifyNextKeys.length
  ? cfg.spotifyNextKeys
  : ['DOWN', 'DOWN', 'ENTER'];

const APPS = Object.assign(Object.create(null), {
  youtube: { id: 'youtube.leanback.v4', label: 'YouTube' },
  netflix: { id: 'netflix', label: 'Netflix' },
  spotify: { id: 'spotify-beehive', fallback: 'spotify', label: 'Spotify' },
  disney: { id: 'com.disney.disneyplus-prod', label: 'Disney+' },
  disneyplus: { id: 'com.disney.disneyplus-prod', label: 'Disney+' },
  max: { id: 'com.hbo.hbomax', fallback: 'com.wbd.stream', label: 'Max' },
  hbo: { id: 'com.hbo.hbomax', fallback: 'com.wbd.stream', label: 'Max' },
  prime: { id: 'amazon', label: 'Prime' },
  amazon: { id: 'amazon', label: 'Prime' },
  livetv: { id: 'com.webos.app.livetv', label: 'TV' },
  canales: { id: 'com.webos.app.livetv', label: 'TV' },
  tele: { id: 'com.webos.app.livetv', label: 'TV' },
  hdmi1: { id: 'com.webos.app.hdmi1', label: 'HDMI 1' },
  hdmi2: { id: 'com.webos.app.hdmi2', label: 'HDMI 2' },
  hdmi3: { id: 'com.webos.app.hdmi3', label: 'HDMI 3' },
  browser: { id: 'com.webos.app.browser', label: 'Web' },
  navegador: { id: 'com.webos.app.browser', label: 'Web' },
  settings: { id: 'com.palm.app.settings', label: 'Ajustes' },
  ajustes: { id: 'com.palm.app.settings', label: 'Ajustes' },
  appletv: { id: 'com.apple.appletv', label: 'Apple TV' },
  crunchyroll: { id: 'crunchyroll', label: 'Crunchyroll' },
  twitch: { id: 'twitch', label: 'Twitch' }
});

const baseScheduleApps = Object.fromEntries(
  ['youtube', 'netflix', 'spotify', 'disney', 'max', 'prime', 'appletv', 'livetv', 'hdmi1', 'hdmi2', 'hdmi3', 'browser', 'settings']
    .map((app) => [app, APPS[app].label])
);
if (isAndroid) {
  for (const key of Object.keys(APPS)) delete APPS[key];
  Object.assign(APPS, ANDROID_APPS);
  for (const key of Object.keys(baseScheduleApps)) delete baseScheduleApps[key];
  Object.assign(baseScheduleApps, Object.fromEntries(Object.entries(APPS).map(([key, app]) => [key, app.label])));
}
const appLibrary = createAppLibrary(path.join(DATA_DIR, 'tv-apps.json'), APPS);
const getTvAppIcon = createIconCache(path.join(DATA_DIR, 'app-icons'));
function publicApp({ key, id, label, fixed, icon }) {
  return { key, id, label, fixed, icon: icon ? '/api/device/app-icons/' +
    encodeURIComponent(device.id) + '/' + encodeURIComponent(id) + '?device=' + encodeURIComponent(device.id) : '' };
}
const SCHEDULE_APPS = Object.create(null);
function loadAppChoices() {
  const library = appLibrary.record(device?.id);
  for (const key of Object.keys(SCHEDULE_APPS)) delete SCHEDULE_APPS[key];
  Object.assign(SCHEDULE_APPS, baseScheduleApps);
  for (const app of [...library.apps, ...library.pinned]) SCHEDULE_APPS[app.key] ??= app.label;
  return library.pinned.map(publicApp);
}

async function currentAppLibrary() {
  if (!device) throw problem(409, 'Vincula tu televisor en Mi TV para ver sus aplicaciones.');
  if (isAndroid) throw problem(422, 'Android TV no comparte su lista de apps por este protocolo. Puedes usar los accesos compatibles del control.');
  const id = device.id;
  const client = tv;
  let cached = true;
  if (client?.connected && screenIsReady()) {
    try {
      await appLibrary.refresh(id, client, () => device?.id === id && tv === client);
      cached = false;
      state.pinnedApps = loadAppChoices();
    } catch (error) {
      if (device?.id !== id || !appLibrary.record(id).updated) throw error;
    }
  }
  const entry = appLibrary.record(id);
  const hiddenApps = entry.hiddenApps || [];
  if (!entry.updated && !hiddenApps.length) throw problem(409, 'Enciende el TV para consultar sus aplicaciones por primera vez.');
  const apps = entry.apps.map(publicApp);
  for (const key of hiddenApps) {
    if (!apps.some(app => app.key === key)) apps.push(publicApp({ key, ...APPS[key], fixed: true }));
  }
  return { deviceId: id, apps, pinned: entry.pinned.map(publicApp), hiddenApps, cached };
}
const KEY_FALLBACKS = Object.assign(Object.create(null), {
  ENTER: 'ssap://com.webos.service.ime/sendEnterKey',
  VOLUMEUP: 'ssap://audio/volumeUp', VOLUMEDOWN: 'ssap://audio/volumeDown',
  CHANNELUP: 'ssap://tv/channelUp', CHANNELDOWN: 'ssap://tv/channelDown',
  PLAY: 'ssap://media.controls/play', PAUSE: 'ssap://media.controls/pause', STOP: 'ssap://media.controls/stop',
  REWIND: 'ssap://media.controls/rewind', FASTFORWARD: 'ssap://media.controls/fastForward'
});
let youtubeForegroundSince = 0;

function friendlyAppName(appId) {
  if (!appId) return '';
  const low = appId.toLowerCase();
  if (low.includes('youtube')) return 'YouTube';
  if (low.includes('netflix')) return 'Netflix';
  if (low.includes('spotify')) return 'Spotify';
  if (low.includes('disney')) return 'Disney+';
  if (low.includes('hbo') || low.includes('wbd')) return 'Max';
  if (low.includes('amazon')) return 'Prime';
  if (low.includes('hdmi1')) return 'HDMI 1';
  if (low.includes('hdmi2')) return 'HDMI 2';
  if (low.includes('hdmi3')) return 'HDMI 3';
  if (low.includes('livetv')) return 'TV';
  if (low.includes('headlesstv') || low.includes('standby')) return '';
  if (low.includes('home') || low.includes('launcher')) return 'Inicio';
  if (low.includes('settings')) return 'Ajustes';
  if (low.includes('browser')) return 'Web';
  const tail = appId.split('.').pop() || appId;
  return tail.charAt(0).toUpperCase() + tail.slice(1);
}

function getLanIp() {
  return (device && networkOf(device.ip)?.address) || networks()[0]?.address || '127.0.0.1';
}

const DEFAULT_POINTER_SCALE = 1.0;
function normalizePointerScale(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_POINTER_SCALE;
  return Math.round(Math.max(0.6, Math.min(2.0, num)) * 100) / 100;
}

const state = {
  connected: false,
  waking: false,
  keyboardFocus: null,
  keyboardHidden: false,
  powerState: 'off', // 'on' | 'screen_off' | 'standby' | 'off'
  ip: device?.ip || null,
  deviceId: device?.id || null,
  pinnedApps: loadAppChoices(),
  hiddenApps: appLibrary.record(device?.id).hiddenApps || [],
  configured: Boolean(device),
  deviceName: device?.name || '',
  provider: isAndroid ? 'android' : 'lg',
  capabilities,
  pointerScale: normalizePointerScale(device?.pointerScale),
  lanUrl: `http://${getLanIp()}:${PUBLIC_PORT}${device ? '?device=' + device.id : ''}`,
  volume: 20,
  muted: false,
  appId: '',
  appName: ''
};

let tv = null;
let pointerSocket = null;
let pointerConnecting = null;
let wakingTimer = null;
let wakeRequest = null;
let pendingOnConnect = null;

// Coalesced real-time volume setter so fast slider drags never queue up
let volInFlight = false;
let queuedVol = null;

const wsClients = new Set();

function broadcastState(extra) {
  if (IS_WORKER) parentPort.postMessage({ type: 'state', state });
  const msg = JSON.stringify({ t: 'state', s: state, ...(extra || {}) });
  for (const client of wsClients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(msg);
    }
  }
  if (typeof syncScreenStream === 'function') syncScreenStream();
}

async function ensurePointer() {
  if (isAndroid) return null;
  if (!tv || !tv.connected) return null;
  if (pointerSocket && pointerSocket.ws && pointerSocket.ws.readyState === WebSocket.OPEN) {
    return pointerSocket;
  }
  if (pointerConnecting) return pointerConnecting;
  const client = tv;
  const ip = device.ip;
  const pending = client.request(POINTER_URI).then(({ socketPath }) => {
    if (client !== tv || !client.connected) return null;
    const address = new URL(socketPath);
    if (!['ws:', 'wss:'].includes(address.protocol) ||
        (address.hostname !== ip && address.hostname !== 'lgwebostv') ||
        address.username || address.password) return null;
    address.hostname = ip;
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(address, { rejectUnauthorized: false, handshakeTimeout: 3500, maxPayload: 32_000 });
      ws.on('error', reject);
      ws.once('close', () => {
        if (pointerSocket?.ws === ws) {
          pointerSocket = null;
          invalidatePointerAnchor(true);
        }
        resolve(null);
      });
      ws.once('open', () => {
        if (client !== tv || !client.connected) {
          ws.close();
          resolve(null);
          return;
        }
        ws._socket?.setNoDelay(true);
        pointerSocket = {
          ws,
          send(type, values = {}) {
            if (ws.readyState !== WebSocket.OPEN) return false;
            const fields = Object.entries(values).map(([key, value]) => key + ':' + value);
            ws.send(['type:' + type, ...fields, '', ''].join('\n'));
            return true;
          }
        };
        resolve(pointerSocket);
      });
    });
  }).catch(() => null).finally(() => {
    if (pointerConnecting === pending) pointerConnecting = null;
  });
  pointerConnecting = pending;
  return pointerConnecting;
}

// --- Instant 1:1 Absolute Pointer Engine (Safe Chunked Sync Homing + Zero Mid-Hover Re-Homing) ---
const POINTER_BASE_W = 1920;
const POINTER_BASE_H = 1080;
const POINTER_AWAKE_MS = 4500;
const POINTER_SAFE_CHUNK = 750;
const POINTER_HOME_SPAN = 3000;
const POINTER_WAKE_SETTLE_MS = 20;
const POINTER_CORNER_COMMIT_MS = 20;
const POINTER_CLICK_SETTLE_MS = 32;
const POINTER_QUICK_CLICK_SETTLE_MS = 18;

let pointerJobGen = 0;
let pointerBusy = false;
let pointerAnchored = false;
let pointerAwakeUntil = 0;
let pointerAbsX = 0;
let pointerAbsY = 0;
let pendingHoverTarget = null;

function invalidatePointerAnchor(hideCursor = false) {
  pointerJobGen++;
  pointerBusy = false;
  pendingHoverTarget = null;
  pointerAnchored = false;
  if (hideCursor) pointerAwakeUntil = 0;
}

function pointerCanvasDims() {
  const s = normalizePointerScale(state.pointerScale);
  return {
    w: Math.round(POINTER_BASE_W * s),
    h: Math.round(POINTER_BASE_H * s)
  };
}

function normToPointerCoords(nx, ny) {
  const { w, h } = pointerCanvasDims();
  return {
    tx: Math.round(Math.max(0, Math.min(1, nx)) * (w - 1)),
    ty: Math.round(Math.max(0, Math.min(1, ny)) * (h - 1))
  };
}

function sendRawPointerMove(sock, dx, dy) {
  if (!sock?.ws || sock.ws.readyState !== WebSocket.OPEN) return false;
  if (!dx && !dy) return true;
  sock.ws.send(`type:move\ndx:${dx}\ndy:${dy}\ndown:0\n\n`);
  pointerAwakeUntil = Date.now() + POINTER_AWAKE_MS;
  return true;
}

function sendChunkedMoveSync(sock, dx, dy, maxChunk = POINTER_SAFE_CHUNK) {
  let rx = Math.round(dx);
  let ry = Math.round(dy);
  while (rx !== 0 || ry !== 0) {
    const sx = Math.max(-maxChunk, Math.min(maxChunk, rx));
    const sy = Math.max(-maxChunk, Math.min(maxChunk, ry));
    if (!sendRawPointerMove(sock, sx, sy)) return false;
    rx -= sx;
    ry -= sy;
  }
  return true;
}

async function wakePointerIfNeeded(sock, gen) {
  if (Date.now() <= pointerAwakeUntil) return true;
  // Wake the LG Magic Cursor cleanly so it does not absorb the corner-anchor jump
  if (!sendRawPointerMove(sock, 2, 0)) return false;
  await sleep(POINTER_WAKE_SETTLE_MS);
  return gen === pointerJobGen && sock.ws.readyState === WebSocket.OPEN;
}

async function anchorPointerTopLeft(sock, gen) {
  // Send synchronous safe-size chunks (<= 750px each, zero sleep loop!) so webOS never rejects -8192
  const { w, h } = pointerCanvasDims();
  const span = Math.max(POINTER_HOME_SPAN, Math.ceil(Math.max(w, h) * 1.35));
  if (!sendChunkedMoveSync(sock, -span, -span, POINTER_SAFE_CHUNK)) return false;
  // Wait 1 VSync frame so webOS commits the (0, 0) hardware clamp before positive movement
  await sleep(POINTER_CORNER_COMMIT_MS);
  if (gen !== pointerJobGen || sock.ws.readyState !== WebSocket.OPEN) return false;
  pointerAbsX = 0;
  pointerAbsY = 0;
  pointerAnchored = true;
  return true;
}

function jumpPointerDirect(sock, tx, ty) {
  const dx = tx - pointerAbsX;
  const dy = ty - pointerAbsY;
  if (dx || dy) {
    if (!sendChunkedMoveSync(sock, dx, dy, POINTER_SAFE_CHUNK)) return false;
    pointerAbsX = tx;
    pointerAbsY = ty;
  }
  return true;
}

function movePointerAbsolute(nx, ny, forceHome = false) {
  const pOpen = pointerSocket?.ws?.readyState === WebSocket.OPEN;
  const awake = Date.now() <= pointerAwakeUntil;

  // Instant 0.02ms synchronous 1:1 hover tracking whenever already anchored & awake (NEVER re-homes mid-hover!)
  if (!forceHome && !pointerBusy && pOpen && pointerAnchored && awake) {
    const { tx, ty } = normToPointerCoords(nx, ny);
    jumpPointerDirect(pointerSocket, tx, ty);
    return;
  }

  // Coalesce hover coordinates while the one-time 20-40ms initial anchor completes
  if (pointerBusy && !forceHome) {
    pendingHoverTarget = { nx, ny };
    return;
  }

  const gen = ++pointerJobGen;
  pointerBusy = true;
  pendingHoverTarget = { nx, ny };

  void (async () => {
    try {
      const sock = await ensurePointer();
      if (!sock || gen !== pointerJobGen) return;
      const initial = pendingHoverTarget;
      if (!initial) return;
      pendingHoverTarget = null;

      if (forceHome || !pointerAnchored || Date.now() > pointerAwakeUntil) {
        if (!await wakePointerIfNeeded(sock, gen)) return;
        if (!await anchorPointerTopLeft(sock, gen)) return;
      }

      const latest = pendingHoverTarget || initial;
      pendingHoverTarget = null;
      const { tx, ty } = normToPointerCoords(latest.nx, latest.ny);
      jumpPointerDirect(sock, tx, ty);
    } finally {
      if (gen === pointerJobGen) {
        pointerBusy = false;
        if (pendingHoverTarget && pointerSocket?.ws?.readyState === WebSocket.OPEN && pointerAnchored) {
          const tail = pendingHoverTarget;
          pendingHoverTarget = null;
          const { tx, ty } = normToPointerCoords(tail.nx, tail.ny);
          jumpPointerDirect(pointerSocket, tx, ty);
        }
      }
    }
  })();
}

function tapPointerAbsolute(nx, ny, forceHome = false) {
  const pOpen = pointerSocket?.ws?.readyState === WebSocket.OPEN;
  const awake = Date.now() <= pointerAwakeUntil;

  // Ultra-fast click when mouse is already anchored & hovering right on target
  if (!forceHome && !pointerBusy && pOpen && pointerAnchored && awake) {
    const { tx, ty } = normToPointerCoords(nx, ny);
    const moved = Math.abs(tx - pointerAbsX) > 2 || Math.abs(ty - pointerAbsY) > 2;
    jumpPointerDirect(pointerSocket, tx, ty);
    if (!moved) {
      pointerSocket.ws.send('type:click\n\n');
      pointerAwakeUntil = Date.now() + POINTER_AWAKE_MS;
      if (screenStreamRunning) {
        setTimeout(nudgeScreenStream, 35);
        setTimeout(nudgeScreenStream, 110);
      }
      return;
    }
    const gen = ++pointerJobGen;
    pointerBusy = true;
    void (async () => {
      try {
        await sleep(POINTER_QUICK_CLICK_SETTLE_MS);
        if (gen !== pointerJobGen || pointerSocket?.ws?.readyState !== WebSocket.OPEN) return;
        pointerSocket.ws.send('type:click\n\n');
        pointerAwakeUntil = Date.now() + POINTER_AWAKE_MS;
        if (screenStreamRunning) {
          setTimeout(nudgeScreenStream, 35);
          setTimeout(nudgeScreenStream, 110);
        }
      } finally {
        if (gen === pointerJobGen) pointerBusy = false;
      }
    })();
    return;
  }

  const gen = ++pointerJobGen;
  pointerBusy = true;
  pendingHoverTarget = null;

  void (async () => {
    try {
      const sock = await ensurePointer();
      if (!sock || gen !== pointerJobGen) return;

      if (!await wakePointerIfNeeded(sock, gen)) return;
      if (!await anchorPointerTopLeft(sock, gen)) return;

      const { tx, ty } = normToPointerCoords(nx, ny);
      if (!jumpPointerDirect(sock, tx, ty)) return;

      await sleep(POINTER_CLICK_SETTLE_MS);
      if (gen !== pointerJobGen || sock.ws.readyState !== WebSocket.OPEN) return;

      sock.ws.send('type:click\n\n');
      pointerAwakeUntil = Date.now() + POINTER_AWAKE_MS;
      if (screenStreamRunning) {
        setTimeout(nudgeScreenStream, 35);
        setTimeout(nudgeScreenStream, 110);
      }
    } finally {
      if (gen === pointerJobGen) pointerBusy = false;
    }
  })();
}

function updatePointerScale(rawScale) {
  const scale = normalizePointerScale(rawScale);
  state.pointerScale = scale;
  invalidatePointerAnchor(false);
  if (device) {
    device = { ...device, pointerScale: scale };
    try { writeJson(DEVICE_FILE, device); } catch {}
  }
  broadcastState();
  return scale;
}

function sendWakeOnLan() {
  if (!device) return Promise.reject(problem(409, 'Primero vincula tu televisor en Mi TV.'));
  if (isAndroid) {
    if (!tv?.connected) return Promise.reject(problem(409, 'Android TV está fuera de línea. Enciéndelo con su control físico para reconectar.'));
    return tv.request(SCREEN_ON_URI);
  }
  if (!device.mac) return Promise.reject(problem(409, 'Configura el encendido remoto en Mi TV.'));
  if (wakeRequest) return wakeRequest;

  state.waking = true;
  clearTimeout(wakingTimer);
  wakingTimer = setTimeout(() => {
    state.waking = false;
    pendingOnConnect = null;
    broadcastState();
  }, 45_000);
  broadcastState();

  const target = device.id;
  wakeRequest = wakeTelevision(device).catch((error) => {
    if (device?.id === target) {
      clearTimeout(wakingTimer);
      state.waking = false;
      broadcastState();
    }
    throw error;
  }).finally(() => { wakeRequest = null; });
  return wakeRequest;
}

async function discoverIpFromArp() {
  if (!device?.mac || state.connected) return;
  const target = device;
  const peers = await neighbors();
  if (device !== target || state.connected) return;
  const match = [...peers].find(([ip, mac]) => ip !== device.ip && mac === device.mac);
  if (match && peers.get(device.ip) !== device.mac) saveDevice({ ...device, ip: match[0] }, true);
}

function saveDevice(next, reconnect = false) {
  writeJson(DEVICE_FILE, next);
  if (device?.id !== next.id) {
    pendingOnConnect = null;
    state.waking = false;
    clearTimeout(wakingTimer);
    state.volume = 20;
    state.muted = false;
  }
  device = next;
  state.pinnedApps = loadAppChoices();
  state.hiddenApps = appLibrary.record(next.id).hiddenApps || [];
  state.ip = next.ip;
  state.deviceId = next.id;
  state.deviceName = next.name;
  state.configured = true;
  state.pointerScale = normalizePointerScale(next.pointerScale);
  state.lanUrl = 'http://' + getLanIp() + ':' + PUBLIC_PORT + '?device=' + next.id;
  if (reconnect) initTvClient();
  broadcastState();
}

function initTvClient() {
  const previous = tv;
  tv = null;
  if (previous) void previous.disconnect();
  pointerSocket?.ws.close();
  pointerSocket = null;
  pointerConnecting = null;
  invalidatePointerAnchor(true);
  queuedVol = null;
  state.connected = false;
  state.powerState = 'off';
  state.keyboardFocus = null;
  state.keyboardHidden = false;
  state.appId = '';
  state.appName = '';
  if (!device || !privateIp(device.ip)) return;

  const client = isAndroid ? new AndroidClient(device) : createKonnectClient({
    url: tvUrl(device),
    clientKey: device.clientKey,
    learnMac: false,
    reconnect: 1700,
    handshakeTimeout: 1500,
    timeout: 3500,
    keepalive: true,
    keepaliveInterval: 6000,
    keepaliveGracePeriod: 3000,
    wsOptions: { perMessageDeflate: false, maxPayload: 8 * 1024 * 1024 },
    saveKey(key, callback) {
      try {
        if (tv === client) {
          client.clientKey = key;
          saveDevice({ ...device, clientKey: key });
        }
        callback();
      } catch (error) { callback(error); }
    }
  });
  tv = client;

  let authPrompt = false;
  client.on('connect', () => {
    if (tv !== client) return;
    client.ws?._socket?.setNoDelay?.(true);
    authPrompt = false;
    state.connected = true;
    if (isAndroid) Object.assign(capabilities, client.capabilities);
    state.waking = false;
    clearTimeout(wakingTimer);
    if (!isAndroid && (state.powerState === 'off' || state.powerState === 'standby')) {
      state.powerState = 'on';
    }
    broadcastState();

    // Pre-warm pointer socket immediately so first button press has 0ms setup latency
    ensurePointer();
    // Pre-warm HTTPS keep-alive socket & TLS session cache in background for instant live screen view
    setTimeout(() => {
      if (!isAndroid && tv === client && screenIsReady() && state.powerState !== 'screen_off' && !screenStreamRunning) {
        captureTv(client, device.ip, { fast: true }).then((frame) => {
          if (tv === client && !latestScreenFrame) {
            const header = Buffer.from([frame.mime === 'image/png' ? 2 : 1]);
            latestScreenFrame = {
              image: frame.image,
              mime: frame.mime,
              packet: Buffer.concat([header, frame.image], frame.image.length + 1),
              at: Date.now(),
              deviceId: device.id
            };
          }
        }).catch(() => {});
      }
    }, 500).unref();
    if (!isAndroid) void currentAppLibrary().catch(() => {});

    // Live real-time subscriptions (updates UI even if physical remote or Laya voice is used!)
    client.subscribe('ssap://com.webos.service.ime/registerRemoteKeyboard', (err, res) => {
      if (tv !== client) return;
      state.keyboardFocus = err ? null : res?.currentWidget?.focus === true;
      state.keyboardHidden = !err && res?.currentWidget?.hiddenText === true;
      broadcastState();
    });
    client.subscribe(VOLUME_URI, (err, res) => {
      if (tv !== client || err || !res) return;
      if (typeof res.volume === 'number') state.volume = res.volume;
      if (typeof res.muted === 'boolean') state.muted = res.muted;
      broadcastState();
    });

    client.subscribe(FOREGROUND_URI, (err, res) => {
      if (tv !== client || err || !res) return;
      setForeground(res.appId);
    });

    client.subscribePowerState((err, res) => {
      if (tv !== client || err || !res) return;
      state.powerState = res.state || 'on';
      if (state.powerState === 'standby' || state.powerState === 'off') {
        state.appName = '';
      }
      broadcastState();
    });

    if (pendingOnConnect) {
      const fn = pendingOnConnect;
      pendingOnConnect = null;
      setTimeout(() => { Promise.resolve(fn()).catch(() => {}); }, 350);
    }
    if (!isAndroid && !device.mac) {
      learnMac(client, device.ip).then((mac) => {
        if (mac && client === tv && !device.mac) saveDevice({ ...device, mac });
      }).catch(() => {});
    }
  });

  client.on('close', () => {
    if (tv !== client) return;
    state.connected = false;
    state.keyboardFocus = null;
    state.keyboardHidden = false;
    pointerSocket?.ws.close();
    pointerSocket = null;
    if (!state.waking) state.powerState = 'off';
    state.appId = '';
    state.appName = '';
    youtubeForegroundSince = 0;
    broadcastState();
  });

  client.on('prompt', () => { authPrompt = true; });
  client.on('error', () => {
    if (authPrompt && tv === client) {
      authPrompt = false;
      void client.disconnect();
    }
  });
}

setInterval(() => { discoverIpFromArp().catch(() => {}); }, 15_000).unref();

// --- Ultra-fast TV Actions ---

async function pressButton(rawKey) {
  const key = String(rawKey || 'ENTER').toUpperCase().trim();
  if (!/^[A-Z0-9_]+$/.test(key)) return false;
  if (isAndroid) { try { return tv?.key(key) || false; } catch { return false; } }

  const client = tv;
  const sock = await ensurePointer();
  if (client !== tv || !client?.connected) return false;
  try {
    if (sock?.send('button', { name: key })) return true;
    if (key === 'MUTE') {
      await client.request('ssap://audio/setMute', { mute: !state.muted });
    } else if (KEY_FALLBACKS[key]) {
      await client.request(KEY_FALLBACKS[key]);
    } else return false;
    return true;
  } catch { return false; }
}

function setVolumeCoalesced(level) {
  if (!capabilities.volumeAbsolute) return;
  const vol = Math.max(0, Math.min(100, Math.round(Number(level) || 0)));
  state.volume = vol;
  if (vol > 0 && state.muted) state.muted = false;
  broadcastState();

  queuedVol = vol;
  if (volInFlight || !tv || !tv.connected) return;

  const flush = async () => {
    volInFlight = true;
    while (queuedVol !== null && tv && tv.connected) {
      const target = queuedVol;
      queuedVol = null;
      await tv.request('ssap://audio/setVolume', { volume: target }).catch(() => {});
    }
    volInFlight = false;
  };
  flush();
}

async function launchOnClient(client, nameOrId, params) {
  const key = String(nameOrId || '').toLowerCase().trim();
  const entry = APPS[key];
  const appId = entry ? entry.id : typeof nameOrId === 'string' ? nameOrId.replace(/^installed:/, '') : '';
  if (!client?.connected || typeof appId !== 'string' || !/^[a-zA-Z0-9._-]{1,100}$/.test(appId)) return false;
  try {
    await client.request('ssap://system.launcher/launch', { ...params, id: appId });
    return true;
  } catch {
    if (!entry?.fallback) return false;
    try {
      await client.request('ssap://system.launcher/launch', { ...params, id: entry.fallback });
      return true;
    } catch {
      return false;
    }
  }
}

async function launchApp(nameOrId, params) {
  if (!device) return false;
  if (isAndroid) {
    try {
      await ensureTvOn(device.id);
      return launchOnClient(tv, nameOrId, params);
    } catch { return false; }
  }
  if (!state.connected || state.powerState === 'standby' || state.powerState === 'off') {
    const target = device.id;
    const pending = () => target === device?.id && launchOnClient(tv, nameOrId, params);
    pendingOnConnect = pending;
    try {
      await sendWakeOnLan();
      return true;
    } catch {
      if (pendingOnConnect === pending) pendingOnConnect = null;
      return false;
    }
  }
  const client = tv;
  if (state.powerState === 'screen_off' && client?.connected) {
    await client.request(SCREEN_ON_URI).catch(() => {});
  }
  return client === tv && launchOnClient(client, nameOrId, params);
}

async function playYoutubeQuery(rawQuery) {
  const clean = String(rawQuery || '')
    .replace(/^(?:busca|buscar|b[uú]scame|buscame|pon|poner|reproduce|reproducir)\s+/i, '')
    .replace(/\s+en\s+(?:youtube|la\s+tv|el\s+televisor|la\s+tele|el\s+tv)$/i, '')
    .trim();
  if (!clean) return { ok: false };

  const video = await resolveYoutubeVideoId(clean);
  if (video) {
    const ok = await launchApp('youtube', youtubeParams(video.videoId));
    return { ok, label: ok ? video.title || clean : 'Revisa la conexión en Mi TV' };
  }

  const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(clean)}`;
  const ok = await launchApp('youtube', {
    contentId: searchUrl,
    params: { contentId: searchUrl, contentTarget: searchUrl }
  });
  return { ok, label: ok ? clean : 'Revisa la conexión en Mi TV' };
}

function screenIsReady() {
  return tv?.connected && !['standby', 'off'].includes(state.powerState);
}

async function ensureTvOn(deviceId) {
  if (!screenIsReady()) {
    await sendWakeOnLan();
    const deadline = Date.now() + 44_000;
    while (!screenIsReady() && device?.id === deviceId && Date.now() < deadline) {
      await sleep(250);
    }
  }
  if (device?.id !== deviceId || !screenIsReady()) {
    throw problem(409, 'El TV no encendió. Revisa el encendido remoto en Mi TV.');
  }
  if (state.powerState === 'screen_off') {
    await tv.request(SCREEN_ON_URI).catch(() => {
      throw problem(409, 'El TV no pudo encender la pantalla.');
    });
    state.powerState = 'on';
    broadcastState();
  }
}

function setForeground(appId) {
  if (appId !== state.appId) youtubeForegroundSince = appId === APPS.youtube.id ? Date.now() : 0;
  state.appId = appId || '';
  state.appName = SCHEDULE_APPS['installed:' + state.appId] || (isAndroid && Object.values(APPS).find(app => app.id === appId)?.label) || friendlyAppName(state.appId);
  broadcastState();
}

async function waitForApp(client, key, seconds = 15) {
  const { id, fallback, label } = APPS[key] || { id: key.replace(/^installed:/, ''), label: SCHEDULE_APPS[key] || key };
  const matches = (appId) => Boolean(appId && (appId === id || appId === fallback));
  const deadline = Date.now() + seconds * 1000;
  while (client === tv && screenIsReady()) {
    if (matches(state.appId)) return;
    if (Date.now() >= deadline) break;
    await sleep(Math.min(225, deadline - Date.now()));
  }
  if (client === tv && screenIsReady()) {
    const foreground = await client.request(FOREGROUND_URI).catch(() => null);
    if (client === tv && screenIsReady() && matches(foreground?.appId)) {
      setForeground(foreground.appId);
      return;
    }
  }
  throw problem(503, 'El TV no confirmó que se abriera ' + label + '.');
}

async function pressScheduledButtons(step, deviceId) {
  let first = true;
  for (const { key, times } of step.buttons) {
    for (let count = 0; count < times; count++) {
      if (!first) await sleep(step.intervalMs);
      first = false;
      if (device?.id !== deviceId || !screenIsReady()) {
        throw problem(409, 'El TV se desconectó durante la secuencia de botones.');
      }
      if (!await pressButton(key)) {
        const label = REMOTE_BUTTONS.find(([id]) => id === key)?.[1] || key;
        throw problem(503, 'El TV no pudo recibir el botón «' + label + '».');
      }
    }
  }
}

async function performScheduleStep(step, deviceId) {
  if (device?.id !== deviceId) throw problem(409, 'El televisor de la programación cambió.');
  if (step.type === 'wait') { await sleep(step.seconds * 1000); return; }
  if (step.type === 'power_on') { await ensureTvOn(deviceId); return; }
  if (!screenIsReady()) throw problem(409, 'El TV no está disponible. Agrega Encender TV como primer paso.');
  if (step.type === 'remote_keys') {
    await ensureTvOn(deviceId);
    return pressScheduledButtons(step, deviceId);
  }
  const client = tv;
  if (step.type === 'bluetooth_device') {
    if (isAndroid || process.platform !== 'win32') throw problem(422, 'La navegación Bluetooth requiere un LG en español y Roho en Windows.');
    const check = () => {
      if (tv !== client || device?.id !== deviceId || !screenIsReady()) throw problem(409, 'Cambió la conexión con el TV.');
    };
    return connectHeadphones(step.name, {
      async open() {
        await client.request('ssap://system.launcher/close', { id: APPS.settings.id }).catch(() => {});
        await sleep(650);
        check();
        if (!await launchOnClient(client, 'settings')) throw problem(409, 'El TV no abrió Ajustes.');
      },
      async capture() { check(); return (await captureConnectedTv(deviceId, true)).image; },
      async press(key) { check(); if (!await pressButton(key)) throw problem(503, 'El TV no recibió la tecla.'); }
    });
  }
  if (step.type === 'youtube') {
    await ensureTvOn(deviceId);
    const target = tv;
    if (state.appId === APPS.youtube.id && youtubeForegroundSince) {
      const remaining = 1300 - (Date.now() - youtubeForegroundSince);
      if (remaining > 0) await sleep(remaining);
    }
    if (!await launchOnClient(target, 'youtube', youtubeParams(step.videoId))) {
      throw problem(409, 'El TV no aceptó el video. Revisa que YouTube esté instalado.');
    }
    await waitForApp(target, 'youtube');
  } else if (step.type === 'app') {
    await ensureTvOn(deviceId);
    const target = tv;
    if (!await launchOnClient(target, step.app)) throw problem(409, 'El TV no pudo abrir ' + SCHEDULE_APPS[step.app] + '.');
    const appId = APPS[step.app]?.id || step.app.replace(/^installed:/, '');
    // LG can show Settings over the foreground app without changing its reported ID.
    const settingsPanel = !isAndroid && appId === 'com.palm.app.settings';
    if (target !== tv || device?.id !== deviceId || !screenIsReady()) throw problem(409, 'El TV se desconectó al abrir la aplicación.');
    if (!settingsPanel && (step.waitForApp || step.app === 'youtube')) {
      await waitForApp(target, step.app, step.waitForApp ? 25 : 15);
    }
  } else if (step.type === 'wait_app') {
    await waitForApp(client, step.app, step.seconds);
  } else if (step.type === 'media') {
    if (!await mediaAction(step.action, client)) throw problem(503, 'El TV no respondió al control de reproducción.');
  } else if (step.type === 'mute') {
    await client.request('ssap://audio/setMute', { mute: step.enabled }).catch(() => {
      throw problem(409, 'El TV no respondió al cambio de sonido.');
    });
  } else if (step.type === 'screen') {
    if (step.enabled) await ensureTvOn(deviceId);
    else if (state.powerState !== 'screen_off') {
      await client.request(SCREEN_OFF_URI).catch(() => { throw problem(409, 'El TV no pudo apagar la pantalla.'); });
      state.powerState = 'screen_off';
      broadcastState();
    }
  } else if (step.type === 'notice') {
    await showTvNotice(client, step.message).catch(() => { throw problem(409, 'El TV no pudo mostrar el aviso.'); });
  } else if (step.type === 'volume') {
    await client.request('ssap://audio/setVolume', { volume: step.volume }).catch(() => {
      throw problem(409, 'El TV no respondió al cambio de volumen.');
    });
  } else if (step.type === 'power_off') {
    await client.request('ssap://system/turnOff').catch(() => {
      throw problem(409, 'El TV no confirmó el apagado.');
    });
  }
}

async function switchTrack(direction) {
  if (!tv || !tv.connected) return false;
  const isSpotify = (state.appId || '').toLowerCase().includes('spotify');
  if (isSpotify && direction === 'next' && spotifyNextKeys.length) {
    const sock = await ensurePointer();
    if (sock) {
      for (let i = 0; i < spotifyNextKeys.length; i++) {
        if (i > 0) await new Promise((r) => setTimeout(r, 240));
        sock.send('button', { name: spotifyNextKeys[i] });
      }
      return true;
    }
  }
  try {
    await tv.request(`ssap://media.controls/${direction === 'next' ? 'fastForward' : 'rewind'}`);
    return true;
  } catch {
    return pressButton(direction === 'next' ? 'FASTFORWARD' : 'REWIND');
  }
}

async function mediaAction(action, client = tv) {
  if (client !== tv || !client?.connected || !Object.hasOwn(MEDIA_ACTIONS, action)) return false;
  if (isAndroid && (action === 'next' || action === 'prev')) return pressButton(action === 'next' ? 'NEXT' : 'PREVIOUS');
  if (action === 'next' || action === 'prev') return switchTrack(action);
  try {
    await client.request('ssap://media.controls/' + action);
    return true;
  } catch {
    return client === tv && pressButton(action.toUpperCase());
  }
}

function showTvNotice(client, message) {
  return client.request('ssap://system.notifications/createToast', { message: '💬 ' + message });
}

// Deterministic Laya single + compound command router (<1ms parse)
async function executeLayaInput(rawText, tvAssistant = false) {
  const text = String(rawText || '').trim();
  if (!text) return { ok: false };

  // Split compound commands ("prende la tele y pon salsa", "pon rock y sube a 25")
  const parts = text.split(/\s*(?:,\s*(?:y\s+)?|\s+y\s+(?:luego\s+|despu[eé]s\s+)?|\s+luego\s+)\s*/i).filter(Boolean);
  if (parts.length === 2) {
    // Fused "abre youtube y busca X"
    if (/(?:abre|pon|inicia)\s+youtube/i.test(parts[0])) {
      const q = parts[1].replace(/^(?:busca|buscar|pon|poner|reproduce)\s+/i, '').trim();
      if (q) return playYoutubeQuery(q);
    }
    const r1 = await executeSingleLaya(parts[0], tvAssistant);
    const r2 = await executeSingleLaya(parts[1], tvAssistant);
    return { ok: true, label: r2.label || r1.label || 'Listo' };
  }
  return executeSingleLaya(text, tvAssistant);
}

async function executeSingleLaya(input, tvAssistant) {
  const t = input.trim();
  const low = t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  // Power on / off / screen
  if (/^(?:prende|prender|enciende|encender|arranca)\b/.test(low) && !/pantalla/.test(low)) {
    if (tv?.connected) await tv.request(SCREEN_ON_URI).catch(() => {});
    else {
      try { await sendWakeOnLan(); }
      catch (error) { return { ok: false, label: error.message }; }
    }
    return { ok: true, label: 'Encendiendo TV' };
  }
  if (/^(?:apaga|apagar)\s+(?:la\s+)?pantalla|^modo\s+audio|^solo\s+audio/.test(low)) {
    if (tv && tv.connected) await tv.request('ssap://com.webos.service.tvpower/power/turnOffScreen').catch(() => {});
    state.powerState = 'screen_off';
    broadcastState();
    return { ok: true, label: 'Modo audio' };
  }
  if (/^(?:prende|enciende)\s+(?:la\s+)?pantalla/.test(low)) {
    if (tv && tv.connected) await tv.request('ssap://com.webos.service.tvpower/power/turnOnScreen').catch(() => {});
    state.powerState = 'on';
    broadcastState();
    return { ok: true, label: 'Pantalla activa' };
  }
  if (/^(?:apaga|apagar|apague)(?:\s+(?:el\s+|la\s+)?(?:tv|tele|televisor|television))?$/.test(low)) {
    if (tv && tv.connected) await tv.request('ssap://system/turnOff').catch(() => {});
    return { ok: true, label: 'Apagando TV' };
  }

  // Toast / message on TV
  const mToast = t.match(/^(?:mensaje|aviso|notificacion|notificación|burbuja|toast|dile(?:\s+a\s+la\s+(?:tv|tele))?)[\s:]+(.+)$/i);
  if (mToast && tv && tv.connected) {
    const msg = `💬 ${mToast[1].trim()}`;
    await tv.request('ssap://system.notifications/createToast', { message: msg }).catch(() => {});
    return { ok: true, label: 'Mensaje enviado' };
  }

  // Volume exact number ("volumen 25", "sube a 30", "25%")
  const mVol = low.match(/(?:volumen|sube|subele|baja|bajale|ponlo|deja|al)\s*(?:el\s+volumen\s*)?(?:a|al|en|hasta)?\s*(\d{1,3})\s*%?$/i)
    || low.match(/^(\d{1,3})\s*%$/);
  if (mVol) {
    if (!capabilities.volumeAbsolute) return { ok: false, label: 'Este TV admite subir y bajar volumen, pero no fijar un porcentaje.' };
    const v = Math.max(0, Math.min(100, parseInt(mVol[1], 10)));
    setVolumeCoalesced(v);
    return { ok: true, label: `Volumen ${v}%` };
  }
  if (/^(?:silencia|mute|mutear|quita\s+el\s+sonido)/.test(low)) {
    if (tv && tv.connected) await tv.request('ssap://audio/setMute', { mute: true }).catch(() => {});
    state.muted = true;
    broadcastState();
    return { ok: true, label: 'Mute' };
  }
  if (/^(?:desilencia|unmute|desmutea|activa\s+el\s+sonido|quita\s+el\s+mute)/.test(low)) {
    if (tv && tv.connected) await tv.request('ssap://audio/setMute', { mute: false }).catch(() => {});
    state.muted = false;
    broadcastState();
    return { ok: true, label: 'Sonido activo' };
  }
  if (/^(?:sube|subele)(?:\s+el\s+volumen)?$/.test(low)) {
    await pressButton('VOLUMEUP');
    return { ok: true, label: 'Vol +' };
  }
  if (/^(?:baja|bajale)(?:\s+el\s+volumen)?$/.test(low)) {
    await pressButton('VOLUMEDOWN');
    return { ok: true, label: 'Vol -' };
  }

  // Playback
  if (/^(?:pausa|pausar|pause|deten)$/.test(low)) {
    if (tv && tv.connected) await tv.request('ssap://media.controls/pause').catch(() => {});
    return { ok: true, label: 'Pausa' };
  }
  if (/^(?:play|reanuda|continua|despausa|sigue)$/.test(low)) {
    if (tv && tv.connected) await tv.request('ssap://media.controls/play').catch(() => {});
    return { ok: true, label: 'Play' };
  }
  if (/^(?:siguiente|next|pasa|otra)/.test(low)) {
    await switchTrack('next');
    return { ok: true, label: 'Siguiente' };
  }
  if (/^(?:anterior|atras\s+cancion|retrocede)/.test(low)) {
    await switchTrack('prev');
    return { ok: true, label: 'Anterior' };
  }

  // Direct App match ("netflix", "abre disney", "hdmi 1", "spotify")
  const appClean = low
    .replace(/^(?:abre|abrir|pon|poner|inicia|lanza|ve\s+a|ir\s+a)\s+(?:la\s+app\s+de\s+)?/, '')
    .replace(/\s+en\s+(?:la\s+|el\s+)?(?:tv|tele|televisor|television)$/, '')
    .replace(/\s+/g, '')
    .trim();
  if (APPS[appClean]) {
    await launchApp(appClean);
    return { ok: true, label: APPS[appClean].label };
  }

  // Default: play/search directly on YouTube TV!
  if (tvAssistant && !/^(?:busca|buscar|pon|reproduce)\s+/.test(low)) return { ok: false };
  return playYoutubeQuery(t);
}

async function handleAction(msg) {
  const t0 = performance.now();
  lastControlInput = t0;
  switch (msg.t) {
    case 'btn':
      invalidatePointerAnchor(true);
      await pressButton(msg.k);
      break;
    case 'move': {
      invalidatePointerAnchor(false);
      const sock = await ensurePointer();
      if (sock) {
        sock.send('move', { dx: Number(msg.dx) || 0, dy: Number(msg.dy) || 0, down: msg.down ? 1 : 0 });
        pointerAwakeUntil = Date.now() + POINTER_AWAKE_MS;
      }
      return null; // Skip ack flood on 60fps cursor move
    }
    case 'click': {
      const sock = await ensurePointer();
      if (sock) {
        sock.send('click');
        pointerAwakeUntil = Date.now() + POINTER_AWAKE_MS;
      }
      break;
    }
    case 'scroll': {
      const sock = await ensurePointer();
      if (sock) {
        sock.send('scroll', { dx: Number(msg.dx) || 0, dy: Number(msg.dy) || 0 });
        pointerAwakeUntil = Date.now() + POINTER_AWAKE_MS;
      }
      return null;
    }
    case 'vol':
      setVolumeCoalesced(msg.v);
      break;
    case 'volStep': {
      const step = Number(msg.d) > 0 ? 1 : -1;
      state.volume = Math.max(0, Math.min(100, (state.volume ?? 20) + step));
      if (step > 0 && state.muted) state.muted = false;
      broadcastState();
      if (step > 0) {
        if (tv && tv.connected) tv.request('ssap://audio/volumeUp').catch(() => {});
        else await pressButton('VOLUMEUP');
      } else {
        if (tv && tv.connected) tv.request('ssap://audio/volumeDown').catch(() => {});
        else await pressButton('VOLUMEDOWN');
      }
      break;
    }
    case 'mute': {
      const nextMute = typeof msg.m === 'boolean' ? msg.m : !state.muted;
      state.muted = nextMute;
      broadcastState();
      if (tv && tv.connected) await tv.request('ssap://audio/setMute', { mute: nextMute }).catch(() => {});
      break;
    }
    case 'media':
      invalidatePointerAnchor(true);
      await mediaAction(msg.a);
      break;
    case 'app':
      invalidatePointerAnchor(true);
      if (!await launchApp(msg.id)) return { t: 'ack', label: 'No se pudo abrir. Comprueba que el dispositivo esté conectado y tenga esa app.' };
      break;
    case 'power':
      invalidatePointerAnchor(true);
      if (msg.a === 'on' || (!msg.a && (!state.connected || state.powerState === 'standby' || state.powerState === 'off'))) {
        if (state.powerState === 'screen_off' && tv?.connected) await tv.request(SCREEN_ON_URI).catch(() => {});
        else if (!screenIsReady()) {
          try { await sendWakeOnLan(); }
          catch (error) { return { t: 'ack', label: error.message }; }
        }
      } else if (state.powerState === 'screen_off') {
        if (tv && tv.connected) await tv.request('ssap://com.webos.service.tvpower/power/turnOnScreen').catch(() => {});
        state.powerState = 'on';
        broadcastState();
      } else {
        if (tv && tv.connected) await tv.request('ssap://system/turnOff').catch(() => {});
        state.powerState = 'standby';
        broadcastState();
      }
      break;
    case 'screen':
      if (!capabilities.screenMode) throw problem(422, 'Este dispositivo no admite modo audio.');
      invalidatePointerAnchor(true);
      if (!tv || !tv.connected) break;
      if (state.powerState === 'screen_off') {
        await tv.request('ssap://com.webos.service.tvpower/power/turnOnScreen').catch(() => {});
        state.powerState = 'on';
      } else {
        await tv.request(SCREEN_OFF_URI).catch(() => {});
        state.powerState = 'screen_off';
      }
      broadcastState();
      break;
    case 'toast':
      if (tv && tv.connected && msg.text) {
        const m = String(msg.text).trim();
        if (m) await showTvNotice(tv, m).catch(() => {});
      }
      break;
    case 'laya': {
      invalidatePointerAnchor(true);
      const res = await executeLayaInput(msg.q);
      return { t: 'ack', ms: Math.max(1, Math.round(performance.now() - t0)), label: res.label || '' };
    }
    case 'pointerScale': {
      const scale = updatePointerScale(msg.scale);
      return { t: 'ack', ms: Math.max(1, Math.round(performance.now() - t0)), label: `Precisión ${scale.toFixed(2)}×` };
    }
    default:
      break;
  }
  return { t: 'ack', ms: Math.max(1, Math.round(performance.now() - t0)) };
}

// --- HTTP + WebSocket Server ---

let cachedHtml = null;
let cachedHtmlMtime = 0;

function getCompiledUiHtml() {
  const st = fs.statSync(UI_PATH);
  if (!cachedHtml || st.mtimeMs !== cachedHtmlMtime) {
    cachedHtml = Buffer.from(
      fs.readFileSync(UI_PATH, 'utf8').replace('<!-- PHOSPHOR_SPRITE -->', PHOSPHOR_SPRITE),
      'utf8'
    );
    cachedHtmlMtime = st.mtimeMs;
  }
  return cachedHtml;
}

let pairing = null;
let pairingController = null;
let discovery = null;
let captureInFlight = null;
let lastControlInput = -Infinity;

// --- Ultra-Low-Latency Live Screen Stream Producer ---
const HEARTBEAT_PACKET = Buffer.from([0]);
const screenClients = new Set();
let screenStreamRunning = false;
let screenShotSeq = 0;
let latestScreenSeq = 0;
let latestScreenFrame = null; // { image, mime, packet, at, deviceId }
let nudgeScreenWake = null;

function activeScreenViewers() {
  for (const client of screenClients) {
    if (client.readyState === WebSocket.OPEN && !client.paused) return true;
  }
  return false;
}

function canStreamScreen() {
  return Boolean(device && screenIsReady() && state.powerState !== 'screen_off' && !pairingController && activeScreenViewers());
}

function broadcastScreenPacket(packet) {
  for (const client of screenClients) {
    if (client.readyState === WebSocket.OPEN && !client.paused && client.bufferedAmount === 0) {
      client.send(packet, { binary: true });
    }
  }
}

function broadcastScreenStatus(payload) {
  const raw = JSON.stringify(payload);
  for (const client of screenClients) {
    if (client.readyState === WebSocket.OPEN) client.send(raw);
  }
}

function nudgeScreenStream() {
  if (nudgeScreenWake) {
    const wake = nudgeScreenWake;
    nudgeScreenWake = null;
    wake();
  }
  syncScreenStream();
}

function waitScreenGap(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (nudgeScreenWake === wake) nudgeScreenWake = null;
      resolve();
    }, ms);
    function wake() {
      clearTimeout(timer);
      resolve();
    }
    nudgeScreenWake = wake;
  });
}

function syncScreenStream() {
  if (screenStreamRunning || !canStreamScreen()) return;
  screenStreamRunning = true;

  const runWorker = async (workerIdx) => {
    if (workerIdx > 0) await sleep(90);
    let consecutiveErrors = 0;
    while (canStreamScreen()) {
      // Worker 1 yields cleanly during rapid Magic Cursor/arrow bursts so pointerSocket keeps <15ms priority
      if (workerIdx > 0 && performance.now() - lastControlInput < 130) {
        await waitScreenGap(55);
        continue;
      }
      const client = tv;
      const targetDevice = device;
      if (!client?.connected || !targetDevice) break;
      try {
        const frame = await captureTv(client, targetDevice.ip, {
          fast: true,
          onShot: () => ++screenShotSeq
        });
        consecutiveErrors = 0;
        if (client !== tv || device?.id !== targetDevice.id || !canStreamScreen()) break;
        if (frame.seq <= latestScreenSeq) continue;
        latestScreenSeq = frame.seq;

        const now = Date.now();
        const unchanged = latestScreenFrame &&
          latestScreenFrame.deviceId === targetDevice.id &&
          frame.image.equals(latestScreenFrame.image);
        if (!unchanged) {
          const header = Buffer.from([frame.mime === 'image/png' ? 2 : 1]);
          const packet = Buffer.concat([header, frame.image], frame.image.length + 1);
          latestScreenFrame = {
            image: frame.image,
            mime: frame.mime,
            packet,
            at: now,
            deviceId: targetDevice.id
          };
          broadcastScreenPacket(packet);
        } else {
          latestScreenFrame.at = now;
          broadcastScreenPacket( HEARTBEAT_PACKET );
        }
      } catch (error) {
        consecutiveErrors++;
        if (error?.statusCode === 403 || error?.statusCode === 409) {
          broadcastScreenStatus({ t: 'error', status: error.statusCode, message: error.message });
          break;
        }
        if (consecutiveErrors >= 4) {
          broadcastScreenStatus({ t: 'error', status: 503, message: error?.message || 'Esperando imagen del TV…' });
        }
        await sleep(Math.min(600, 110 * consecutiveErrors));
      }
    }
  };

  Promise.allSettled([runWorker(0), runWorker(1)]).finally(() => {
    screenStreamRunning = false;
    if (canStreamScreen()) setImmediate(syncScreenStream);
  });
}

async function captureConnectedTv(deviceId, fresh = false) {
  if (!fresh && latestScreenFrame && latestScreenFrame.deviceId === deviceId && (Date.now() - latestScreenFrame.at) < 350) {
    return { image: latestScreenFrame.image, mime: latestScreenFrame.mime };
  }
  if (fresh && captureInFlight) await captureInFlight.result.catch(() => {});
  if (!device || device.id !== deviceId || !screenIsReady() || state.powerState === 'screen_off') {
    throw problem(409, 'Enciende la pantalla del televisor vinculado para tomar una captura.');
  }
  const client = tv;
  if (captureInFlight?.client === client) return captureInFlight.result;
  const pending = { client };
  pending.result = (async () => {
    const headStart = 50 - (performance.now() - lastControlInput);
    if (headStart > 0) await sleep(headStart);
    if (client !== tv || device?.id !== deviceId || !screenIsReady()) throw problem(409, 'El televisor dejó de estar disponible.');
    return captureTv(client, device.ip, { fast: !fresh });
  })().then((frame) => {
    if (client !== tv || device?.id !== deviceId || !screenIsReady() || state.powerState === 'screen_off') {
      throw problem(409, 'La pantalla del televisor dejó de estar disponible.');
    }
    return frame;
  }).finally(() => {
    if (captureInFlight === pending) captureInFlight = null;
  });
  captureInFlight = pending;
  return pending.result;
}

function failureCapturePath(id, mime) {
  return path.join(FAILURE_CAPTURES_DIR, id + (mime === 'image/png' ? '.png' : '.jpg'));
}

async function saveFailureCapture(id, deviceId) {
  const { image, mime } = await captureConnectedTv(deviceId, true);
  await fs.promises.mkdir(FAILURE_CAPTURES_DIR, { recursive: true, mode: 0o700 });
  const file = failureCapturePath(id, mime);
  try {
    await fs.promises.writeFile(file, image, { flag: 'wx', mode: 0o600, flush: true });
  } catch (error) {
    if (error.code !== 'EEXIST') await fs.promises.rm(file, { force: true }).catch(() => {});
    throw error;
  }
  return mime;
}

function sendFrame(res, image, mime) {
  res.writeHead(200, { 'Content-Type': mime, 'Content-Length': image.length, 'Cache-Control': 'no-store' });
  res.end(image);
}

const scheduler = createScheduler({
  file: path.join(DATA_DIR, 'schedules.json'),
  timeZone: TIME_ZONE,
  apps: SCHEDULE_APPS,
  activeDevice: () => device,
  canRun: () => !pairingController,
  prepare: prepareYoutubeSteps,
  perform: performScheduleStep,
  captureFailure: saveFailureCapture,
  expireCapture: (run) => {
    if (!/^[a-f0-9-]{36}$/.test(run.id)) return;
    void fs.promises.rm(failureCapturePath(run.id, run.captureMime), { force: true }).catch(() => {});
  }
});

const sleepTimer = createSleepTimer({
  file: path.join(DATA_DIR, 'sleep-timer.json'),
  activeDevice: () => device,
  turnOff: async (deviceId) => {
    if (device?.id !== deviceId || pairingController) throw problem(409, 'Cambió el televisor. El apagado se canceló.');
    if (!tv?.connected) throw problem(409, 'No se pudo conectar al televisor para apagarlo.');
    const client = tv;
    if (['off', 'standby'].includes(state.powerState)) return;
    await client.request('ssap://system/turnOff');
    if (client === tv) {
      state.powerState = 'standby';
      broadcastState();
    }
  }
});

async function prepareYoutubeSteps(steps) {
  return Promise.all(steps.map(async (step, index) => {
    if (step.type !== 'youtube' || step.videoId) return step;
    const video = await resolveYoutubeVideoId(step.query);
    if (!video) {
      const error = problem(422, 'No pudimos encontrar el video del paso ' + (index + 1) + '. Prueba con el enlace exacto de YouTube.');
      error.failedStep = index + 1;
      throw error;
    }
    return { ...step, ...video };
  }));
}

async function saveSchedule(input, id) {
  if (isAndroid) {
    if (input.captureOnError || input.steps?.some(step => ['screen', 'notice', 'volume'].includes(step.type))) {
      throw problem(422, 'Este dispositivo admite botones de volumen, pero no volumen exacto, modo audio, avisos ni capturas. Ajusta esos pasos.');
    }
  }
  const validated = validateSchedule(input, SCHEDULE_APPS);
  const previous = id ? scheduler.snapshot().schedules.find((entry) => entry.id === id) : null;
  if (id && !previous) throw problem(404, 'Esta programación ya no existe.');
  const knownVideos = new Map((previous?.steps || [])
    .filter((step) => step.type === 'youtube' && step.videoId).map((step) => [step.query, step]));
  const steps = await prepareYoutubeSteps(validated.steps.map((step) => {
    if (step.type !== 'youtube') return step;
    return knownVideos.get(step.query) || { type: 'youtube', query: step.query };
  }));
  return scheduler.save({ ...input, steps }, id);
}

function deviceStatus() {
  return {
    device: publicDevice(device),
    connected: state.connected, waking: state.waking, powerState: state.powerState,
    pairing
  };
}

function startPairing(input) {
  const ip = typeof input.ip === 'string' ? input.ip.trim() : '';
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!networkOf(ip)) throw problem(422, 'Escribe la dirección IP local del televisor conectado a esta red.');
  if (name.length > 48) throw problem(422, 'Usa un nombre de hasta 48 caracteres.');
  if (scheduler.busy()) throw problem(409, 'Espera a que termine la programación en curso.');
  if (pairingController) {
    if (pairing.ip === ip) return pairing;
    throw problem(409, 'Ya hay una vinculación en curso.');
  }
  if (device?.ip === ip && state.connected) throw problem(409, 'Este televisor ya está vinculado.');
  const id = randomUUID();
  const controller = new AbortController();
  pairingController = controller;
  pairing = { id, ip, phase: 'connecting' };
  pairTelevision(ip, controller.signal, () => {
    if (pairingController === controller) pairing = { id, ip, phase: 'confirm' };
  }).then((registration) => {
    if (pairingController !== controller) return;
    const same = device && (device.mac && registration.mac ? device.mac === registration.mac : device.ip === ip);
    saveDevice({
      ...registration, ip, id: same ? device.id : randomUUID(),
      name: name || (same ? device.name : 'Mi televisor'),
      mac: registration.mac || (same ? device.mac : '')
    }, true);
    pairing = { id, ip, phase: 'done' };
  }).catch((error) => {
    if (pairingController !== controller) return;
    pairing = { id, ip, phase: 'error', message: error.statusCode ? error.message : 'No se pudo guardar la vinculación.' };
  }).finally(() => {
    if (pairingController === controller) pairingController = null;
  });
  return pairing;
}

function cancelPairing(id) {
  if (pairingController && pairing.id === id) {
    const controller = pairingController;
    pairing = null;
    pairingController = null;
    controller.abort();
  }
}

function updateDevice(input) {
  if (!device) throw problem(409, 'Primero vincula tu televisor.');
  if (pairingController) throw problem(409, 'Espera a que termine la vinculación.');
  if (scheduler.busy()) throw problem(409, 'Espera a que termine la programación en curso.');
  const mac = normalizeMac(input.mac);
  if (!mac) throw problem(422, 'Escribe los 12 caracteres de la dirección MAC del televisor.');
  saveDevice({ ...device, mac });
  return deviceStatus();
}

function trustedRequest(req) {
  if (IS_WORKER) return ['127.0.0.1', '::1'].includes((req.socket.remoteAddress || '').replace(/^::ffff:/, '')) && req.headers['x-roho-worker'] === process.env.ROHO_WORKER_TOKEN;
  const peer = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const local = (req.socket.localAddress || '').replace(/^::ffff:/, '');
  let host;
  try {
    host = new URL('http://' + req.headers.host);
  } catch { return false; }
  if (host.pathname !== '/' || host.search || host.hash || host.password || host.username ||
    Number(host.port || 80) !== PORT) return false;
  if (peer === '127.0.0.1' || peer === '::1') {
    if (!['localhost', '127.0.0.1', '[::1]'].includes(host.hostname)) return false;
  } else if (host.hostname !== local || !privateIp(peer)) {
    return false;
  }
  return !req.headers.origin || req.headers.origin === host.origin;
}

function localClient(req) {
  if (IS_WORKER) return req.headers['x-roho-worker'] === process.env.ROHO_WORKER_TOKEN && req.headers['x-roho-local'] === '1';
  return ['127.0.0.1', '::1'].includes((req.socket.remoteAddress || '').replace(/^::ffff:/, ''));
}

function sendJson(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

async function readBody(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site' ||
      req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    req.resume();
    throw problem(415, 'Envía los datos desde Roho en formato JSON.');
  }
  const chunks = [];
  const limit = /^\/api\/schedules(?:\/|\?|$)/.test(req.url) ? 128 * 1024 : 24_000;
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length <= limit) chunks.push(chunk);
  }
  if (length > limit) throw problem(413, 'Los datos son demasiado grandes.');
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {}
  throw problem(400, 'No se pudieron leer los datos.');
}

async function productApi(req, res, route) {
  const method = req.method;
  if (route === '/api/device' && method === 'GET') return sendJson(res, 200, deviceStatus());
  if (route === '/api/device/apps' && method === 'GET') return sendJson(res, 200, await currentAppLibrary());
  const iconRoute = method === 'GET' && route.match(/^\/api\/device\/app-icons\/([^/]+)\/([\w.-]+)$/);
  if (iconRoute) {
    if (!device || iconRoute[1] !== device.id) throw problem(404, 'Cambió el televisor.');
    const app = appLibrary.record(device.id).apps.find(item => item.id === iconRoute[2]);
    if (!app) throw problem(404, 'No se encontró esta aplicación.');
    const { bytes, mime } = await getTvAppIcon(device, app);
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
    return res.end(bytes);
  }
  if (route === '/api/schedules' && method === 'GET') {
    return sendJson(res, 200, {
      ...scheduler.snapshot(), device: deviceStatus().device, apps: SCHEDULE_APPS,
      remoteButtons: REMOTE_BUTTONS, limits: SCHEDULE_LIMITS, mediaActions: MEDIA_ACTIONS, capabilities
    });
  }
  if (route === '/api/device/sleep-timer' && method === 'GET') {
    return sendJson(res, 200, { timer: sleepTimer.snapshot(), serverNow: Date.now(), deviceId: device?.id || null });
  }
  const capture = method === 'GET' && route.match(/^\/api\/schedules\/history\/([a-f0-9-]{36})\/capture$/);
  if (capture) {
    if (!localClient(req)) throw problem(403, 'Abre Roho en este computador para ver la captura.');
    const run = scheduler.snapshot().history.find((entry) => entry.id === capture[1]);
    if (!['image/png', 'image/jpeg'].includes(run?.captureMime)) throw problem(404, 'Esa captura ya no está disponible.');
    const image = await fs.promises.readFile(failureCapturePath(run.id, run.captureMime)).catch((error) => {
      if (error.code === 'ENOENT') throw problem(404, 'Esa captura ya no está disponible.');
      throw error;
    });
    return sendFrame(res, image, run.captureMime);
  }
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) throw problem(404, 'Esta opción no existe.');
  const body = await readBody(req);
  if (route === '/api/device/check' && method === 'POST') {
    if (!device || body.deviceId !== device.id) throw problem(409, 'Selecciona de nuevo el dispositivo.');
    const checks = [
      { key: 'remote', label: 'Control remoto', status: tv?.connected ? 'ready' : 'pending', detail: tv?.connected ? 'Conexión disponible' : 'Enciende el dispositivo para comprobarlo' },
      { key: 'keyboard', label: 'Teclado', status: !capabilities.keyboard ? 'unsupported' : tv?.connected ? 'ready' : 'pending', detail: capabilities.keyboard ? 'Disponible cuando la app abre un campo compatible' : 'El dispositivo no habilitó el teclado remoto' }
    ];
    if (isAndroid) {
      checks.push({ key: 'appCatalog', label: 'Lista de aplicaciones', status: 'unsupported', detail: 'Android TV Remote no comparte las apps instaladas. Los botones del control son accesos compatibles.' },
        { key: 'preview', label: 'Pantalla en vivo', status: 'unsupported', detail: 'Este protocolo controla el equipo, pero no transmite su imagen.' },
        { key: 'pointer', label: 'Cursor y modo audio', status: 'unsupported', detail: 'Funciones propias de la conexión LG' });
    } else {
      try {
        const library = await currentAppLibrary();
        checks.push({ key: 'appCatalog', label: 'Lista de aplicaciones', status: library.cached ? 'pending' : 'ready', detail: library.cached ? 'Lista guardada; pendiente de comprobar en el TV' : library.apps.length + ' aplicaciones encontradas' });
      } catch { checks.push({ key: 'appCatalog', label: 'Lista de aplicaciones', status: 'pending', detail: 'El TV no entregó su catálogo. Puedes volver a comprobar.' }); }
      if (!tv?.connected || state.powerState !== 'on') checks.push({ key: 'preview', label: 'Pantalla en vivo', status: 'pending', detail: 'Enciende la pantalla del TV para comprobarla' });
      else {
        try { await captureConnectedTv(device.id, true); checks.push({ key: 'preview', label: 'Pantalla en vivo', status: 'ready', detail: 'Imagen recibida del TV; disponible desde este computador' }); }
        catch { checks.push({ key: 'preview', label: 'Pantalla en vivo', status: 'pending', detail: 'No se recibió imagen. Puede depender del modelo, permisos o contenido protegido.' }); }
      }
    }
    return sendJson(res, 200, { deviceId: device.id, checks });
  }
  if (route === '/api/device/sleep-timer' && ['POST', 'DELETE'].includes(method)) {
    if (pairingController) throw problem(409, 'Espera a que termine la vinculación.');
    if (method === 'POST' && (!tv?.connected || ['off', 'standby'].includes(state.powerState))) {
      throw problem(409, 'Enciende el TV antes de activar el temporizador.');
    }
    const timer = method === 'POST' ? sleepTimer.start(body) : sleepTimer.cancel(body);
    return sendJson(res, 200, { timer, serverNow: Date.now(), deviceId: device?.id || null });
  }
  if (route === '/api/device/keyboard' && method === 'POST') {
    const command = keyboardCommand(body);
    if (!device || body.deviceId !== device.id || pairingController) throw problem(409, 'Cambió el televisor. Abre de nuevo el teclado.');
    if (!tv?.connected || state.powerState !== 'on') throw problem(409, 'Enciende la pantalla del TV para escribir.');
    if (state.keyboardFocus !== true) throw problem(409, 'Abre un campo de texto en el TV. Algunas aplicaciones usan un teclado propio que no acepta escritura remota.');
    const client = tv;
    try { await client.request(...command); }
    catch { throw problem(502, 'El TV no aceptó el texto. Comprueba que el campo siga abierto antes de reenviar.'); }
    return sendJson(res, 200, { ok: true });
  }
  if (route === '/api/device/apps' && method === 'PATCH') {
    if (!device || body.deviceId !== device.id) throw problem(409, 'Cambió el televisor. Abre de nuevo sus aplicaciones.');
    const entry = appLibrary.setPinned(device.id, body.key, body.selected);
    state.pinnedApps = loadAppChoices();
    state.hiddenApps = entry.hiddenApps || [];
    broadcastState();
    return sendJson(res, 200, { deviceId: device.id, pinned: state.pinnedApps, hiddenApps: state.hiddenApps });
  }
  if (method === 'POST' && route === '/api/device/capture') {
    if (!capabilities.preview) throw problem(422, 'Este dispositivo no comparte imagen por este protocolo.');
    if (!localClient(req)) throw problem(403, 'Abre Roho en este computador para capturar la pantalla.');
    const { image, mime } = await captureConnectedTv(device?.id);
    return sendFrame(res, image, mime);
  }
  if (method === 'POST' && route === '/api/device/discover') {
    if (!discovery) discovery = discoverTelevisions().finally(() => { discovery = null; });
    return sendJson(res, 200, { devices: await discovery });
  }
  if (method === 'POST' && route === '/api/device/pair') return sendJson(res, 202, startPairing(body));
  if (method === 'DELETE' && route === '/api/device/pair') {
    cancelPairing(body.id);
    return sendJson(res, 200, deviceStatus());
  }
  if (method === 'PATCH' && route === '/api/device') return sendJson(res, 200, updateDevice(body));
  if (method === 'PATCH' && route === '/api/device/pointer') {
    const scale = updatePointerScale(body.pointerScale);
    return sendJson(res, 200, { pointerScale: scale });
  }
  if (method === 'POST' && route === '/api/youtube/resolve') {
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (!query || query.length > 300) throw problem(422, 'Escribe el nombre de la canción o pega su enlace de YouTube.');
    const video = await resolveYoutubeVideoId(query);
    if (!video) throw problem(422, 'No pudimos encontrar ese video. Prueba con su enlace exacto de YouTube.');
    return sendJson(res, 200, { video });
  }
  if (method === 'POST' && route === '/api/schedules/preview') {
    return sendJson(res, 202, { run: scheduler.previewDraft(body) });
  }
  if (method === 'POST' && route === '/api/schedules') return sendJson(res, 201, { schedule: await saveSchedule(body) });

  const item = route.match(/^\/api\/schedules\/([a-f0-9-]{36})(\/run)?$/);
  if (item) {
    const id = item[1];
    if (item[2] && method === 'POST') {
      const trigger = body.source === 'shortcut' ? 'shortcut' : 'manual';
      return sendJson(res, 202, { run: scheduler.runNow(id, trigger) });
    }
    if (!item[2] && method === 'PUT') return sendJson(res, 200, { schedule: await saveSchedule(body, id) });
    if (!item[2] && method === 'PATCH') {
      return sendJson(res, 200, { schedule: scheduler.setEnabled(id, body.enabled, body.revision) });
    }
    if (!item[2] && method === 'DELETE') {
      scheduler.remove(id, body.revision);
      return sendJson(res, 200, { ok: true });
    }
  }
  throw problem(404, 'Esta opción no existe.');
}

const deviceHub = IS_WORKER ? null : createDeviceHub({ directory: DATA_DIR, port: PORT,
  primaryDevice: () => device, primaryState: () => state, savePrimary: saveDevice });
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  if (!trustedRequest(req)) {
    sendJson(res, 403, { error: 'Abre Roho desde el computador o desde su dirección en la red local.' });
    return;
  }
  if (!req.url?.startsWith('/') || req.url.startsWith('//')) {
    sendJson(res, 400, { error: 'Dirección inválida.' });
    return;
  }
  const url = new URL(req.url, 'http://localhost');

  try {
    if (deviceHub && await deviceHub.route(req, res, url, readBody, sendJson)) return;
    if (url.pathname.startsWith('/api/device') || url.pathname.startsWith('/api/schedules') || url.pathname === '/api/youtube/resolve') {
      await productApi(req, res, url.pathname);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/state') {
      sendJson(res, 200, state);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/action') {
      const out = await handleAction(await readBody(req));
      sendJson(res, 200, { ok: true, ...(out || {}), state });
      return;
    }
    if (req.method === 'GET' && ['/remote_product.js', '/remote_product.css'].includes(url.pathname)) {
      const contentType = url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript';
      res.writeHead(200, { 'Content-Type': contentType + '; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(fs.readFileSync(path.join(PUBLIC_DIR, url.pathname.slice(1))));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
  } catch (error) {
    if (!error.statusCode) console.error('Control TV: error en', url.pathname, error.code || error.name);
    if (!res.headersSent) {
      sendJson(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudo guardar o procesar el cambio.' });
    } else {
      res.end();
    }
    return;
  }

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    try {
      const htmlBuf = getCompiledUiHtml();
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': htmlBuf.length,
        'Cache-Control': 'no-store'
      });
      res.end(htmlBuf);
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Missing remote_ui.html');
    }
    return;
  }

  if (req.method === 'GET' && url.pathname.startsWith('/fonts/')) {
    const safeName = path.basename(url.pathname);
    const filePath = path.join(FONTS_DIR, safeName);
    if (safeName.endsWith('.woff2') && fs.existsSync(filePath)) {
      res.writeHead(200, {
        'Content-Type': 'font/woff2',
        'Cache-Control': 'public, max-age=31536000, immutable'
      });
      res.end(fs.readFileSync(filePath));
      return;
    }
    res.writeHead(404);
    res.end('Not found');
    return;
  }

  if (req.method === 'GET' && url.pathname.startsWith('/icons/')) {
    const safeName = path.basename(url.pathname);
    const filePath = path.join(ICONS_DIR, safeName);
    if (safeName.endsWith('.svg') && fs.existsSync(filePath)) {
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=86400'
      });
      res.end(fs.readFileSync(filePath));
      return;
    }
    res.writeHead(404);
    res.end('Not found');
    return;
  }

  if (req.method === 'GET' && url.pathname.startsWith('/logos/')) {
    const safeName = path.basename(url.pathname);
    const filePath = path.join(LOGOS_DIR, safeName);
    if (safeName.endsWith('.svg') && fs.existsSync(filePath)) {
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=86400'
      });
      res.end(fs.readFileSync(filePath));
      return;
    }
    res.writeHead(404);
    res.end('Not found');
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 24_000, perMessageDeflate: false });
const wssScreen = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
server.requestTimeout = 20_000;
server.on('upgrade', async (req, socket, head) => {
  if (!trustedRequest(req)) { socket.destroy(); return; }
  let upgradeUrl;
  try {
    upgradeUrl = new URL(req.url, 'http://localhost');
    if (!['/ws', '/ws/screen'].includes(upgradeUrl.pathname)) { socket.destroy(); return; }
    if (deviceHub && await deviceHub.upgrade(req, socket, head, upgradeUrl)) return;
  } catch { socket.destroy(); return; }
  if (upgradeUrl.pathname === '/ws/screen') {
    if (!capabilities.preview) { socket.destroy(); return; }
    socket.setNoDelay?.(true);
    wssScreen.handleUpgrade(req, socket, head, (ws) => wssScreen.emit('connection', ws));
    return;
  }
  if (upgradeUrl.pathname !== '/ws' || !trustedRequest(req)) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    return;
  }
  socket.setNoDelay?.(true);
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
});
server.on('connection', (sock) => {
  if (sock && typeof sock.setNoDelay === 'function') sock.setNoDelay(true);
});

wssScreen.on('connection', (ws) => {
  ws.on('error', () => {});
  ws._socket?.setNoDelay?.(true);
  ws.paused = false;
  screenClients.add(ws);

  if (latestScreenFrame && latestScreenFrame.deviceId === device?.id && (Date.now() - latestScreenFrame.at) < 3000) {
    ws.send(latestScreenFrame.packet, { binary: true });
  }
  syncScreenStream();

  ws.on('message', (raw) => {
    const cmd = typeof raw === 'string' ? raw : raw.toString();
    if (cmd === 'pause') {
      ws.paused = true;
    } else if (cmd === 'resume') {
      ws.paused = false;
      syncScreenStream();
    }
  });

  ws.on('close', () => {
    screenClients.delete(ws);
  });
});

wss.on('connection', (ws) => {
  ws.on('error', () => {});
  if (ws._socket && typeof ws._socket.setNoDelay === 'function') {
    ws._socket.setNoDelay(true);
  }
  wsClients.add(ws);
  state.lanUrl = `http://${getLanIp()}:${PUBLIC_PORT}${device ? '?device=' + device.id : ''}`;
  ws.send(JSON.stringify({ t: 'state', s: state }));

  ws.on('message', async (raw) => {
    const str = typeof raw === 'string' ? raw : raw.toString();

    // --- ZERO-PARSE SYNCHRONOUS ULTRA-FAST HOT PATH (<0.03ms) ---
    if (str[0] !== '{') {
      lastControlInput = performance.now();
      const pOpen = pointerSocket && pointerSocket.ws && pointerSocket.ws.readyState === WebSocket.OPEN;
      if (str[0] === 'm' && str[1] === ':') {
        invalidatePointerAnchor(false);
        if (pOpen) {
          const move = str.match(/^m:(-?\d{1,5}),(-?\d{1,5})$/);
          if (move) {
            pointerSocket.ws.send(`type:move\ndx:${move[1]}\ndy:${move[2]}\ndown:0\n\n`);
            pointerAwakeUntil = Date.now() + POINTER_AWAKE_MS;
          }
        } else {
          ensurePointer();
        }
        return;
      }
      if (str[0] === 'p' && str[1] === ':') {
        const abs = str.match(/^p:(\d{1,5}),(\d{1,5})(?:,([01]))?$/);
        if (abs) {
          movePointerAbsolute(Number(abs[1]) / 10000, Number(abs[2]) / 10000, abs[3] === '1');
        }
        return;
      }
      if (str[0] === 't' && str[1] === ':') {
        const tap = str.match(/^t:(\d{1,5}),(\d{1,5})(?:,([01]))?$/);
        if (tap) {
          tapPointerAbsolute(Number(tap[1]) / 10000, Number(tap[2]) / 10000, tap[3] === '1');
        }
        return;
      }
      if (str === 'r:home') {
        invalidatePointerAnchor(false);
        movePointerAbsolute(0.5, 0.5, true);
        return;
      }
      if (str === 'c') {
        if (pOpen) {
          pointerSocket.ws.send('type:click\n\n');
          pointerAwakeUntil = Date.now() + POINTER_AWAKE_MS;
        } else {
          ensurePointer().then((s) => s && s.send('click'));
        }
        if (screenStreamRunning) setTimeout(nudgeScreenStream, 35);
        return;
      }
      if (str[0] === 's' && str[1] === ':') {
        if (pOpen && /^s:-?\d{1,5}$/.test(str)) {
          pointerSocket.ws.send(`type:scroll\ndx:0\ndy:${str.slice(2)}\n\n`);
          pointerAwakeUntil = Date.now() + POINTER_AWAKE_MS;
        } else {
          ensurePointer();
        }
        if (screenStreamRunning) setTimeout(nudgeScreenStream, 45);
        return;
      }
      if (str[0] === 'b' && str[1] === ':') {
        const key = str.slice(2);
        if (!/^[A-Z0-9_]{1,32}$/.test(key)) return;
        invalidatePointerAnchor(true);
        if (pOpen) {
          pointerSocket.ws.send(`type:button\nname:${key}\n\n`);
        } else {
          pressButton(key);
        }
        if (screenStreamRunning) setTimeout(nudgeScreenStream, 35);
        return;
      }
      if (str[0] === 'V' && str[1] === ':') {
        setVolumeCoalesced(str.slice(2));
        return;
      }
      if (str === 'v:1' || str === 'v:-1') {
        const step = str === 'v:1' ? 1 : -1;
        state.volume = Math.max(0, Math.min(100, (state.volume ?? 20) + step));
        if (step > 0 && state.muted) state.muted = false;
        invalidatePointerAnchor(true);
        if (pOpen) {
          pointerSocket.ws.send(`type:button\nname:${step > 0 ? 'VOLUMEUP' : 'VOLUMEDOWN'}\n\n`);
        } else if (tv && tv.connected) {
          tv.request(step > 0 ? 'ssap://audio/volumeUp' : 'ssap://audio/volumeDown').catch(() => {});
        }
        broadcastState();
        return;
      }
    }

    try {
      lastControlInput = performance.now();
      const msg = JSON.parse(str);
      const ack = await handleAction(msg);
      if (screenStreamRunning) setTimeout(nudgeScreenStream, 60);
      if (ack && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(ack));
      }
    } catch (error) {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'ack', label: error.statusCode ? error.message : 'No se pudo enviar el comando.' }));
    }
  });

  ws.on('close', () => {
    wsClients.delete(ws);
  });
});

initTvClient();
if (IS_WORKER) parentPort.on('message', message => { if (message.type === 'rename' && typeof message.name === 'string') saveDevice({ ...device, name: message.name }); });
setInterval(() => {
  try { scheduler.tick(); }
  catch (error) { console.error('Control TV: no se pudo actualizar la programación.', error.code || error.name); }
  void sleepTimer.tick().catch((error) => console.error('Roho: no se pudo actualizar el temporizador.', error.code || error.name));
}, 1000).unref();

server.listen(PORT, IS_WORKER ? '127.0.0.1' : undefined, () => {
  if (IS_WORKER) parentPort.postMessage({ type: 'listening', port: server.address().port });
  else { deviceHub.warm(); console.log(`Roho -> http://localhost:${PORT} | Red local -> http://${getLanIp()}:${PORT}`); }
});
module.exports = server;
