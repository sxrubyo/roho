'use strict';

const { randomUUID } = require('node:crypto');
const { problem, readJson, writeJson } = require('./product_store');
const { VIDEO_ID } = require('./youtube');

const DAY = 86_400_000;
const GRACE = 5 * 60_000;
const MAX_HISTORY = 60;
const SCHEDULE_LIMITS = Object.freeze({
  steps: 64, buttonRows: 24, repeats: 25, presses: 120,
  intervalMin: 120, intervalMax: 2000, intervalDefault: 300,
  waitStepSeconds: 120, waitTotalSeconds: 300
});
const MEDIA_ACTIONS = Object.freeze({ play: 'Reproducir', pause: 'Pausar', prev: 'Anterior', next: 'Siguiente' });
const REMOTE_BUTTONS = Object.freeze([
  ['UP', 'Arriba'], ['DOWN', 'Abajo'], ['LEFT', 'Izquierda'], ['RIGHT', 'Derecha'], ['ENTER', 'OK'],
  ['BACK', 'Atrás'], ['HOME', 'Inicio'], ['PLAY', 'Reproducir'], ['PAUSE', 'Pausar'], ['STOP', 'Detener'],
  ['REWIND', 'Retroceder'], ['FASTFORWARD', 'Avanzar'], ['VOLUMEUP', 'Subir volumen'], ['VOLUMEDOWN', 'Bajar volumen'],
  ['MUTE', 'Silenciar o activar sonido'], ['CHANNELUP', 'Canal siguiente'], ['CHANNELDOWN', 'Canal anterior'],
  ...Array.from({ length: 10 }, (_, n) => [String(n), String(n)])
]);
const allowedButtons = new Set(REMOTE_BUTTONS.map(([key]) => key));

