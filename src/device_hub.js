'use strict';

const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { randomUUID, randomBytes } = require('node:crypto');
const { Worker } = require('node:worker_threads');
const { WebSocket, WebSocketServer } = require('ws');
const mdns = require('multicast-dns');
const { readJson, writeJson, problem } = require('./product_store');
const { privateIp, networkOf, networks, discoverTelevisions, pairTelevision } = require('./tv_setup');
const { pairAndroid } = require('./android_tv');

const CAPABILITIES = {
  lg: { remote: true, keyboard: true, pointer: true, screenMode: true, preview: true, appCatalog: true, apps: true, volumeAbsolute: true, inputs: true, notices: true },
  android: { remote: true, keyboard: true, pointer: false, screenMode: false, preview: false, appCatalog: false, apps: true, volumeAbsolute: false, inputs: false, notices: false }
};
function providerOf(device) { return device?.provider === 'android' ? 'android' : 'lg'; }
function publicDevice(device) {
  if (!device) return null;
  const provider = providerOf(device);
  return { id: device.id, ip: device.ip, name: device.name, provider,
    platform: provider === 'android' ? 'Google TV / Android TV' : 'LG webOS',
    canWake: provider === 'android' || Boolean(device.mac), capabilities: { ...CAPABILITIES[provider], ...device.capabilities } };
}
function normalizeIp(raw) { return typeof raw === 'string' ? raw.replace(/[\u200B-\u200D\uFEFF]/g, '').trim() : ''; }
function localIp(raw) {
  const ip = normalizeIp(raw);
  if (!net.isIPv4(ip)) throw problem(422, 'Escribe una dirección IP como 192.168.0.12, sin http ni puerto.');
  if (!privateIp(ip) || networks().some(item => item.address === ip)) throw problem(422, 'Usa la dirección IP privada del televisor, no la del computador ni una dirección de Internet.');
  return ip;
}
function probePort(ip, port) {
  return new Promise(resolve => {
    const socket = net.connect({ host: ip, port, timeout: 1300 });
    let finished = false;
    const finish = open => { if (finished) return; finished = true; socket.destroy(); resolve(open); };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
  });
}
async function identifyDevice(raw) {
  const ip = localIp(raw);
  const [android, lgSecure, lgLegacy] = await Promise.all([probePort(ip, 6467), probePort(ip, 3001), probePort(ip, 3000)]);
  const providers = [...(android ? ['android'] : []), ...(lgSecure || lgLegacy ? ['lg'] : [])];
  if (!providers.length) throw problem(503, networkOf(ip)
    ? 'El equipo no responde al control LG ni Android TV. Enciéndelo, revisa su IP y que permita control por red. Ethernet y Wi-Fi son compatibles.'
    : 'No pudimos alcanzar el control del TV en ' + ip + '. Está en otra subred del PC (' + (networks()[0]?.address || 'sin conexión local') + '). Comprueba que los routers permitan comunicación entre ambas redes. Ethernet es compatible.');
  if (providers.length > 1) throw problem(409, 'El equipo ofrece más de una conexión. Elige su sistema para vincularlo.');
  return { ip, provider: providers[0] };
}
async function discoverAndroid() {
  const records = new Map();
  await Promise.all(networks().map(network => new Promise(resolve => {
    let browser;
    const finish = () => { clearTimeout(timer); try { browser?.destroy(); } catch {} resolve(); };
    const timer = setTimeout(finish, 2900);
    try {
      browser = mdns({ interface: network.address, multicast: true });
      browser.on('error', finish);
      browser.on('response', packet => {
        for (const record of [...(packet.answers || []), ...(packet.additionals || [])]) {
          if (records.size < 200 && ['PTR', 'SRV', 'A', 'TXT'].includes(record.type)) records.set(record.type + ':' + record.name, record);
        }
      });
      browser.query([{ name: '_androidtvremote2._tcp.local', type: 'PTR' }]);
    } catch { finish(); }
  })));
  const devices = [];
  for (const record of records.values()) {
    if (record.type !== 'SRV' || !record.name.endsWith('._androidtvremote2._tcp.local')) continue;
    const ip = records.get('A:' + record.data.target)?.data;
    if (ip && networkOf(ip) && !devices.some(item => item.ip === ip)) {
      devices.push({ ip, provider: 'android', name: record.name.replace('._androidtvremote2._tcp.local', '') });
    }
  }
  return devices;
}

