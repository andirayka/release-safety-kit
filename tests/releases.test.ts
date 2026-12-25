import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  bucket, DEFAULT_POLICY as policy, markServed, offer, report, setPercent,
  type Release, type State,
} from '../server/releases.ts';

const release = (id: string, minute: number, percent = 100, runtimeVersion = '1'): Release => ({
  id, label: id, percent, runtimeVersion, createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(),
});
const world = (...releases: Release[]): State => ({ releases, installs: {} });
const phone = (installId: string, currentId?: string) => ({ installId, currentId, runtimeVersion: '1' });
const ids = (n: number) => Array.from({ length: n }, (_, i) => `install-${i}`);
const say = (state: State, installId: string, releaseId: string, result: 'healthy' | 'failed') => {
  markServed(state, installId, releaseId);
  return report(state, policy, installId, releaseId, { result }, 'now');
};
const offeredId = (state: State, installId: string, currentId?: string) => {
  const o = offer(state, policy, phone(installId, currentId));
  return o.type === 'release' ? o.release.id : o.type;
};

test('a bucket is stable and inside [0, 100)', () => {
  for (const id of ids(1000)) {
    const b = bucket(id, 'r1');
    assert.ok(b >= 0 && b < 100);
    assert.equal(b, bucket(id, 'r1'));
  }
});

test('10% reaches about 10%, and raising to 50% keeps every one of them', () => {
  const state = world(release('r1', 1, 10));
  const reached = () => ids(10_000).filter((id) => offeredId(state, id) === 'r1');
  const at10 = reached();
  setPercent(state, 'r1', 50);
  const at50 = new Set(reached());
  assert.ok(at10.length > 900 && at10.length < 1100, `${at10.length}`);
  assert.ok(at50.size > 4850 && at50.size < 5150, `${at50.size}`);
  assert.ok(at10.every((id) => at50.has(id)));
});

test('0% reaches nobody and 100% reaches everybody', () => {
  assert.ok(ids(500).every((id) => offeredId(world(release('r', 1, 0)), id) === 'none'));
  assert.ok(ids(500).every((id) => offeredId(world(release('r', 1, 100)), id) === 'r'));
});

const run = (healthy: number, failed: number) => {
  const state = world(release('r1', 1));
  ids(healthy + failed).forEach((id, i) => say(state, id, 'r1', i < healthy ? 'healthy' : 'failed'));
  return state.releases[0].halted;
};

test('no verdict below the minimum sample, even at 100% failures', () => {
  assert.equal(run(0, 9), undefined);
  assert.deepEqual(run(0, 10), { at: 'now', failed: 10, reported: 10 });
});

test('a failure rate of exactly the limit does not halt, one more does', () => {
  assert.equal(run(8, 2), undefined);
  assert.ok(run(8, 3));
});

test('reports count once per install, failure is final, and only served installs count', () => {
  const state = world(release('r1', 1));
  assert.equal(report(state, policy, 'stranger', 'r1', { result: 'failed' }, 'now'), false);
  assert.equal(say(state, 'a', 'r1', 'healthy'), true);
  assert.equal(say(state, 'a', 'r1', 'failed'), true);
  assert.equal(say(state, 'a', 'r1', 'failed'), false);
  assert.equal(say(state, 'a', 'r1', 'healthy'), false);
  assert.equal(state.installs.a.reports.r1.result, 'failed');
});

/** `good` was proven by one phone; `bad` is then halted. */
function halted() {
  const state = world(release('good', 1), release('bad', 2));
  say(state, 'proof', 'good', 'healthy');
  ids(10).forEach((id) => say(state, id, 'bad', 'failed'));
  assert.ok(state.releases[1].halted);
  return state;
}

test('after a halt, a phone that never had the bad release is offered the last good one', () => {
  assert.equal(offeredId(halted(), 'new-phone'), 'good');
});

test('after a halt, a phone that was offered the bad release gets a newer copy of the good one', () => {
  const state = halted();
  markServed(state, 'downloaded-not-started', 'bad');
  // It still reports the old release as current, but the bad bundle is on its disk.
  for (const currentId of ['good', 'bad']) {
    const o = offer(state, policy, phone('downloaded-not-started', currentId));
    assert.equal(o.type, 'copy');
    assert.ok(o.type === 'copy' && o.good.id === 'good' && o.createdAt > state.releases[1].createdAt);
  }
});

test('one failed phone leaves the release alone for everyone else', () => {
  const state = world(release('good', 1), release('bad', 2));
  say(state, 'proof', 'good', 'healthy');
  say(state, 'unlucky', 'bad', 'failed');
  assert.equal(offeredId(state, 'unlucky', 'bad'), 'copy');
  assert.equal(offeredId(state, 'other'), 'bad');
});

test('a later fix wins over the rollback copy', () => {
  const state = halted();
  markServed(state, 'p', 'bad');
  state.releases.push(release('fix', 3));
  assert.equal(offeredId(state, 'p', 'bad'), 'fix');
});

test('with nothing proven to return to, the phone is sent back to the APK bundle', () => {
  const state = world(release('never-reported', 1), release('bad', 2));
  say(state, 'p', 'bad', 'failed');
  const o = offer(state, policy, phone('p', 'bad'));
  assert.ok(o.type === 'embedded' && o.commitTime > state.releases[1].createdAt);
});

test('a release that only ever failed is not "last good" for anyone', () => {
  const state = halted();
  state.releases.splice(1, 0, release('flaky', 1));
  say(state, 'one-phone', 'flaky', 'failed');
  assert.equal(offeredId(state, 'new-phone'), 'good');
});

test('another runtime version is never offered', () => {
  const state = world(release('native-change', 1, 100, '2'));
  assert.equal(offeredId(state, 'p'), 'none');
});

test('a halted release cannot be raised again, and percent is bounded', () => {
  assert.throws(() => setPercent(halted(), 'bad', 100), /halted/);
  assert.throws(() => setPercent(world(release('r', 1)), 'r', 101), /0 to 100/);
  assert.throws(() => setPercent(world(release('r', 1)), 'r', Number.NaN), /0 to 100/);
});
