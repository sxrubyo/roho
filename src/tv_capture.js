'use strict';

const http = require('node:http');
const https = require('node:https');
const { problem } = require('./product_store');

const MAX_BYTES = 8 * 1024 * 1024;
const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const httpAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 3,
  maxFreeSockets: 2
});

const httpsAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 3,
  maxFreeSockets: 2,
  maxCachedSessions: 16,
  rejectUnauthorized: false
});

function frameAt(url, timeoutMs = 9000) {
  return new Promise((resolve, reject) => {
    const isHttps = url.protocol === 'https:';
    const protocol = isHttps ? https : http;
    const agent = isHttps ? httpsAgent : httpAgent;
    const request = protocol.get(url, {
      agent,
      signal: AbortSignal.timeout(timeoutMs),
      rejectUnauthorized: false,
      headers: {
        Accept: 'image/jpeg, image/png',
        Connection: 'keep-alive'
      }
    }, (response) => {
      response.socket?.setNoDelay?.(true);
      if (response.statusCode !== 200 || Number(response.headers['content-length']) > MAX_BYTES) {
        response.destroy();
        reject(problem(503, 'El TV no entregó una captura que se pueda descargar.'));
        return;
      }
      const chunks = [];
      let total = 0;
      response.on('data', (chunk) => {
        total += chunk.length;
        if (total > MAX_BYTES) {
          reject(problem(503, 'La imagen supera el tamaño permitido.'));
          response.destroy();
        } else {
          chunks.push(chunk);
        }
      });
      response.on('end', () => resolve(chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total)));
      response.on('error', reject);
    });
    request.on('socket', (sock) => sock.setNoDelay?.(true));
    request.on('error', reject);
  });
}

let jpgParamSupported = true;

async function requestOneShot(client, fast) {
  if (fast && jpgParamSupported) {
    try {
      return await client.request('ssap://tv/executeOneShot', { format: 'JPG' });
    } catch (error) {
      if (/invalid|param|schema|support/i.test(error.message || '')) {
        jpgParamSupported = false;
      } else {
        throw error;
      }
    }
  }
  return client.request('ssap://tv/executeOneShot', null);
}

async function captureTv(client, host, options = {}) {
  const fast = Boolean(options.fast);
  let reply;
  try {
    reply = await requestOneShot(client, fast);
  } catch (error) {
    if (/denied|permission|unauthor|forbidden|\b40[13]\b/i.test(error.message)) {
      throw problem(403, 'El TV no permite capturar la pantalla con la vinculación actual.');
    }
    if (/no such|not found|unsupported|\b404\b/i.test(error.message)) {
      throw problem(409, 'Este TV no ofrece captura de pantalla por la red.');
    }
    throw problem(503, 'El televisor no respondió a la captura. Intenta de nuevo.');
  }

  const shotSeq = typeof options.onShot === 'function' ? options.onShot() : 0;

  let url;
  if (typeof reply?.imageUri === 'string' && reply.imageUri.length <= 2048) {
    try { url = new URL(reply.imageUri); } catch {}
  }
  if (!url || url.hostname !== host || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw problem(503, 'El TV no devolvió una dirección válida para la imagen.');
  }
  const image = await frameAt(url, fast ? 4500 : 9000).catch((error) => {
    throw error.statusCode ? error : problem(503, 'Se perdió la conexión al descargar la imagen del TV.');
  });
  if (image.length > 32 && image[0] === 255 && image[1] === 216 && image.at(-2) === 255 && image.at(-1) === 217) {
    return { image, mime: 'image/jpeg', seq: shotSeq };
  }
  if (image.length > 32 && image.subarray(0, 8).equals(PNG_HEADER) &&
      image.toString('ascii', 12, 16) === 'IHDR' && image.toString('ascii', image.length - 8, image.length - 4) === 'IEND') {
    return { image, mime: 'image/png', seq: shotSeq };
  }
  throw problem(503, 'El televisor devolvió una imagen ilegible.');
}

module.exports = { captureTv };
