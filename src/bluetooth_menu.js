'use strict';
const { execFile } = require('node:child_process');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

function readRows(image) {
  return new Promise((resolve, reject) => {
    const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', path.join(__dirname, '../scripts/read_tv_menu.ps1')],
      { windowsHide: true, timeout: 8000 }, (error, stdout) => {
        if (error) return reject(new Error('Roho no pudo leer el menú del LG.'));
        try { resolve(JSON.parse(stdout)); } catch { reject(new Error('No se pudo reconocer el texto del TV.')); }
      });
    child.stdin.on('error', () => {});
    child.stdin.end(image.toString('base64'));
  });
}
const fold = text => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
const deviceText = text => fold(text).replace(/[oi|l]/g, c => c === 'o' ? '0' : '1').replace(/\s+/g, '');
function navigation(rows, name) {
  rows = rows.map(row => ({ ...row, text: fold(row.text) }));
  const panel = rows.filter(r => r.x >= .085 && r.x < .38 && r.y > .17 && r.y < .94);
  const header = rows.filter(r => r.x >= .09 && r.x < .38 && r.y > .065 && r.y < .15);
  const targetName = deviceText(name);
  if (rows.some(r => r.text.includes('no puede conectarse') || r.text.includes('no se pudo conectar'))) return 'UNAVAILABLE';
  function select(items, target, enter = 'ENTER') {
    if (!target) return null;
    if (target.lit) return enter;
    const current = items.find(r => r.lit);
    if (!current || Math.abs(current.y - target.y) < .02) return null;
    return current.y > target.y ? 'UP' : 'DOWN';
  }
  if (header.some(r => deviceText(r.text) === targetName)) {
    if (!panel.some(r => r.text === 'eliminar dispositivo')) return null;
    if (panel.some(r => r.text === 'desconectar')) return 'DONE';
    const options = panel.filter(r => ['conectar', 'eliminar dispositivo', 'volumen de la bocina bluetooth'].includes(r.text));
    return select(options, options.find(r => r.text === 'conectar'), 'CONNECT');
  }
  if (panel.some(r => r.text.includes('dispositivos registrados'))) {
    const devices = panel.filter(r => deviceText(r.text) === targetName);
    if (devices.length !== 1) return null;
    return select(panel.filter(r => r.y >= .2), devices[0]);
  }
  const bluetooth = panel.find(r => r.text.endsWith('dispositivo bluetooth'));
  if (bluetooth && panel.some(r => r.text.includes('dispositivo movil'))) return select(panel, bluetooth);
  const wireless = panel.find(r => r.text.includes('bocina inalambrica'));
  if (wireless && panel.some(r => r.text.includes('bocina con cable'))) return select(panel, wireless);
  const sidebar = rows.filter(r => r.x < .15 && r.y > .07 && r.y < .45);
  const audio = sidebar.find(r => /\baudio$/.test(r.text));
  if (!audio || !sidebar.some(r => r.text.endsWith('general'))) return null;
  if (sidebar.some(r => r.lit)) return select(sidebar, audio, 'RIGHT');
  const settings = rows.filter(r => r.x >= .2 && r.x < .48 && r.y > .18 && r.y < .75);
  const output = settings.find(r => r.text === 'salida de audio');
  if (output) return select(settings, output);
  if (settings.some(r => r.lit)) return 'LEFT';
  return null;
}

async function connectHeadphones(name, { capture, press, open }) {
  // Reset a nested settings panel before navigating from the main settings menu.
  await open();
  let idle = 0;
  let requested = false;
  let captureMisses = 0;
  const deadline = Date.now() + 100000;
  while (Date.now() < deadline) {
    await sleep(550);
    let image;
    try {
      image = await capture();
      captureMisses = 0;
    } catch (error) {
      if (error.statusCode === 409 || ++captureMisses > 2) throw error;
      continue;
    }
    const action = navigation(await readRows(image), name);
    if (action === 'DONE') return;
    if (action === 'UNAVAILABLE') throw new Error('El LG no pudo conectar con ' + name + '. Comprueba que los audífonos estén encendidos y disponibles.');
    if (!action || requested) {
      if (++idle >= (requested ? 12 : 6)) break;
      continue;
    }
    idle = 0;
    requested = action === 'CONNECT';
    await press(requested ? 'ENTER' : action);
    if (action === 'ENTER') await sleep(800);
  }
  throw new Error('No se confirmó la conexión con ' + name + '. Revisa el menú Bluetooth y que los audífonos estén disponibles.');
}
module.exports = { connectHeadphones, navigation };
