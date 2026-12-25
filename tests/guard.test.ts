import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CHECKS, runChecks } from '../src/updates/health.ts';
import { begin, confirm, onTrial, plan, rollBack, type Extras, type Port } from '../src/updates/session.ts';

function fakePort(updateId: string | null, options: { newer?: boolean | 'offline' } = {}) {
  const extras: Extras = {};
  const calls: string[] = [];
  const port: Port = {
    updateId,
    getExtras: async () => ({ ...extras }),
    setExtra: async (key, value) => {
      extras[key] = value;
      calls.push(`set ${key}`);
    },
    fetchUpdate: async () => {
      calls.push('fetch');
      if (options.newer === 'offline') throw new Error('offline');
      return options.newer ?? false;
    },
    reload: async () => void calls.push('reload'),
  };
  return { port, extras, calls };
}

test('the bundle inside the APK is never on trial', async () => {
  const { port, calls } = fakePort(null);
  assert.deepEqual(await begin(port), { kind: 'run' });
  assert.deepEqual(calls, []);
});

test('only a newly published update is judged', () => {
  const running = { isEnabled: true, isEmbeddedLaunch: false, updateId: 'u1', manifest: { extra: {} } };
  assert.equal(onTrial(running), 'u1');
  // Found on the emulator: two quick restarts of a rollback copy locked the app.
  assert.equal(onTrial({ ...running, manifest: { extra: { rollback: true } } }), null);
  assert.equal(onTrial({ ...running, isEmbeddedLaunch: true }), null);
  assert.equal(onTrial({ ...running, isEnabled: false }), null);
});

test('two unconfirmed starts are allowed, the third rolls back', async () => {
  const { port } = fakePort('u1');
  assert.deepEqual(await begin(port), { kind: 'trial', attempt: 1 });
  assert.deepEqual(await begin(port), { kind: 'trial', attempt: 2 });
  assert.deepEqual(await begin(port), { kind: 'roll-back', reason: 'did not stay up, 2 starts' });
});

test('a confirmed update is not tried again, and a new one starts from zero', async () => {
  const { port, extras } = fakePort('u1');
  await begin(port);
  await confirm(port);
  assert.deepEqual(plan('u1', extras), { kind: 'run' });
  assert.deepEqual(plan('u2', extras), { kind: 'trial', attempt: 1 });
  assert.deepEqual(plan('u2', { trial: 'u1:2' }), { kind: 'trial', attempt: 1 });
});

test('a failed update stays failed', () => {
  assert.deepEqual(plan('u1', { 'unhealthy-update': 'u1', 'unhealthy-reason': 'cart total: threw' }), {
    kind: 'roll-back', reason: 'cart total: threw',
  });
});

test('rolling back stores the report, sends it, then reloads', async () => {
  const { port, calls } = fakePort('u1', { newer: true });
  assert.equal(await rollBack(port, 'why'), true);
  assert.deepEqual(calls, ['set unhealthy-reason', 'set unhealthy-update', 'fetch', 'reload']);
});

test('with nothing to go back to, it keeps the report and does not reload', async () => {
  for (const newer of [false, 'offline'] as const) {
    const { port, calls, extras } = fakePort('u1', { newer });
    assert.equal(await rollBack(port, 'why'), false);
    assert.equal(extras['unhealthy-update'], 'u1');
    assert.ok(!calls.includes('reload'));
  }
});

test('the shipped checks pass on this code', async () => {
  assert.equal(await runChecks(CHECKS, 1000), null);
});

test('a check can fail by result, by throwing, or by hanging', async () => {
  const check = (run: () => boolean | Promise<boolean>) => runChecks([{ name: 'c', run }], 20);
  assert.equal(await check(() => false), 'c: wrong result');
  assert.equal(await check(() => {
    throw new Error('boom');
  }), 'c: threw');
  assert.equal(await check(() => new Promise<boolean>(() => {})), 'c: timed out');
});
