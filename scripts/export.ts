// `npx expo export` with a release name and, for the demo, a deliberate fault.
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';

export type Fault = 'crash-at-launch' | 'bad-total' | 'dies-after-first-screen';

export function exportUpdate(release: string, fault: Fault | '' = '', outDir = `dist/${release}-${fault || 'good'}`) {
  rmSync(outDir, { recursive: true, force: true });
  execFileSync('npx', ['expo', 'export', '--platform', 'android', '--output-dir', outDir], {
    stdio: 'inherit',
    env: { ...process.env, CI: '1', EXPO_PUBLIC_RELEASE: release, EXPO_PUBLIC_FAULT: fault },
  });
  return outDir;
}
