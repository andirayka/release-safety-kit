// What "this update works" means. Checks must test the code that shipped, not the network:
// a phone in a tunnel must not roll back a good update.
import { SAMPLE_CART, total } from '../shop/total.ts';

export type Check = { name: string; run: () => boolean | Promise<boolean> };

export const CHECKS: Check[] = [{ name: 'cart total', run: () => total(SAMPLE_CART) === 2500 }];

/** Returns why the first failing check failed, or null when all pass. */
export async function runChecks(checks: Check[], timeoutMs: number): Promise<string | null> {
  for (const { name, run } of checks) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    try {
      const result = await Promise.race([Promise.resolve().then(run), timeout]);
      if (result === 'timeout') return `${name}: timed out`;
      if (!result) return `${name}: wrong result`;
    } catch {
      return `${name}: threw`;
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}
