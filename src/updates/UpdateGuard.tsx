import { useCallback, useEffect, useState, type ReactNode } from 'react';

import { CHECKS, runChecks } from './health.ts';
import { begin, confirm, PROBATION_MS, rollBack, sync, type Port } from './session.ts';

export type Health = 'not-needed' | 'checking' | 'passed';

type Phase =
  | { name: 'deciding' }
  | { name: 'running'; health: Health }
  | { name: 'rolling-back'; reason: string; stuck: boolean };

type Props = {
  port: Port;
  children: (health: Health) => ReactNode;
  fallback: (state: { reason: string; stuck: boolean; retry: () => void }) => ReactNode;
};

export function UpdateGuard({ port, children, fallback }: Props) {
  const [phase, setPhase] = useState<Phase>({ name: 'deciding' });

  const leave = useCallback(
    async (reason: string) => {
      setPhase({ name: 'rolling-back', reason, stuck: false });
      if (!(await rollBack(port, reason))) setPhase({ name: 'rolling-back', reason, stuck: true });
    },
    [port],
  );

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // If the stored state cannot be read, run the app without the guard.
    void begin(port).catch(() => ({ kind: 'run' }) as const).then((plan) => {
      if (plan.kind === 'roll-back') return leave(plan.reason);
      if (plan.kind === 'run') {
        setPhase({ name: 'running', health: 'not-needed' });
        return sync(port);
      }
      setPhase({ name: 'running', health: 'checking' });
      timer = setTimeout(async () => {
        const failure = await runChecks(CHECKS, 5000);
        if (failure) return leave(failure);
        setPhase({ name: 'running', health: 'passed' });
        await confirm(port);
      }, PROBATION_MS);
    });
    return () => clearTimeout(timer);
  }, [port, leave]);

  // Draw nothing until the decision is made. expo-updates counts a launch as successful when
  // the first native view appears, and stops rolling back crashes from then on. A spinner here
  // would do that.
  if (phase.name === 'deciding') return null;
  if (phase.name === 'running') return children(phase.health);
  return fallback({ reason: phase.reason, stuck: phase.stuck, retry: () => void leave(phase.reason) });
}
