'use strict';

const { readJson, writeJson, problem } = require('./product_store');

function createAppLibrary(file, builtins) {
  let records = readJson(file, {});
  const byId = new Map();
  for (const [key, app] of Object.entries(builtins)) {
    for (const id of [app.id, app.fallback].filter(Boolean)) {
      if (!byId.has(id)) byId.set(id, key);
    }
  }
  const defaults = new Set(['youtube', 'netflix', 'spotify', 'disney', 'max', 'prime']);
  const fixed = new Set([...defaults, 'livetv', 'hdmi1', 'hdmi2']);
  const record = id => records[id] || { apps: [], pinned: [], updated: false };
  const inFlight = new WeakMap();

  function save(id, entry) {
    const next = { ...records, [id]: entry };
    writeJson(file, next);
    records = next;
  }

  async function readApps(client) {
    for (const [method, field] of [['listLaunchPoints', 'launchPoints'], ['listApps', 'apps']]) {
      const response = await client.request('ssap://com.webos.applicationManager/' + method).catch(() => null);
      if (!Array.isArray(response?.[field])) continue;
      const apps = new Map();
      for (const item of response[field]) {
        if (!item || item.visible === false || item.launchable === false || !/^[\w.-]{1,100}$/.test(item.id || '')) continue;
        const key = byId.get(item.id) || 'installed:' + item.id;
        const label = String(item.title || item.appDescription || item.id).trim();
        const icon = item.icon || item.mediumLargeIcon || item.largeIcon;
        if (!apps.has(key)) apps.set(key, { key, id: item.id, label, fixed: fixed.has(key), icon });
      }
      return [...apps.values()].sort((a, b) => a.label.localeCompare(b.label, 'es'));
    }
    throw problem(503, 'El TV no respondió con su lista de aplicaciones. Vuelve a intentar.');
  }

  function refresh(id, client, stillCurrent) {
    if (inFlight.has(client)) return inFlight.get(client);
    const pending = readApps(client).then(apps => {
      if (!stillCurrent()) throw problem(409, 'Cambió el televisor. Abre de nuevo sus aplicaciones.');
      const old = record(id);
      const pinned = old.pinned.map(previous => apps.find(app => app.key === previous.key) || previous);
      if (!old.updated || JSON.stringify(apps) !== JSON.stringify(old.apps)) save(id, { ...old, apps, pinned, updated: true });
      return record(id);
    }).finally(() => inFlight.delete(client));
    inFlight.set(client, pending);
    return pending;
  }

  function setPinned(id, key, selected) {
    const old = record(id);
    if (defaults.has(key) && typeof selected === 'boolean') {
      const hidden = new Set(old.hiddenApps || []);
      if (selected) hidden.delete(key);
      else hidden.add(key);
      save(id, { ...old, hiddenApps: [...hidden] });
      return record(id);
    }
    const app = old.apps.find(item => item.key === key);
    if ((selected && !app) || app?.fixed || typeof selected !== 'boolean') {
      throw problem(422, 'Elige una aplicación disponible en este televisor.');
    }
    if (old.pinned.some(item => item.key === key) !== selected) {
      const pinned = selected ? [...old.pinned, app] : old.pinned.filter(item => item.key !== key);
      save(id, { ...old, pinned });
    }
    return record(id);
  }

  return { record, refresh, setPinned };
}

module.exports = { createAppLibrary };
