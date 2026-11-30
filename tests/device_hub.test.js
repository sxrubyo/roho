'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { WebSocket } = require('ws');
const { publicDevice, localIp } = require('../src/device_hub');

test('public device metadata excludes pairing credentials and accepts routed private networks', () => {
  const value = publicDevice({ id: 'test', provider: 'android', name: 'Sala', ip: '192.168.1.128', certificate: { key: 'private' }, fingerprint: 'pin', clientKey: 'private' });
  assert.equal(value.platform, 'Google TV / Android TV');
  assert.equal(value.capabilities.preview, false);
  assert.equal(value.capabilities.keyboard, true);
  for (const key of ['certificate', 'fingerprint', 'clientKey']) assert.equal(value[key], undefined);
  assert.equal(localIp(' 192.168.1.128\u200B '), '192.168.1.128');
  for (const value of ['127.0.0.1', '8.8.8.8', 'http://192.168.1.128', '192.168.1.128:6467', '169.254.0.3']) assert.throws(() => localIp(value));
});

test('two device runtimes keep state, WebSockets and saved routines isolated across restart', { timeout: 22000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'roho-hub-test-'));
  const primary = { id: randomUUID(), name: 'LG fixture', ip: '198.51.100.20', provider: 'lg' };
  const secondary = { id: randomUUID(), name: 'Android fixture', ip: '198.51.100.21', provider: 'android' };
  const store = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data)); };
  store(path.join(directory, 'device.json'), primary);
  store(path.join(directory, 'devices', secondary.id, 'device.json'), secondary);
  store(path.join(directory, 'devices.json'), { devices: [{ ...publicDevice(primary), primary: true }, publicDevice(secondary)] });
  const available = net.createServer().listen(0, '127.0.0.1');
  await once(available, 'listening');
  const port = available.address().port;
  await new Promise(resolve => available.close(resolve));
  const base = 'http://127.0.0.1:' + port;
  let child;
  const stop = async () => {
    if (!child || child.exitCode !== null) return;
    const stopped = once(child, 'exit');
    child.kill();
    await stopped;
  };
  t.after(async () => {
    await stop();
    const target = fs.realpathSync(directory);
    assert.equal(path.dirname(target).toLowerCase(), fs.realpathSync(os.tmpdir()).toLowerCase());
    assert.ok(path.basename(target).startsWith('roho-hub-test-'));
    fs.rmSync(target, { recursive: true });
  });
  const start = async () => {
    child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'remote_server.js')], { cwd: path.join(__dirname, '..'), windowsHide: true,
      env: { ...process.env, REMOTE_DATA_DIR: directory, REMOTE_PORT: String(port), REMOTE_TIME_ZONE: 'America/Bogota' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    child.stdout.on('data', chunk => { log += chunk; });
    child.stderr.on('data', chunk => { log += chunk; });
    const deadline = Date.now() + 7500;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error('Fixture server failed: ' + log);
      try { if ((await fetch(base + '/api/state')).ok) return; } catch {}
      await delay(100);
    }
    throw new Error('Fixture server did not start: ' + log);
  };
  const request = async (route, selected, body, method) => {
    const response = await fetch(base + route + (selected ? '?device=' + selected : ''), body ? {
      method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    } : undefined);
    const result = await response.json();
    assert.equal(response.ok, true, JSON.stringify(result));
    return result;
  };
  await start();
  const [first, second] = await Promise.all([request('/api/state', primary.id), request('/api/state', secondary.id)]);
  assert.equal(first.deviceId, primary.id);
  assert.equal(second.deviceId, secondary.id);
  assert.equal(second.provider, 'android');
  assert.equal(second.capabilities.preview, false);
  const socket = new WebSocket('ws://127.0.0.1:' + port + '/ws?device=' + secondary.id);
  t.after(() => socket.terminate());
  const [raw] = await once(socket, 'message');
  assert.equal(JSON.parse(raw).s.deviceId, secondary.id);
  const response = once(socket, 'message');
  socket.send('v:1');
  const [updated] = await response;
  assert.equal(JSON.parse(updated).s.volume, second.volume + 1);
  assert.equal((await request('/api/state', primary.id)).volume, first.volume);
  socket.close();
  const created = await request('/api/schedules', secondary.id, { deviceId: secondary.id, name: 'Fixture routine', repeat: 'manual', enabled: true, steps: [{ type: 'wait', seconds: 1 }] });
  assert.equal(created.schedule.deviceId, secondary.id);
  assert.equal((await request('/api/schedules', primary.id)).schedules.length, 0);
  assert.equal((await request('/api/schedules', secondary.id)).schedules.length, 1);
  await request('/api/device/name', primary.id, { deviceId: primary.id, name: 'Renamed LG' }, 'PATCH');
  assert.equal((await request('/api/device')).device.id, primary.id);
  assert.equal((await fetch(base + '/api/state?device=missing')).status, 404);
  const checks = await request('/api/device/check', secondary.id, { deviceId: secondary.id });
  assert.equal(checks.checks.find(item => item.key === 'preview').status, 'unsupported');
  await stop();
  await start();
  assert.equal((await request('/api/schedules', secondary.id)).schedules[0].id, created.schedule.id);
  assert.equal((await request('/api/device')).device.name, 'Renamed LG');
});
