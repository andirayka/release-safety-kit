// The rollout rules, with no I/O: who is offered which update, and when a rollout stops.
import { createHash } from 'node:crypto';

export type Release = {
  id: string;
  label: string;
  runtimeVersion: string;
  createdAt: string;
  percent: number;
  halted?: { at: string; failed: number; reported: number };
};

export type Outcome = { result: 'healthy' | 'failed'; reason?: string };

export type Install = {
  /** Releases this install has been offered. */
  served: string[];
  reports: Record<string, Outcome>;
};

export type State = { releases: Release[]; installs: Record<string, Install> };

export type Policy = {
  /** Halt when failed / reported is strictly above this. */
  maxFailureRate: number;
  /** Do not judge a release on fewer reports than this. */
  minReports: number;
};

export const DEFAULT_POLICY: Policy = { maxFailureRate: 0.2, minReports: 10 };

export type Client = { installId: string; runtimeVersion: string; currentId?: string };

export type Offer =
  | { type: 'release'; release: Release }
  /** The content of `good` under a new id, dated just after `bad`, so the phone prefers it. */
  | { type: 'copy'; id: string; createdAt: string; bad: Release; good: Release }
  | { type: 'embedded'; commitTime: string; bad: Release }
  | { type: 'none' };

/** A number in [0, 100) that never changes for one install and one release. */
export function bucket(installId: string, releaseId: string): number {
  // The release id is part of the hash so the same phones are not first in line every time.
  const hash = createHash('sha256').update(`${releaseId}:${installId}`).digest();
  return (hash.readUInt32BE(0) % 10_000) / 100;
}

/**
 * One rollout at a time: the newest release. Everyone else gets the last good one, which is
 * a release that reached 100%, was reported healthy at least once and stayed under the
 * failure limit. "Published earlier" alone does not make a release good.
 */
export function offer(state: State, policy: Policy, client: Client): Offer {
  const install = state.installs[client.installId];
  const releases = state.releases.filter((r) => r.runtimeVersion === client.runtimeVersion);
  const failed = (r: Release) => install?.reports[r.id]?.result === 'failed';
  const has = (r: Release) => install?.served.includes(r.id) || client.currentId === r.id;
  const good = (r: Release) => {
    const s = stats(state, r.id);
    return !r.halted && !failed(r) && r.percent === 100 && s.healthy > 0
      && s.failed / (s.healthy + s.failed) <= policy.maxFailureRate;
  };

  const newest = releases.at(-1);
  const inRollout =
    newest && !newest.halted && !failed(newest) && bucket(client.installId, newest.id) < newest.percent;
  const target = inRollout ? newest : releases.slice(0, -1).findLast(good);
  // A release this phone may already hold and must get away from.
  const bad = releases.findLast((r) => failed(r) || (r.halted && has(r)));

  if (bad && (!target || target.createdAt <= bad.createdAt)) {
    // The phone only moves to something newer than what it has, so serving the old release
    // again would do nothing.
    const createdAt = new Date(Date.parse(bad.createdAt) + 1).toISOString();
    const back = releases.slice(0, releases.indexOf(bad)).findLast(good);
    return back
      ? { type: 'copy', id: uuidFrom(`${bad.id}:${back.id}`), createdAt, bad, good: back }
      : { type: 'embedded', commitTime: createdAt, bad };
  }
  return target ? { type: 'release', release: target } : { type: 'none' };
}

export function markServed(state: State, installId: string, releaseId: string): void {
  const install = (state.installs[installId] ??= { served: [], reports: {} });
  if (!install.served.includes(releaseId)) install.served.push(releaseId);
}

export function stats(state: State, releaseId: string) {
  let failed = 0;
  let healthy = 0;
  let served = 0;
  for (const install of Object.values(state.installs)) {
    if (install.served.includes(releaseId)) served++;
    const result = install.reports[releaseId]?.result;
    if (result === 'failed') failed++;
    if (result === 'healthy') healthy++;
  }
  return { served, healthy, failed };
}

/**
 * Stores one outcome per install and release, then applies the halt rule.
 * Returns true only when something changed.
 */
export function report(
  state: State,
  policy: Policy,
  installId: string,
  releaseId: string,
  outcome: Outcome,
  now: string,
): boolean {
  const release = state.releases.find((r) => r.id === releaseId);
  const install = state.installs[installId];
  // Only an install that was offered a release can speak about it.
  if (!release || !install?.served.includes(releaseId)) return false;
  const before = install.reports[releaseId]?.result;
  // Failure is final. The phone repeats its report on every request.
  if (before === 'failed' || before === outcome.result) return false;
  install.reports[releaseId] = outcome;

  const { healthy, failed } = stats(state, releaseId);
  const reported = healthy + failed;
  if (!release.halted && reported >= policy.minReports && failed / reported > policy.maxFailureRate) {
    release.halted = { at: now, failed, reported };
  }
  return true;
}

export function setPercent(state: State, releaseId: string, percent: number): Release {
  const release = state.releases.find((r) => r.id === releaseId);
  if (!release) throw new Error(`No release ${releaseId}`);
  if (release.halted) throw new Error('A halted release cannot be rolled out again');
  if (!(percent >= 0 && percent <= 100)) throw new Error('percent must be from 0 to 100');
  release.percent = percent;
  return release;
}

function uuidFrom(text: string): string {
  const h = createHash('sha256').update(text).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
