'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setImmediate: settle } = require('node:timers/promises');
const { test } = require('node:test');
const { createClock, createScheduler } = require('../src/schedules');
const { resolveYoutubeVideoId, youtubeParams } = require('../src/youtube');

const base = {
  name: 'Música en la sala', time: '07:00', repeat: 'daily',
  steps: [{ type: 'power_on' }, { type: 'youtube', query: 'Vivir mi vida' }]
};

function fixture(context, perform, prepare, captureFailure) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'control-tv-schedule-'));
  const file = path.join(directory, 'schedules.json');
  context.after(() => { fs.rmSync(file, { force: true }); fs.rmdirSync(directory); });
  let now = Date.parse('2026-11-26T11:30:00Z');
  let device = { id: 'sala' };
  let available = true;
  const options = {
    file, timeZone: 'America/Bogota',
    apps: { youtube: 'YouTube', spotify: 'Spotify' }, now: () => now, activeDevice: () => device,
    canRun: () => available, perform, prepare, captureFailure
  };
  return {
    start: () => createScheduler(options),
    time: (iso) => { now = Date.parse(iso); },
    device: (next) => { device = next; },
    available: (next) => { available = next; }
  };
}

test('previews an unsaved draft on its TV, protects concurrent runs and reports the failing step', async context => {
  const performed = [];
  let resume;
  const gate = new Promise(resolve => { resume = resolve; });
  const scheduler = fixture(context, async (step, deviceId) => {
    performed.push([step.type, deviceId]);
    await gate;
    if (step.type === 'power_off') throw new Error('TV desconectado');
  }).start();
  const input = { expectedDeviceId: 'sala', steps: [{ type: 'power_on' }, { type: 'power_off' }] };
  assert.throws(() => scheduler.previewDraft({ ...input, expectedDeviceId: 'otra' }), { statusCode: 409 });
  const run = scheduler.previewDraft(input);
  assert.throws(() => scheduler.previewDraft(input), { statusCode: 409 });
  resume();
  await settle();
  const { history, schedules } = scheduler.snapshot();
  assert.deepEqual(performed, [['power_on', 'sala'], ['power_off', 'sala']]);
  assert.equal(schedules.length, 0);
  assert.equal(history[0].id, run.id);
  assert.equal(history[0].failedStep, 2);
  assert.equal(history[0].status, 'failed');
});

test('keeps existing routines when saving more than fifty', (context) => {
  const env = fixture(context, async () => {});
  const scheduler = env.start();
  const names = Array.from({ length: 51 }, (_, index) => `Rutina ${index + 1}`);
  names.forEach((name) => scheduler.save({ name, repeat: 'manual', shortcut: true, steps: [{ type: 'power_on' }] }));
  assert.deepEqual(scheduler.snapshot().schedules.map((schedule) => schedule.name), names);
  assert.deepEqual(env.start().snapshot().schedules.map((schedule) => schedule.name), names);
});

test('runs once at the local minute and keeps recurring schedules across a restart', async (context) => {
  const steps = [];
  const env = fixture(context, async (step) => { steps.push(step.type); });
  const scheduler = env.start();
  const schedule = scheduler.save(base);
  assert.equal(schedule.nextRunAt, Date.parse('2026-11-26T12:00:00Z'));
  scheduler.tick();
  assert.equal(scheduler.snapshot().history.length, 0);
  env.time('2026-11-26T12:00:01Z');
  scheduler.tick();
  scheduler.tick();
  await settle();
  assert.deepEqual(steps, ['power_on', 'youtube']);
  const restarted = env.start();
  restarted.tick();
  assert.equal(restarted.snapshot().history[0].status, 'done');
  assert.equal(restarted.snapshot().history[0].completedSteps, 2);
  assert.equal(restarted.snapshot().history.length, 1);
  assert.equal(restarted.snapshot().schedules[0].nextRunAt, Date.parse('2026-11-27T12:00:00Z'));
});

test('one-time schedules skip stale slots and manual trials leave the time intact', async (context) => {
  const calls = [];
  const env = fixture(context, async (step) => { calls.push(step.type); });
  const scheduler = env.start();
  const schedule = scheduler.save({ ...base, repeat: 'once', date: '2026-11-26' });
  scheduler.runNow(schedule.id);
  await settle();
  assert.equal(scheduler.snapshot().schedules[0].nextRunAt, schedule.nextRunAt);
  env.time('2026-11-26T12:06:00Z');
  scheduler.tick();
  assert.deepEqual(calls, ['power_on', 'youtube']);
  assert.equal(scheduler.snapshot().history[0].status, 'missed');
  const completed = scheduler.snapshot().schedules[0];
  assert.equal(completed.enabled, false);
  assert.equal(completed.nextRunAt, null);
  assert.throws(() => scheduler.setEnabled(schedule.id, true), { statusCode: 422 });
  const edited = scheduler.save({ ...base, repeat: 'once', date: '2026-11-27' }, schedule.id);
  assert.equal(edited.enabled, false);
  assert.equal(scheduler.setEnabled(edited.id, true).nextRunAt, Date.parse('2026-11-27T12:00:00Z'));
});

