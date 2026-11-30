'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSleepTimer, keyboardCommand } = require('../src/remote_tools');

function fixture(t, turnOff = async () => {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'roho-tools-'));
  const file = path.join(directory, 'timer.json');
  t.after(() => { fs.rmSync(file, { force: true }); fs.rmdirSync(directory); });
  let stamp = 1_800_000_000_000;
  let device = { id: 'living-room' };
  const input = { deviceId: device.id, expectedId: null, minutes: 15 };
  return {
    input,
    create: () => createSleepTimer({ file, activeDevice: () => device, turnOff, now: () => stamp }),
    advance: ms => { stamp += ms; },
    changeDevice: () => { device = { id: 'bedroom' }; }
  };
}

test('timer survives restart and turns off only once when due', async t => {
  const calls = [];
  const env = fixture(t, async id => calls.push(id));
  env.create().start(env.input);
  env.advance(14 * 60_000);
  const resumed = env.create();
  await resumed.tick();
  assert.deepEqual(calls, []);
  env.advance(60_000);
  await resumed.tick();
  await resumed.tick();
  await env.create().tick();
  assert.deepEqual(calls, ['living-room']);
  assert.equal(resumed.snapshot().status, 'done');
});

test('replacement and cancellation protect against stale devices and pages', async t => {
  let calls = 0;
  const env = fixture(t, async () => calls++);
  const timer = env.create();
  const first = timer.start(env.input);
  assert.throws(() => timer.start(env.input), { statusCode: 409 });
  const next = timer.start({ ...env.input, expectedId: first.id, minutes: 30 });
  assert.throws(() => timer.cancel({ ...env.input, expectedId: first.id }), { statusCode: 409 });
  assert.throws(() => timer.cancel({ deviceId: 'other', expectedId: next.id }), { statusCode: 409 });
  timer.cancel({ ...env.input, expectedId: next.id });
  env.advance(60 * 60_000);
  await timer.tick();
  assert.equal(calls, 0);
  assert.equal(env.create().snapshot(), null);
});

test('a missed deadline or changed TV never shuts off another viewing session', async t => {
  let calls = 0;
  const env = fixture(t, async () => calls++);
  env.create().start(env.input);
  env.advance(17 * 60_000);
  const timer = env.create();
  await timer.tick();
  assert.equal(timer.snapshot().status, 'error');
  timer.start({ ...env.input, expectedId: timer.snapshot().id });
  env.changeDevice();
  env.advance(15 * 60_000);
  await timer.tick();
  assert.equal(calls, 0);
  assert.equal(timer.snapshot(), null);
});

test('in-flight expiry cannot fire twice or be replaced', async t => {
  let finish;
  const env = fixture(t, () => new Promise(resolve => { finish = resolve; }));
  const timer = env.create();
  const entry = timer.start(env.input);
  env.advance(15 * 60_000);
  const pending = timer.tick();
  await timer.tick();
  assert.equal(timer.snapshot().status, 'firing');
  assert.throws(() => timer.start({ ...env.input, expectedId: entry.id }), { statusCode: 409 });
  assert.throws(() => timer.cancel({ ...env.input, expectedId: entry.id }), { statusCode: 409 });
  finish();
  await pending;
  assert.equal(timer.snapshot().status, 'done');
});

test('TV failures surface without repeated shutdown attempts', async t => {
  let calls = 0;
  const env = fixture(t, async () => { calls++; throw new Error('unavailable'); });
  const timer = env.create();
  timer.start(env.input);
  env.advance(15 * 60_000);
  await timer.tick();
  await timer.tick();
  assert.equal(calls, 1);
  assert.equal(timer.snapshot().status, 'error');
});

test('timer presets and keyboard payloads validate before sending', t => {
  const env = fixture(t);
  assert.throws(() => env.create().start({ ...env.input, minutes: 0 }), { statusCode: 422 });
  for (const text of ['', '  ', 'x'.repeat(501), 'a\nb', 'a\0b']) {
    assert.throws(() => keyboardCommand({ action: 'insert', text }), { statusCode: 422 });
  }
  assert.deepEqual(keyboardCommand({ action: 'insert', text: 'Música en español 🎵' }),
    ['ssap://com.webos.service.ime/insertText', { text: 'Música en español 🎵', replace: 0 }]);
  assert.deepEqual(keyboardCommand({ action: 'delete' }), ['ssap://com.webos.service.ime/deleteCharacters', { count: 1 }]);
  assert.deepEqual(keyboardCommand({ action: 'enter' }), ['ssap://com.webos.service.ime/sendEnterKey', {}]);
  assert.throws(() => keyboardCommand({ action: 'power' }), { statusCode: 422 });
});
