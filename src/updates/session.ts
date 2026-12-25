// The one thing expo-updates does not do: notice an update that starts but is broken.
// No React or native imports here, so the rules run in Node tests.

export type Extras = Record<string, string>;

/**
 * The id to judge, or null. The bundle inside the APK and a rollback copy are already proven.
 * Judging a rollback copy could lock the app: there is nothing newer to go back to.
 */
export function onTrial(running: {
  isEnabled: boolean;
  isEmbeddedLaunch: boolean;
  updateId: string | null;
  manifest: object;
}): string | null {
  const { extra } = running.manifest as { extra?: { rollback?: boolean } };
  return running.isEnabled && !running.isEmbeddedLaunch && !extra?.rollback ? running.updateId : null;
}

/** The part of expo-updates this needs. */
export type Port = {
  /** From `onTrial`. */
  updateId: string | null;
  getExtras(): Promise<Extras>;
  /** Stored natively and sent to the server with every later update request. */
  setExtra(key: string, value: string): Promise<void>;
  /** Sends the request (and so the reports). True when something newer is now on disk. */
  fetchUpdate(): Promise<boolean>;
  reload(): Promise<void>;
};

export type Plan =
  | { kind: 'run' }
  | { kind: 'trial'; attempt: number }
  | { kind: 'roll-back'; reason: string };

/** Unconfirmed starts allowed. One can be the user swiping the app away. */
export const MAX_ATTEMPTS = 2;
/** An update must stay up this long, then pass its checks. */
export const PROBATION_MS = 3000;

export function plan(updateId: string | null, extras: Extras): Plan {
  if (!updateId || extras['healthy-update'] === updateId) return { kind: 'run' };
  if (extras['unhealthy-update'] === updateId) {
    return { kind: 'roll-back', reason: extras['unhealthy-reason'] ?? 'failed before' };
  }
  const [trialId, count] = (extras.trial ?? '').split(':');
  const attempts = trialId === updateId ? Number(count) || 0 : 0;
  if (attempts >= MAX_ATTEMPTS) {
    return { kind: 'roll-back', reason: `did not stay up, ${attempts} starts` };
  }
  return { kind: 'trial', attempt: attempts + 1 };
}

/** Decides before the app mounts, and records a trial start so that dying leaves a trace. */
export async function begin(port: Port): Promise<Plan> {
  if (!port.updateId) return { kind: 'run' };
  const next = plan(port.updateId, await port.getExtras());
  if (next.kind === 'trial') await port.setExtra('trial', `${port.updateId}:${next.attempt}`);
  return next;
}

export async function confirm(port: Port): Promise<void> {
  await port.setExtra('healthy-update', port.updateId!);
  await sync(port);
}

/** Delivers reports and downloads anything newer. It applies on the next cold start. */
export async function sync(port: Port): Promise<void> {
  // Offline is normal. The reports are stored and go out with a later request.
  await port.fetchUpdate().catch(() => false);
}

/** Returns false when there is nothing to go back to yet, for example with no network. */
export async function rollBack(port: Port, reason: string): Promise<boolean> {
  await port.setExtra('unhealthy-reason', reason);
  await port.setExtra('unhealthy-update', port.updateId!);
  if (!(await port.fetchUpdate().catch(() => false))) return false;
  // Reloading in place is only used here, to reach a bundle the server knows as good.
  await port.reload();
  return true;
}
