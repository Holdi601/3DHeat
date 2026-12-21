import { int, num } from '../../i18n';

/** A value written in full: whole numbers grouped, others to the digits that matter. */
export function valueText(v: number): string {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (Number.isInteger(v) || a >= 1000) return int(v);
  return num(v, a >= 100 ? 1 : a >= 1 ? 2 : 4);
}