test('records a failure at the right step and never runs later actions', async (context) => {
  const calls = [];
  const env = fixture(context, async (step) => {
    calls.push(step.type);
    if (step.type === 'youtube') throw new Error('El TV rechazó el video.');
  });
  const scheduler = env.start();
  const schedule = scheduler.save({ ...base, steps: [...base.steps, { type: 'power_off' }] });
  scheduler.runNow(schedule.id);
  assert.throws(() => scheduler.runNow(schedule.id), { statusCode: 409 });
  assert.throws(() => scheduler.remove(schedule.id), { statusCode: 409 });
  await settle();
  assert.deepEqual(calls, ['power_on', 'youtube']);
  const result = scheduler.snapshot().history[0];
  assert.equal(result.completedSteps, 1);
  assert.equal(result.status, 'failed');
  assert.equal(result.error, 'El TV rechazó el video.');
});

test('interrupted attempts are recorded without replay and a replacement TV must be assigned explicitly', async (context) => {
  const env = fixture(context, () => new Promise(() => {}));
  const scheduler = env.start();
  const schedule = scheduler.save(base);
  env.time('2026-11-26T12:01:00Z');
  scheduler.tick();
  const restarted = env.start();
  restarted.tick();
  assert.equal(restarted.snapshot().history[0].status, 'interrupted');
  env.device({ id: 'otro' });
  env.time('2026-11-27T12:00:01Z');
  restarted.tick();
  assert.equal(restarted.snapshot().history.length, 1);
  assert.throws(() => restarted.runNow(schedule.id), { statusCode: 409 });
  assert.throws(() => restarted.save({ ...base, expectedDeviceId: 'sala' }, schedule.id), { statusCode: 409 });
  const reassigned = restarted.save({ ...base, expectedDeviceId: 'otro' }, schedule.id);
  assert.equal(reassigned.deviceId, 'otro');
  assert.throws(() => restarted.setEnabled(schedule.id, false, 1), { statusCode: 409 });
});

test('supports a draft without a TV, chosen weekdays and pause/resume', async (context) => {
  const env = fixture(context, async () => {});
  env.device(null);
  const scheduler = env.start();
  const input = { ...base, repeat: 'weekly', days: [6, 1] };
  const draft = scheduler.save(input);
  assert.equal(draft.deviceId, null);
  assert.equal(draft.enabled, false);
  env.device({ id: 'sala' });
  const ready = scheduler.save(input, draft.id);
  assert.equal(ready.nextRunAt, Date.parse('2026-11-28T12:00:00Z'));
  assert.equal(scheduler.setEnabled(ready.id, false).nextRunAt, null);
  env.available(false);
  assert.throws(() => scheduler.runNow(ready.id), { statusCode: 409 });
  const resumed = scheduler.setEnabled(ready.id, true);
  assert.equal(resumed.enabled, true);
  scheduler.remove(ready.id, resumed.revision);
  assert.equal(scheduler.snapshot().schedules.length, 0);
});

test('validates dates and skips the nonexistent time during a clock change', (context) => {
  const scheduler = fixture(context, () => {}).start();
  assert.throws(() => scheduler.save({ ...base, repeat: 'once', date: '2027-02-30' }), { statusCode: 422 });
  assert.throws(() => scheduler.save({ ...base, repeat: 'weekly', days: [] }), { statusCode: 422 });
  assert.throws(() => scheduler.save({ ...base, steps: [{ type: 'youtube', query: '' }] }), { statusCode: 422 });
  const clock = createClock('America/New_York');
  const daily = { repeat: 'daily', time: '02:30' };
  assert.equal(clock.next(daily, Date.parse('2026-03-08T05:00:00Z')), Date.parse('2026-03-09T06:30:00Z'));
  const repeated = { repeat: 'daily', time: '01:30' };
  const firstSlot = Date.parse('2026-11-01T05:30:00Z');
  assert.equal(clock.next(repeated, firstSlot - 1000), firstSlot);
  assert.equal(clock.next(repeated, firstSlot), Date.parse('2026-11-02T06:30:00Z'));
});

test('validates a legacy video before waking the TV and identifies the actual failed step', async (context) => {
  const touched = [];
  const env = fixture(context, async (step) => { touched.push(step.type); }, async () => {
    throw Object.assign(new Error('No se encontró el video.'), { failedStep: 2 });
  });
  const scheduler = env.start();
  scheduler.runNow(scheduler.save(base).id);
  await settle();
  assert.deepEqual(touched, []);
  const result = scheduler.snapshot().history[0];
  assert.equal(result.status, 'failed');
  assert.equal(result.completedSteps, 0);
  assert.equal(result.failedStep, 2);
});