function createClock(timeZone) {
  const format = new Intl.DateTimeFormat('sv-SE', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  const wallTime = (stamp) => format.format(stamp).replace(' ', 'T');

  function slot(date, time) {
    const target = date + 'T' + time;
    const nominal = Date.parse(target + ':00Z');
    if (Number.isNaN(nominal)) return null;
    const offsets = new Set([-DAY, 0, DAY].map((delta) => {
      const sample = nominal + delta;
      return Date.parse(wallTime(sample) + ':00Z') - sample;
    }));
    const matches = Array.from(offsets, (offset) => nominal - offset)
      .filter((stamp) => wallTime(stamp) === target);
    return matches.length ? Math.min(...matches) : null;
  }

  function next(schedule, after) {
    if (schedule.repeat === 'manual') return null;
    if (schedule.repeat === 'once') {
      const stamp = slot(schedule.date, schedule.time);
      return stamp > after ? stamp : null;
    }
    const today = Date.parse(wallTime(after).slice(0, 10) + 'T00:00:00Z');
    for (let day = 0; day <= 14; day++) {
      const localDate = new Date(today + day * DAY);
      if (schedule.repeat === 'weekly' && !schedule.days.includes(localDate.getUTCDay())) continue;
      const stamp = slot(localDate.toISOString().slice(0, 10), schedule.time);
      if (stamp > after) return stamp;
    }
    return null;
  }

  return { next, wallTime };
}

function validateSchedule(input, apps) {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 64) throw problem(422, 'Escribe un nombre de hasta 64 caracteres.');
  const { repeat } = input;
  if (!['manual', 'once', 'daily', 'weekly'].includes(repeat)) throw problem(422, 'Elige cuándo se repite.');
  const time = repeat === 'manual' ? null : input.time;
  if (repeat !== 'manual' && (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) {
    throw problem(422, 'Elige una hora válida.');
  }
  const days = Array.isArray(input.days) ? [...new Set(input.days)] : [];
  if (repeat === 'weekly' && (!days.length || days.some((day) => !Number.isInteger(day) || day < 0 || day > 6))) {
    throw problem(422, 'Marca al menos un día de la semana.');
  }
  const date = input.date;
  if (repeat === 'once' && (typeof date !== 'string' || !/^[2-9]\d{3}-\d\d-\d\d$/.test(date) ||
      new Date(Date.parse(date + 'T00:00:00Z') || 0).toISOString().slice(0, 10) !== date)) {
    throw problem(422, 'Elige una fecha válida.');
  }
  if (!Array.isArray(input.steps) || !input.steps.length || input.steps.length > SCHEDULE_LIMITS.steps) {
    throw problem(422, 'Agrega entre 1 y ' + SCHEDULE_LIMITS.steps + ' pasos.');
  }
  let waitSeconds = 0;
  let totalPresses = 0;
  const steps = input.steps.map((step, index) => {
    const position = index + 1;
    switch (step?.type) {
      case 'power_on':
      case 'power_off':
        return { type: step.type };
      case 'bluetooth_device': {
        const name = typeof step.name === 'string' ? step.name.trim() : '';
        if (!name || name.length > 80) throw problem(422, 'Escribe el nombre registrado de los audífonos.');
        return { type: step.type, name };
      }
      case 'youtube': {
        const query = typeof step.query === 'string' ? step.query.trim() : '';
        if (!query || query.length > 300) {
          throw problem(422, 'Escribe una canción o pega un enlace de YouTube en el paso ' + position + '.');
        }
        const verified = typeof step.videoId === 'string' && VIDEO_ID.test(step.videoId);
        return verified
          ? { type: 'youtube', query, videoId: step.videoId, title: typeof step.title === 'string' ? step.title.slice(0, 160) : '' }
          : { type: 'youtube', query };
      }
      case 'app':
        if (!Object.hasOwn(apps, step.app)) throw problem(422, 'Elige una aplicación en el paso ' + position + '.');
        return step.waitForApp === true
          ? { type: 'app', app: step.app, waitForApp: true }
          : { type: 'app', app: step.app };
      case 'wait_app':
        if (!Object.hasOwn(apps, step.app)) throw problem(422, 'Elige una aplicación en el paso ' + position + '.');
        if (!Number.isInteger(step.seconds) || step.seconds < 1 || step.seconds > SCHEDULE_LIMITS.waitStepSeconds) {
          throw problem(422, 'La espera por la aplicación debe ser de 1 a 120 segundos en el paso ' + position + '.');
        }
        waitSeconds += step.seconds;
        return { type: 'wait_app', app: step.app, seconds: step.seconds };
      case 'media':
        if (!Object.hasOwn(MEDIA_ACTIONS, step.action)) throw problem(422, 'Elige un control de reproducción en el paso ' + position + '.');
        return { type: 'media', action: step.action };
      case 'mute':
      case 'screen':
        if (typeof step.enabled !== 'boolean') throw problem(422, 'Elige una opción en el paso ' + position + '.');
        return { type: step.type, enabled: step.enabled };
      case 'notice': {
        const message = typeof step.message === 'string' ? step.message.trim() : '';
        if (!message || message.length > 200) throw problem(422, 'Escribe un aviso de hasta 200 caracteres en el paso ' + position + '.');
        return { type: 'notice', message };
      }
      case 'volume':
        if (!Number.isInteger(step.volume) || step.volume < 0 || step.volume > 100) {
          throw problem(422, 'El volumen debe estar entre 0 y 100 en el paso ' + position + '.');
        }
        return { type: 'volume', volume: step.volume };
      case 'wait':
        if (!Number.isInteger(step.seconds) || step.seconds < 1 || step.seconds > SCHEDULE_LIMITS.waitStepSeconds) {
          throw problem(422, 'La espera debe ser de 1 a 120 segundos en el paso ' + position + '.');
        }
        waitSeconds += step.seconds;
        return { type: 'wait', seconds: step.seconds };
      case 'remote_keys': {
        if (!Array.isArray(step.buttons) || !step.buttons.length || step.buttons.length > SCHEDULE_LIMITS.buttonRows) {
          throw problem(422, 'Agrega entre 1 y ' + SCHEDULE_LIMITS.buttonRows + ' botones en el paso ' + position + '.');
        }
        if (!Number.isInteger(step.intervalMs) || step.intervalMs < SCHEDULE_LIMITS.intervalMin ||
            step.intervalMs > SCHEDULE_LIMITS.intervalMax) {
          throw problem(422, 'La pausa entre pulsaciones debe ser de ' + SCHEDULE_LIMITS.intervalMin +
            ' a ' + SCHEDULE_LIMITS.intervalMax + ' ms en el paso ' + position + '.');
        }
        const buttons = step.buttons.map((button, index) => {
          const label = 'botón ' + (index + 1) + ' del paso ' + position;
          if (!allowedButtons.has(button?.key)) throw problem(422, 'Elige el ' + label + '.');
          if (!Number.isInteger(button.times) || button.times < 1 || button.times > SCHEDULE_LIMITS.repeats) {
            throw problem(422, 'Elige de 1 a ' + SCHEDULE_LIMITS.repeats + ' pulsaciones para el ' + label + '.');
          }
          totalPresses += button.times;
          return { key: button.key, times: button.times };
        });
        return { type: 'remote_keys', intervalMs: step.intervalMs, buttons };
      }
      default:
        throw problem(422, 'Elige una acción en el paso ' + position + '.');
    }
  });
  if (waitSeconds > SCHEDULE_LIMITS.waitTotalSeconds) throw problem(422, 'Las esperas de una programación pueden sumar hasta 5 minutos.');
  if (totalPresses > SCHEDULE_LIMITS.presses) {
    throw problem(422, 'Puedes programar hasta ' + SCHEDULE_LIMITS.presses + ' pulsaciones en total.');
  }
  return {
    name, time, repeat, days: repeat === 'weekly' ? days.sort() : [], date: repeat === 'once' ? date : null, steps,
    shortcut: input.shortcut === true, captureOnError: input.captureOnError === true
  };
}

function createScheduler({ file, timeZone, apps, activeDevice, canRun, prepare, perform,
  captureFailure, expireCapture, now = Date.now }) {
  const clock = createClock(timeZone);
  let data = readJson(file, { schedules: [], history: [] });
  let running = null;
  let pendingResult = null;

  function commit(schedules = data.schedules, history = data.history) {
    const nextData = { schedules, history: history.slice(0, MAX_HISTORY) };
    writeJson(file, nextData);
    data = nextData;
    if (expireCapture) {
      for (const run of history.slice(MAX_HISTORY)) {
        if (run.captureMime) expireCapture(run);
      }
    }
  }

  if (data.history.some((run) => run.status === 'running')) {
    commit(data.schedules, data.history.map((run) => run.status === 'running'
      ? { ...run, status: 'interrupted', endedAt: now(), error: 'El servidor se reinició durante la ejecución.' }
      : run));
  }

  function update(schedule) {
    const found = data.schedules.some((item) => item.id === schedule.id);
    commit(found
      ? data.schedules.map((item) => item.id === schedule.id ? schedule : item)
      : [...data.schedules, schedule]);
    return schedule;
  }

  function get(id, revision) {
    const schedule = data.schedules.find((item) => item.id === id);
    if (!schedule) throw problem(404, 'Esta programación ya no existe.');
    if (running?.scheduleId === id) throw problem(409, 'Espera a que termine la programación.');
    if (revision !== undefined && revision !== schedule.revision) {
      throw problem(409, 'Esta programación cambió. Vuelve a abrirla para editar la versión actual.');
    }
    return schedule;
  }

  function getNext(schedule) {
    const stamp = clock.next(schedule, now());
    if (stamp === null) throw problem(422, 'Elige una fecha y hora futuras.');
    return stamp;
  }

  function save(input, id) {
    const previous = id ? get(id, input.revision) : null;
    const validated = validateSchedule(input, apps);
    const group = input.routineApp ?? previous?.routineApp;
    const icon = input.routineIcon ?? previous?.routineIcon;
    if (group !== undefined) {
      if (typeof group !== 'string' || group !== 'general' && !Object.hasOwn(apps, group) && group !== previous?.routineApp) {
        throw problem(422, 'Elige una aplicación disponible.');
      }
      validated.routineApp = group;
    }
    if (icon !== undefined) {
      if (!['play', 'pause', 'previous', 'next', 'rewind', 'forward', 'stop', 'repeat', 'mute', 'home',
        'back', 'search', 'captions', 'like', 'skip', 'profile', 'music', 'power', 'volume'].includes(icon)) {
        throw problem(422, 'Elige un icono disponible.');
      }
      validated.routineIcon = icon;
    }
    const device = activeDevice();
    if (Object.hasOwn(input, 'expectedDeviceId') && input.expectedDeviceId !== (device?.id ?? null)) {
      throw problem(409, 'El televisor cambió. Revisa a qué TV quieres asignar la programación.');
    }
    const linked = previous?.deviceId === device?.id;
    const timed = validated.repeat !== 'manual';
    const enabled = Boolean(timed && device && (linked && previous?.repeat !== 'manual' ? previous?.enabled ?? true : true));
    const sameSlot = previous?.repeat === 'once' && validated.repeat === 'once' &&
      previous.date === validated.date && previous.time === validated.time;
    const completedAt = sameSlot ? previous.completedAt : null;
    const schedule = {
      ...validated, id: previous?.id || randomUUID(), deviceId: device?.id || null,
      enabled, completedAt, nextRunAt: null, revision: (previous?.revision ?? 0) + 1
    };
    if (enabled && !completedAt) schedule.nextRunAt = getNext(schedule);
    if (!enabled && !completedAt && schedule.repeat === 'once' && !sameSlot) getNext(schedule);
    if (completedAt) schedule.enabled = false;
    return update(schedule);
  }

  function setEnabled(id, enabled, revision) {
    const schedule = get(id, revision);
    if (typeof enabled !== 'boolean') throw problem(422, 'Elige activar o pausar la programación.');
    if (enabled && schedule.repeat === 'manual') throw problem(422, 'Elige una frecuencia y una hora para activar la programación.');
    if (enabled && (!schedule.deviceId || schedule.deviceId !== activeDevice()?.id)) {
      throw problem(409, 'Abre la programación y guárdala con el televisor vinculado.');
    }
    return update({
      ...schedule, enabled, nextRunAt: enabled ? getNext(schedule) : null, revision: schedule.revision + 1
    });
  }

  function remove(id, revision) {
    get(id, revision);
    commit(data.schedules.filter((item) => item.id !== id));
  }

  function flushResult() {
    if (!pendingResult) return;
    commit(data.schedules, data.history.map((run) => run.id === pendingResult.id ? pendingResult : run));
    pendingResult = null;
    running = null;
  }

  async function execute(schedule, run) {
    let outcome = 'done';
    let error = '';
    let failedStep = null;
    let captureMime;
    let startedSteps = false;
    try {
      const steps = prepare ? await prepare(schedule.steps) : schedule.steps;
      for (const step of steps) {
        startedSteps = true;
        await perform(step, schedule.deviceId);
        run.completedSteps++;
      }
    } catch (failure) {
      outcome = 'failed';
      error = failure.message || 'El televisor no completó el paso.';
      failedStep = failure.failedStep || run.completedSteps + 1;
      if (startedSteps && schedule.captureOnError && captureFailure) {
        try { captureMime = await captureFailure(run.id, schedule.deviceId); } catch {}
      }
    }
    pendingResult = { ...run, status: outcome, endedAt: now(), error, failedStep };
    if (captureMime) pendingResult.captureMime = captureMime;
    try { flushResult(); } catch (failure) { console.error('Control TV: no se pudo guardar el resultado.', failure.code); }
  }

  function start(schedule, trigger, stamp) {
    const auto = trigger === 'auto';
    const missed = auto && stamp - schedule.nextRunAt > GRACE;
    const run = {
      id: randomUUID(), scheduleId: schedule.id, name: schedule.name,
      trigger, dueAt: auto ? schedule.nextRunAt : stamp, startedAt: missed ? null : stamp,
      endedAt: missed ? stamp : null, status: missed ? 'missed' : 'running',
      completedSteps: 0, totalSteps: schedule.steps.length,
      error: missed ? 'La hora pasó mientras la programación no podía ejecutarse.' : ''
    };
    const following = auto ? clock.next(schedule, stamp) : schedule.nextRunAt;
    const schedules = auto ? data.schedules.map((item) => item.id === schedule.id
      ? { ...item, nextRunAt: following, enabled: following !== null, completedAt: following === null ? stamp : null }
      : item) : data.schedules;
    commit(schedules, [run, ...data.history]);
    if (!missed) {
      running = { ...run };
      void execute(schedule, running);
    }
    return run;
  }

  function runNow(id, trigger = 'manual') {
    if (running || !canRun()) throw problem(409, 'Hay otra ejecución o vinculación en curso. Intenta de nuevo en un momento.');
    const schedule = get(id);
    if (!schedule.deviceId || schedule.deviceId !== activeDevice()?.id) {
      throw problem(409, 'Abre la programación y guárdala con el televisor vinculado.');
    }
    if (trigger === 'shortcut' && !schedule.shortcut) throw problem(409, 'Este acceso directo ya no está en Control.');
    return start(schedule, trigger, now());
  }

  function previewDraft({ steps, expectedDeviceId }) {
    if (!expectedDeviceId || activeDevice()?.id !== expectedDeviceId) throw problem(409, 'Selecciona el televisor de la grabación.');
    if (running || !canRun()) throw problem(409, 'Hay otra ejecución o vinculación en curso.');
    const draft = validateSchedule({ name: 'Prueba de grabación', repeat: 'manual', steps }, apps);
    return start({ ...draft, id: null, deviceId: expectedDeviceId }, 'preview', now());
  }

  function tick() {
    flushResult();
    if (running || !canRun()) return;
    const stamp = now();
    const deviceId = activeDevice()?.id;
    const due = data.schedules.filter((item) => item.enabled && item.deviceId === deviceId &&
      item.nextRunAt !== null && item.nextRunAt <= stamp).sort((a, b) => a.nextRunAt - b.nextRunAt);
    if (due.length) start(due[0], 'auto', stamp);
  }

  function snapshot() {
    const stamp = now();
    return {
      timeZone, localNow: clock.wallTime(stamp), running,
      schedules: data.schedules, history: data.history
    };
  }

  return { snapshot, save, setEnabled, remove, runNow, previewDraft, tick, busy: () => Boolean(running) };
}

module.exports = { createClock, validateSchedule, createScheduler, REMOTE_BUTTONS, SCHEDULE_LIMITS, MEDIA_ACTIONS };
