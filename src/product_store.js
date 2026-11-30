'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function dataDirectory() {
  return process.env.REMOTE_DATA_DIR || (process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'ControlTV') : path.join(os.homedir(), '.control-tv'));
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', {
      encoding: 'utf8', flag: 'wx', mode: 0o600, flush: true
    });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function problem(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

module.exports = { readJson, writeJson, problem, dataDirectory };
