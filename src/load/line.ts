/**
 * The words of the load line (ui/load/LoadLine.tsx) from the register's parts: pure, so tests and pictures need no
 * page. A part shows once it took longer than a moment (no flicker for quick ones). Four looks, never alike:
 *
 *   loading     parts of the picture are not there yet: "Loading: map 62 of 140 MB, figures 12 of 20"
 *   fine        everything is there, only finer detail is coming (LODs, sharper textures): quiet
 *   incomplete  loaded, but something failed or is not on this PC: stays, with what and why
 *   done        "Everything loaded" for a moment, then gone
 */
import { int, num, t } from '../i18n';
import { formatBytes } from '../data/memory';
import type { LoadPart } from './register';

/** A part that ends sooner than this never shows. */
export const QUIET_MS = 500;
/** "Everything loaded" stays this long. */
export const DONE_MS = 2000;
/** Parts named in the one sentence; the rest are "+n more". */
export const IN_LINE = 3;

export type LineMode = 'hidden' | 'loading' | 'fine' | 'incomplete' | 'done';

export interface Line {
  mode: LineMode;
  text: string;
  /** The parts the list shows: those on their way (missing ones first, finer detail last), then the failed and missing ones. */
  items: LoadPart[];
  /** When the line next changes by itself (a part passing QUIET_MS, "Everything loaded" ending), ms from now; null for never. */
  nextMs: number | null;
}

export const kindWord = (p: LoadPart): string => (p.name ? t('load.named', { kind: t(`load.kind.${p.kind}`), name: p.name }) : t(`load.kind.${p.kind}`));

/** How far a part is, from what is known only: "12 of 20", "62 of 140 MB", "64 %", or what is done and "size not known yet". */
export function amount(p: LoadPart): string {
  const { done, total, unit } = p;
  if (done !== undefined && total !== undefined && total > 0) {
    if (unit === 'share') return t('load.amount.percent', { value: num(Math.min(100, (done / total) * 100), 0) });
    if (unit === 'bytes') return bytesOf(done, total);
    return t('load.amount.of', { done: int(done), total: int(total) });
  }
  if (done !== undefined && done > 0) return t('load.amount.noTotal', { done: unit === 'bytes' ? formatBytes(done) : int(done) });
  return t('load.amount.working');
}

/** "62 of 140 MB": both in the unit of the total, the unit said once. */
function bytesOf(done: number, total: number): string {
  const [step, key, digits] = total >= 1024 ** 3 ? [1024 ** 3, 'gb', 2] : total >= 1024 ** 2 ? [1024 ** 2, 'mb', 0] : total >= 1024 ? [1024, 'kb', 0] : [1, 'b', 0];
  return t(`data.memory.bytes.${key}`, { n: t('load.amount.of', { done: num(Math.min(done, total) / step, digits as number), total: num(total / step, digits as number) }) });
}

/** 0..1 for a bar, or null where no total is known. */
export const share = (p: LoadPart): number | null => (p.done !== undefined && p.total ? Math.max(0, Math.min(1, p.done / p.total)) : null);

export function partWords(p: LoadPart): string {
  if (p.state === 'working') return t('load.part.working', { kind: kindWord(p), amount: amount(p) });
  if (p.state === 'waiting') return t('load.part.waiting', { kind: kindWord(p), why: p.why ?? '' });
  if (p.state === 'failed') return t('load.part.failed', { kind: kindWord(p), why: p.why ?? '' });
  return p.why ?? t('load.part.missing', { kind: kindWord(p) });
}

const busy = (p: LoadPart) => p.state === 'working' || p.state === 'waiting';

function listed(parts: readonly LoadPart[], sep: string): string {
  const named = parts.slice(0, IN_LINE).map(partWords);
  if (parts.length > IN_LINE) named.push(t('load.line.more', { count: parts.length - IN_LINE }));
  return named.join(sep);
}

/**
 * The line now. `shownAt`: when the line last showed parts on their way (0 for never in this run), for "Everything
 * loaded" after them.
 */
export function lineOf(parts: readonly LoadPart[], now: number, shownAt: number): Line {
  const going = parts.filter(busy);
  const due = going.filter((p) => now - p.since >= QUIET_MS);
  const problems = parts.filter((p) => p.state === 'failed' || p.state === 'missing');
  const wake = going.filter((p) => now - p.since < QUIET_MS).map((p) => QUIET_MS - (now - p.since));
  const next = wake.length ? Math.max(16, Math.min(...wake)) : null;
  const coarse = due.filter((p) => !p.fine);
  const fine = due.filter((p) => p.fine);
  const items = [...coarse, ...fine, ...problems];
  if (coarse.length) return { mode: 'loading', text: t('load.line.loading', { list: listed(coarse, ', ') }), items, nextMs: next };
  if (problems.length) return { mode: 'incomplete', text: t('load.line.incomplete', { list: listed(problems, '; ') }), items, nextMs: next };
  if (fine.length) return { mode: 'fine', text: t('load.line.fine', { list: listed(fine, ', ') }), items, nextMs: next };
  if (shownAt > 0 && now - shownAt < DONE_MS) return { mode: 'done', text: t('load.line.done'), items: [], nextMs: Math.min(next ?? Infinity, DONE_MS - (now - shownAt)) };
  return { mode: 'hidden', text: '', items: [], nextMs: next };
}

/** The list's heading for a mode. */
export const listHead = (mode: LineMode): string => (mode === 'loading' ? t('load.list.missing') : mode === 'fine' ? t('load.list.fine') : mode === 'incomplete' ? t('load.list.incomplete') : '');
