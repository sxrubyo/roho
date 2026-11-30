'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { frameAt } = require('./tv_capture');
const { problem } = require('./product_store');

function iconResource(candidate, device) {
  if (typeof candidate !== 'string' || !candidate || candidate.length > 4096) return '';
  try {
    const origin = (device.port === 3000 ? 'http' : 'https') + '://' + device.ip + ':' + device.port;
    const url = new URL(candidate, origin);
    if (url.hostname === device.ip && ['http:', 'https:'].includes(url.protocol) &&
        ['3000', '3001'].includes(url.port) && !url.username && !url.password &&
        url.pathname.startsWith('/resources/')) return url.href;
  } catch {}
  return '';
}

function mimeOf(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
}

function createIconCache(directory) {
  const pending = new Map();
  return async function getIcon(device, app) {
    const key = createHash('sha256').update(device.id + '\n' + app.id).digest('hex');
    const file = path.join(directory, key);
    if (pending.has(key)) return pending.get(key);
    const loading = (async () => {
      try {
        const bytes = await fs.readFile(file);
        const mime = mimeOf(bytes);
        if (mime) return { bytes, mime };
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      const url = iconResource(app.icon, device);
      if (!url) throw problem(404, 'El TV no ha enviado el icono de esta aplicación.');
      const bytes = await frameAt(new URL(url), false, 1024 * 1024);
      const mime = mimeOf(bytes);
      if (!mime) throw problem(404, 'El TV no ha enviado una imagen de icono compatible.');
      await fs.mkdir(directory, { recursive: true });
      const tmp = file + '.' + randomUUID() + '.tmp';
      try {
        await fs.writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 });
        await fs.rename(tmp, file);
      } finally { await fs.rm(tmp, { force: true }); }
      return { bytes, mime };
    })().finally(() => pending.delete(key));
    pending.set(key, loading);
    return loading;
  };
}

module.exports = { createIconCache, iconResource };
