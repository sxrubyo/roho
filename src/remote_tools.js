'use strict';

const { randomUUID } = require('node:crypto');
const { readJson, writeJson, problem } = require('./product_store');

function keyboardCommand(input) {
  const base = 'ssap://com.webos.service.ime/';
  if (input.action === 'insert') {
    if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 500 || /[\x00-\x1f\x7f]/.test(input.text)) {
      throw problem(422, 'Escribe entre 1 y 500 caracteres, en una sola línea.');
    }
    return [base + 'insertText', { text: input.text, replace: 0 }];
  }
  if (input.action === 'delete') return [base + 'deleteCharacters', { count: 1 }];
  if (input.action === 'enter') return [base + 'sendEnterKey', {}];
  throw problem(422, 'Esta tecla no está disponible.');
}

function createSleepTimer({ file, activeDevice, turnOff, now = Date.now }) {
  let timer = readJson(file, null);
  let firing = false;
  function persist(next) {
    writeJson(file, next);
    timer = next;
    return snapshot();
  }
  function snapshot() {
    return timer?.deviceId === activeDevice()?.id ? structuredClone(timer) : null;
  }
  if (timer?.status === 'firing') persist({ ...timer, status: 'error', error: 'Roho se reinició durante el apagado. Comprueba el televisor.' });
  function check(input) {
    if (!activeDevice() || input.deviceId !== activeDevice().id) throw problem(409, 'Cambió el televisor. Abre de nuevo el temporizador.');
    if (firing) throw problem(409, 'El televisor ya se está apagando.');
    if (input.expectedId !== (snapshot()?.id || null)) throw problem(409, 'El temporizador cambió desde otro dispositivo. Revisa el tiempo actual.');
  }
  function start(input) {
    check(input);
    if (![15, 30, 60].includes(input.minutes)) throw problem(422, 'Elige 15, 30 o 60 minutos.');
    return persist({ id: randomUUID(), deviceId: input.deviceId, endsAt: now() + input.minutes * 60_000, status: 'active' });
  }
  function cancel(input) {
    check(input);
    return persist(null);
  }
  async function tick() {
    if (firing || timer?.status !== 'active') return;
    if (timer.deviceId !== activeDevice()?.id) {
      persist({ ...timer, status: 'cancelled' });
      return;
    }
    if (now() < timer.endsAt) return;
    if (now() - timer.endsAt > 60_000) {
      persist({ ...timer, status: 'error', error: 'El tiempo terminó mientras Roho estaba desconectado. Activa un nuevo temporizador.' });
      return;
    }
    const current = timer;
    persist({ ...current, status: 'firing' });
    firing = true;
    try {
      await turnOff(current.deviceId);
      persist({ ...current, status: 'done' });
    } catch (error) {
      persist({ ...current, status: 'error', error: error.statusCode ? error.message : 'No se pudo confirmar el apagado del TV. Comprueba su conexión.' });
    } finally { firing = false; }
  }
  return { snapshot, start, cancel, tick };
}

module.exports = { createSleepTimer, keyboardCommand };