test('a saved YouTube link uses the same native playback parameters as Alfred', async (context) => {
  const videoId = 'YXnjy5YlDwk';
  const query = 'https://youtu.be/' + videoId + '?si=share';
  const selected = await resolveYoutubeVideoId(query);
  assert.equal(selected.videoId, videoId);
  const env = fixture(context, async () => {});
  const schedule = env.start().save({ ...base, steps: [{ type: 'youtube', query, ...selected }] });
  const loaded = env.start().snapshot().schedules.find((entry) => entry.id === schedule.id);
  const url = 'https://www.youtube.com/watch?v=' + videoId;
  assert.deepEqual(youtubeParams(loaded.steps[0].videoId), {
    contentId: 'v=' + videoId,
    params: { contentId: 'v=' + videoId, contentTarget: url, target: url }
  });
});

test('saves repeated remote presses in user order and rejects invalid sequences', async (context) => {
  const env = fixture(context, async () => {});
  const scheduler = env.start();
  const remote = {
    type: 'remote_keys', intervalMs: 300,
    buttons: [
      { key: 'UP', times: 1 }, { key: 'LEFT', times: 3 },
      { key: 'ENTER', times: 1 }, { key: 'DOWN', times: 1 }
    ]
  };
  const routine = scheduler.save({ ...base, steps: [{ type: 'wait', seconds: 15 }, remote] });
  const stored = env.start().snapshot().schedules.find((item) => item.id === routine.id);
  assert.deepEqual(stored.steps, [{ type: 'wait', seconds: 15 }, remote]);
  assert.throws(() => scheduler.save({ ...base, steps: [{ ...remote, intervalMs: 0 }] }), { statusCode: 422 });
  assert.throws(() => scheduler.save({ ...base, steps: [{ ...remote, buttons: [{ key: 'UNKNOWN', times: 1 }] }] }), { statusCode: 422 });
  assert.throws(() => scheduler.save({ ...base, steps: [{ ...remote, buttons: [{ key: 'UP', times: 0 }] }] }), { statusCode: 422 });
  const excessive = { ...remote, buttons: Array.from({ length: 5 }, () => ({ key: 'UP', times: 25 })) };
  assert.throws(() => scheduler.save({ ...base, steps: [excessive] }), { statusCode: 422 });
});

test('keeps shortcuts manual across restarts and can promote one to a timed schedule', async (context) => {
  const steps = [];
  const env = fixture(context, async (step) => { steps.push(step); });
  const scheduler = env.start();
  const app = { type: 'app', app: 'spotify', waitForApp: true };
  const waitFor = { type: 'wait_app', app: 'spotify', seconds: 12 };
  const shortcut = scheduler.save({ name: 'Mi música', repeat: 'manual', shortcut: true, steps: [app, waitFor] });
  assert.equal(shortcut.nextRunAt, null);
  assert.equal(shortcut.enabled, false);
  assert.throws(() => scheduler.setEnabled(shortcut.id, true), { statusCode: 422 });
  env.time('2026-11-27T12:00:00Z');
  const restarted = env.start();
  restarted.tick();
  assert.equal(restarted.snapshot().history.length, 0);
  restarted.runNow(shortcut.id, 'shortcut');
  await settle();
  assert.deepEqual(steps, [app, waitFor]);
  assert.equal(restarted.snapshot().history[0].trigger, 'shortcut');
  const timed = restarted.save({ ...shortcut, repeat: 'daily', time: '13:00' }, shortcut.id);
  assert.equal(timed.shortcut, true);
  assert.equal(timed.enabled, true);
  assert.ok(timed.nextRunAt);
});

test('attaches a captured image to the failed run and preserves the exact failed step', async (context) => {
  const captured = [];
  const scheduler = fixture(context, async (step) => {
    if (step.type === 'wait_app') throw new Error('Se agotó la espera de Spotify.');
  }, null, async (runId, deviceId) => {
    captured.push({ runId, deviceId });
    return 'image/jpeg';
  }).start();
  const schedule = scheduler.save({
    ...base, captureOnError: true,
    steps: [{ type: 'power_on' }, { type: 'wait_app', app: 'spotify', seconds: 1 }]
  });
  const run = scheduler.runNow(schedule.id);
  await settle();
  assert.deepEqual(captured, [{ runId: run.id, deviceId: 'sala' }]);
  const result = scheduler.snapshot().history[0];
  assert.equal(result.status, 'failed');
  assert.equal(result.failedStep, 2);
  assert.equal(result.captureMime, 'image/jpeg');
});
