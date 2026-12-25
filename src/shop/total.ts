import { FAULT } from '../demo/faults.ts';

export type Line = { name: string; cents: number; qty: number };

export const SAMPLE_CART: Line[] = [
  { name: 'Coffee beans 1 kg', cents: 1850, qty: 1 },
  { name: 'Paper filters', cents: 325, qty: 2 },
];

export function total(lines: Line[]): number {
  // Demo fault: what a renamed field looks like at runtime. No crash, just a wrong number.
  if (FAULT === 'bad-total') return Number.NaN;
  return lines.reduce((sum, line) => sum + line.cents * line.qty, 0);
}
