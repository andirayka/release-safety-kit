// The server over real HTTP, with a throwaway key pair and a two-file fake export.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { createUpdateServer } from '../server/app.ts';
import { parseStringDict, parseStringList } from '../server/protocol.ts';
import { request } from '../scripts/simulate.ts';

const tmp = mkdtempSync(join(tmpdir(), 'rsk-test-'));
const exportDir = join(tmp, 'export');
mkdirSync(exportDir);
writeFileSync(join(exportDir, 'bundle.hbc'), 'javascript');
writeFileSync(join(exportDir, 'icon'), 'png bytes');
writeFileSync(join(exportDir, 'metadata.json'), JSON.stringify({
  fileMetadata: { android: { bundle: 'bundle.hbc', assets: [{ path: 'icon', ext: 'png' }] } },
}));

const keys = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const options = { dataDir: join(tmp, 'data'), privateKey: keys.privateKey };
const app = createUpdateServer(options);
await new Promise<void>((done) => app.server.listen(0, '127.0.0.1', done));
const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
after(() => {
  app.server.close();
  rmSync(tmp, { recursive: true, force: true });
});

const headers = {
  'expo-platform': 'android', 'expo-runtime-version': '1', 'eas-client-id': 'sim-signature',
  'expo-expect-signature': 'sig, keyid="main", alg="rsa-v1_5-sha256"',
};
const release = app.publish({ dir: exportDir, label: 'one' });

test('parses the structured headers expo-updates sends', () => {
  assert.deepEqual(parseStringList('"a-1", "b-2"'), ['a-1', 'b-2']);
  assert.deepEqual(parseStringDict('healthy-update="x", unhealthy-reason="said \\"no\\""'), {
    'healthy-update': 'x', 'unhealthy-reason': 'said "no"',
  });
  assert.deepEqual(parseStringList(undefined), []);
});

test('a manifest is multipart, signed, and its asset hashes match what is served', async () => {
  const response = await fetch(`${url}/api/manifest`, { headers });
  assert.equal(response.headers.get('expo-protocol-version'), '1');
  const [head, rest] = (await response.text()).split('\r\n\r\n');
  const json = rest.split('\r\n--')[0];
  const signature = head.match(/expo-signature: sig="([^"]+)", keyid="main"/)![1];
  assert.ok(verify('RSA-SHA256', Buffer.from(json), keys.publicKey, Buffer.from(signature, 'base64')));

  const manifest = JSON.parse(json);
  assert.equal(manifest.id, release.id);
  for (const file of [manifest.launchAsset, ...manifest.assets]) {
    const bytes = Buffer.from(await (await fetch(file.url)).arrayBuffer());
    assert.equal(createHash('sha256').update(bytes).digest('base64url'), file.hash);
  }
});

test('expo-updates\' failed-update header and the app\'s extra params are both reports', async () => {
  await request(url, 'sim-crashed');
  await request(url, 'sim-crashed', { failedIds: [release.id] });
  await request(url, 'sim-fine');
  await request(url, 'sim-fine', { extra: { 'healthy-update': release.id } });
  const { stats } = app.summary().releases[0];
  assert.deepEqual([stats.failed, stats.healthy], [1, 1]);
});

test('a rollback copy is marked as one, so the app does not put it on trial', async () => {
  // A fresh release: "one" has a failure from the test above, so it is no longer "last good".
  const proven = app.publish({ dir: exportDir, label: 'proven' });
  await request(url, 'sim-proof');
  await request(url, 'sim-proof', { extra: { 'healthy-update': proven.id } });
  const next = app.publish({ dir: exportDir, label: 'two' });
  const ask = async (extra: string) => {
    const response = await fetch(`${url}/api/manifest`, {
      headers: { ...headers, 'eas-client-id': 'sim-back', 'expo-extra-params': extra },
    });
    return JSON.parse((await response.text()).split('\r\n\r\n')[1].split('\r\n--')[0]);
  };
  assert.deepEqual((await ask('')).extra, {});
  const copy = await ask(`unhealthy-update="${next.id}", unhealthy-reason="test"`);
  assert.notEqual(copy.id, proven.id);
  assert.deepEqual(copy.extra, { rollback: true });
});

test('another runtime version gets "no update"', async () => {
  assert.deepEqual(await request(url, 'sim-runtime', { runtimeVersion: '2' }), { directive: 'noUpdateAvailable' });
});

test('releases and reports survive a restart', () => {
  assert.deepEqual(createUpdateServer(options).summary(), app.summary());
});

test('a request without an install id is rejected, and test hooks are off by default', async () => {
  assert.equal((await fetch(`${url}/api/manifest`, { headers: { 'expo-platform': 'android' } })).status, 400);
  assert.equal((await fetch(`${url}/_test/faults`, { method: 'POST', body: '{}' })).status, 404);
});
