#!/usr/bin/env node
'use strict';

const { spawn } = require('node:child_process');
const server = require('../src/remote_server');
server.once('listening', () => {
  const url = 'http://localhost:' + server.address().port;
  const command = { win32: 'explorer.exe', darwin: 'open', linux: 'xdg-open' }[process.platform];
  if (!command) return;
  const browser = spawn(command, [url], { detached: true, stdio: 'ignore', windowsHide: true });
  browser.on('error', () => console.log('Abre ' + url + ' en tu navegador.'));
  browser.unref();
});
server.once('error', error => {
  if (error.code !== 'EADDRINUSE') throw error;
  console.error('El puerto ya está en uso. Si Roho ya está abierto, entra a http://localhost:' + (process.env.REMOTE_PORT || 3210));
  process.exit(1);
});