function createDeviceHub({ directory, port, primaryDevice, primaryState, savePrimary }) {
  const registryFile = path.join(directory, 'devices.json');
  let registry = readJson(registryFile, { devices: [] });
  const primary = primaryDevice();
  if (primary && !registry.devices.some(item => item.id === primary.id)) {
    registry.devices.unshift({ ...publicDevice(primary), primary: true });
    writeJson(registryFile, registry);
  }
  const workers = new Map();
  let pairing = null, pairingController = null, androidPair = null, discovery = null;
  const bridge = new WebSocketServer({ noServer: true, maxPayload: 24_000, perMessageDeflate: false });
  const entryOf = id => registry.devices.find(item => item.id === id);
  function chosen(url) {
    const id = url.searchParams.get('device');
    if (!id) return registry.devices[0] || null;
    const entry = entryOf(id);
    if (!entry) throw problem(404, 'Este dispositivo ya no está disponible. Selecciona otro en Mi TV.');
    return entry;
  }
  function persist(entry) {
    const index = registry.devices.findIndex(item => item.id === entry.id);
    const devices = registry.devices.slice();
    if (index === -1) devices.push(entry); else devices[index] = entry;
    registry = { devices };
    writeJson(registryFile, registry);
  }
  function stateFor(entry) { return entry.primary ? primaryState() : workers.get(entry.id)?.state || { connected: false, powerState: 'off' }; }
  function describe(entry) {
    const data = entry.primary ? publicDevice(primaryDevice()) : entry;
    return { ...data, capabilities: { ...data.capabilities, ...stateFor(entry).capabilities }, connected: Boolean(stateFor(entry).connected), powerState: stateFor(entry).powerState || 'off' };
  }
  function snapshot(url) {
    const selected = chosen(url);
    const current = selected ? describe(selected) : null;
    return { device: current, connected: current?.connected || false, powerState: current?.powerState || 'off',
      waking: selected ? Boolean(stateFor(selected).waking) : false, devices: registry.devices.map(describe), pairing,
      profiles: ['lg', 'android'] };
  }
  function startWorker(entry) {
    if (entry.primary) return Promise.resolve(null);
    if (workers.has(entry.id)) return workers.get(entry.id).ready;
    const token = randomBytes(32).toString('hex');
    const instance = { token, state: null, port: null };
    workers.set(entry.id, instance);
    instance.ready = new Promise((resolve, reject) => {
      const worker = instance.worker = new Worker(path.join(__dirname, 'remote_server.js'), {
        env: { ...process.env, ROHO_WORKER: '1', ROHO_WORKER_TOKEN: token, REMOTE_PORT: '0', REMOTE_PUBLIC_PORT: String(port),
          REMOTE_DATA_DIR: path.join(directory, 'devices', entry.id) }, stdout: true, stderr: true
      });
      worker.stdout.resume(); worker.stderr.resume();
      const timer = setTimeout(() => { reject(problem(503, 'No se pudo iniciar la conexión del dispositivo.')); void worker.terminate(); }, 8000);
      worker.on('message', message => {
        if (message.type === 'listening') { instance.port = message.port; clearTimeout(timer); resolve(instance); }
        if (message.type === 'state') instance.state = message.state;
      });
      worker.on('error', () => { clearTimeout(timer); reject(problem(503, 'La conexión del dispositivo se interrumpió. Intenta de nuevo.')); });
      worker.on('exit', () => { clearTimeout(timer); if (workers.get(entry.id) === instance) workers.delete(entry.id); reject(problem(503, 'La conexión del dispositivo se cerró.')); });
    });
    return instance.ready;
  }
  function warm() { for (const entry of registry.devices) if (!entry.primary) void startWorker(entry).catch(() => {}); }
  function isLocal(req) { return ['127.0.0.1', '::1'].includes((req.socket.remoteAddress || '').replace(/^::ffff:/, '')); }
  function headers(req, instance) {
    return { ...req.headers, host: '127.0.0.1:' + instance.port, 'x-roho-worker': instance.token, 'x-roho-local': isLocal(req) ? '1' : '0' };
  }
  async function proxy(req, res, url) {
    const selected = chosen(url);
    if (!selected || selected.primary) return false;
    const instance = await startWorker(selected);
    const outgoing = http.request({ hostname: '127.0.0.1', port: instance.port, method: req.method, path: url.pathname + url.search,
      headers: headers(req, instance), timeout: 60_000 }, incoming => {
      res.writeHead(incoming.statusCode, incoming.headers);
      incoming.pipe(res);
    });
    outgoing.on('timeout', () => outgoing.destroy());
    outgoing.on('error', () => { if (!res.headersSent) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'El dispositivo se está reconectando. Intenta de nuevo.' })); } else res.destroy(); });
    res.on('close', () => outgoing.destroy());
    req.pipe(outgoing);
    return true;
  }
  async function upgrade(req, socket, head, url) {
    const selected = chosen(url);
    if (!selected || selected.primary) return false;
    const instance = await startWorker(selected);
    const upstream = new WebSocket('ws://127.0.0.1:' + instance.port + url.pathname, {
      headers: headers(req, instance), perMessageDeflate: false, handshakeTimeout: 5000, maxPayload: 8 * 1024 * 1024
    });
    upstream.on('error', () => socket.destroy());
    socket.on('close', () => upstream.terminate());
    upstream.once('open', () => bridge.handleUpgrade(req, socket, head, client => {
      client.on('error', () => upstream.terminate());
      client.on('close', () => upstream.close());
      upstream.on('close', () => client.close());
      client.on('message', (data, binary) => { if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary }); });
      upstream.on('message', (data, binary) => {
        if (client.readyState !== WebSocket.OPEN) return;
        if (binary && client.bufferedAmount > 256_000) return;
        client.send(data, { binary });
      });
    }));
    return true;
  }
  async function beginPair(body) {
    if (pairingController) throw problem(409, 'Ya hay una vinculación en curso. Termínala o cancélala primero.');
    if (registry.devices.length >= 8) throw problem(409, 'Puedes vincular hasta ocho dispositivos.');
    const ip = localIp(body.ip);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name.length > 48) throw problem(422, 'Usa un nombre de hasta 48 caracteres.');
    if (registry.devices.some(item => item.ip === ip)) throw problem(409, 'Este dispositivo ya está guardado. Selecciónalo en Mi TV.');
    if (!['auto', 'lg', 'android', undefined].includes(body.provider)) throw problem(422, 'Selecciona LG o Google TV / Android TV.');
    const controller = pairingController = new AbortController();
    pairing = { id: randomUUID(), ip, phase: 'identifying', provider: body.provider || 'auto' };
    const job = pairing;
    void (async () => {
      try {
        const provider = !body.provider || body.provider === 'auto' ? (await identifyDevice(ip)).provider : body.provider;
        if (controller.signal.aborted) return;
        job.provider = provider; job.phase = 'connecting';
        let registration;
        if (provider === 'android') {
          androidPair = pairAndroid(ip, controller.signal, () => { job.phase = 'code'; });
          registration = await androidPair.promise;
        } else registration = await pairTelevision(ip, controller.signal, () => { job.phase = 'confirm'; });
        if (controller.signal.aborted) return;
        job.phase = 'checking';
        const next = { ...registration, id: randomUUID(), ip, provider, name: name || (provider === 'lg' ? 'Mi LG' : 'Mi Google TV') };
        writeJson(path.join(directory, 'devices', next.id, 'device.json'), next);
        const entry = publicDevice(next);
        persist(entry);
        await startWorker(entry);
        job.phase = 'done'; job.deviceId = next.id;
      } catch (error) {
        if (!controller.signal.aborted) { job.phase = 'error'; job.message = error.statusCode ? error.message : 'No se pudo vincular el dispositivo. Vuelve a intentarlo.'; }
      } finally { if (pairingController === controller) { pairingController = null; androidPair = null; } }
    })();
    return job;
  }
  async function route(req, res, url, readBody, sendJson) {
    const name = url.pathname, method = req.method;
    if (method === 'GET' && name === '/api/device') { sendJson(res, 200, snapshot(url)); return true; }
    if (name === '/api/device/discover' && method === 'POST') {
      await readBody(req);
      discovery ||= Promise.all([discoverTelevisions(), discoverAndroid()]).then(([lg, android]) => [
        ...lg.map(item => ({ ...item, provider: 'lg' })), ...android
      ]).finally(() => { discovery = null; });
      sendJson(res, 200, { devices: await discovery }); return true;
    }
    if (name === '/api/device/pair' && method === 'POST') { sendJson(res, 202, await beginPair(await readBody(req))); return true; }
    if (name === '/api/device/pair/code' && method === 'POST') {
      const body = await readBody(req);
      if (!androidPair || body.id !== pairing?.id || pairing.phase !== 'code') throw problem(409, 'Esta vinculación ya no está esperando un código.');
      androidPair.sendCode(body.code);
      pairing.phase = 'checking';
      sendJson(res, 202, { pairing }); return true;
    }
    if (name === '/api/device/pair' && method === 'DELETE') {
      const body = await readBody(req);
      if (body.id === pairing?.id && pairingController) { pairingController.abort(); pairing.phase = 'cancelled'; pairingController = null; androidPair = null; }
      sendJson(res, 200, snapshot(url)); return true;
    }
    if (name === '/api/device/name' && method === 'PATCH') {
      const body = await readBody(req), entry = entryOf(body.deviceId);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!entry) throw problem(404, 'Este dispositivo no está guardado.');
      if (!name || name.length > 48) throw problem(422, 'Escribe un nombre de 1 a 48 caracteres.');
      if (entry.primary) savePrimary({ ...primaryDevice(), name });
      else {
        const file = path.join(directory, 'devices', entry.id, 'device.json');
        writeJson(file, { ...readJson(file, {}), name });
        workers.get(entry.id)?.worker.postMessage({ type: 'rename', name });
      }
      persist({ ...entry, name });
      sendJson(res, 200, snapshot(url)); return true;
    }
    if (name.startsWith('/api/')) return proxy(req, res, url);
    return false;
  }
  return { route, upgrade, warm, snapshot };
}

module.exports = { createDeviceHub, publicDevice, CAPABILITIES, providerOf, identifyDevice, localIp, normalizeIp };
