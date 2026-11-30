'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const tls = require('node:tls');
const { once } = require('node:events');
const { X509Certificate } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { certificate, frameReader, pinDigest, pairAndroid, AndroidClient, pairingType, remoteType } = require('../src/android_tv');

test('Android framing handles fragmented varints, large payloads and combined messages', () => {
  const link = 'https://www.youtube.com/watch?v=' + 'x'.repeat(300);
  const received = [];
  const read = frameReader(remoteType, message => received.push(message));
  const first = Buffer.from(remoteType.encodeDelimited({ remoteAppLinkLaunchRequest: { appLink: link } }).finish());
  const second = Buffer.from(remoteType.encodeDelimited({ remotePingRequest: { val1: 19 } }).finish());
  read(first.subarray(0, 1));
  read(first.subarray(1, 20));
  assert.equal(received.length, 0);
  read(Buffer.concat([first.subarray(20), second]));
  assert.equal(received[0].remoteAppLinkLaunchRequest.appLink, link);
  assert.equal(received[1].remotePingRequest.val1, 19);
  assert.throws(() => read(Buffer.from([0x80, 0x80, 0x80, 0x80])), /Invalid frame/);
  assert.throws(() => frameReader(remoteType, () => {})(Buffer.from([0xff, 0xff, 0x7f])), /too large/);
});

test('Android pairing authenticates PIN; remote reconnect does not switch on the TV', { timeout: 10000 }, async t => {
  const credentials = certificate();
  const peers = new Set();
  const commands = [];
  let expectedSecret, client;
  const listen = async (port, handler) => {
    const server = tls.createServer({ ...credentials, requestCert: true, rejectUnauthorized: false }, socket => {
      peers.add(socket); socket.on('close', () => peers.delete(socket)); handler(socket);
    });
    t.after(() => { for (const socket of peers) socket.destroy(); server.close(); });
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
  };
  let pin;
  await listen(6467, socket => {
    const send = data => socket.write(pairingType.encodeDelimited({ protocolVersion: 2, status: 200, ...data }).finish());
    socket.on('data', frameReader(pairingType, message => {
      if (message.pairingRequest) send({ pairingRequestAck: { serverName: 'Fixture TV' } });
      if (message.pairingOption) send({ pairingOption: { preferredRole: 2 } });
      if (message.pairingConfiguration) {
        expectedSecret = pinDigest(socket.getPeerCertificate().raw, credentials.cert, '001234');
        pin = expectedSecret.subarray(0, 1).toString('hex') + '1234';
        send({ pairingConfigurationAck: {} });
      }
      if (message.pairingSecret) {
        assert.deepEqual(Buffer.from(message.pairingSecret.secret), expectedSecret);
        send({ pairingSecretAck: {} });
      }
    }));
  });
  let ready;
  const codeReady = new Promise(resolve => { ready = resolve; });
  const pairing = pairAndroid('127.0.0.1', new AbortController().signal, ready);
  await codeReady;
  assert.throws(() => pairing.sendCode('123'), /seis/);
  const wrong = ((parseInt(pin.slice(0, 2), 16) + 1) % 256).toString(16).padStart(2, '0') + pin.slice(2);
  assert.throws(() => pairing.sendCode(wrong), /no coincide/);
  pairing.sendCode(pin);
  const registration = await pairing.promise;
  assert.equal(registration.fingerprint, new X509Certificate(credentials.cert).fingerprint256);
  const controller = new AbortController();
  const cancelled = pairAndroid('127.0.0.1', controller.signal, () => controller.abort());
  await assert.rejects(cancelled.promise, /cancelada/);
  await listen(6466, socket => {
    const send = data => socket.write(remoteType.encodeDelimited(data).finish());
    send({ remoteConfigure: { code1: 623 } });
    socket.on('data', frameReader(remoteType, message => {
      if (message.remoteConfigure) {
        assert.equal(message.remoteConfigure.code1, 615);
        send({ remoteSetActive: { active: 615 } });
        send({ remoteStart: { started: false } });
        send({ remoteSetVolumeLevel: { volumeLevel: 4, volumeMax: 20, volumeMuted: false } });
        send({ remoteImeKeyInject: { appInfo: { appPackage: 'com.google.android.youtube.tv', counter: 7 }, textFieldStatus: { counterField: 11 } } });
        send({ remoteImeBatchEdit: { imeCounter: 1, fieldCounter: 2 } });
      }
      if (message.remoteKeyInject || message.remoteAppLinkLaunchRequest || message.remoteImeBatchEdit) commands.push(message);
    }));
  });
  client = new AndroidClient({ ip: '127.0.0.1', ...registration });
  t.after(() => client.disconnect());
  await once(client, 'power');
  assert.equal(client.power, 'standby');
  await delay(30);
  assert.equal(client.volume, 20);
  assert.deepEqual(commands, []);
  assert.equal(client.keyboardFocus, true);
  assert.equal(client.imeCounter, 7);
  assert.equal(client.fieldCounter, 11);
  client.key('UP');
  await client.request('ssap://com.webos.service.tvpower/power/turnOnScreen');
  await client.request('ssap://system.launcher/launch', { id: 'com.google.android.youtube.tv', contentId: 'v=abcdefghijk' });
  await delay(30);
  assert.deepEqual(commands.filter(item => item.remoteKeyInject).map(item => [item.remoteKeyInject.keyCode, item.remoteKeyInject.direction]), [[19, 3], [224, 3]]);
  assert.equal(commands.at(-1).remoteAppLinkLaunchRequest.appLink, 'https://www.youtube.com/watch?v=abcdefghijk');
  await client.request('ssap://com.webos.service.ime/insertText', { text: 'Hola' });
  await delay(30);
  assert.equal(commands.at(-1).remoteImeBatchEdit.imeCounter, 7);
  assert.equal(commands.at(-1).remoteImeBatchEdit.fieldCounter, 11);
  assert.equal(commands.at(-1).remoteImeBatchEdit.editInfo[0].textFieldStatus.value, 'Hola');
  await assert.rejects(client.request('ssap://audio/setVolume', { volume: 50 }), /no ofrece/);
  await client.disconnect();
  const untrusted = new AndroidClient({ ip: '127.0.0.1', ...registration, fingerprint: 'different' });
  t.after(() => untrusted.disconnect());
  const [error] = await once(untrusted, 'error');
  assert.match(error.message, /identidad/);
  assert.equal(untrusted.connected, false);
});
