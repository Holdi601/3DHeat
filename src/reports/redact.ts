/**
 * Taking the names of the loaded data out of long texts: a log of megabytes against up to 40,000 names. `scrub`
 * (`crash/report.ts`) looks for each name on its own, which is right for a short report and far too slow here; this
 * goes through the text once and looks up what begins at each place.
 */

import { redactable, scrubRules } from '../crash/report';

const MOST = 40_000;

/** Lower case with every place kept: a letter whose lower case is longer stays. */
function low(text: string): string {
  const l = text.toLowerCase();
  if (l.length === text.length) return l;
  return text.replace(/[^\x00-\x7f]|[A-Z]/gu, (c) => (c.toLowerCase().length === c.length ? c.toLowerCase() : c));
}

const start = (s: string, i: number) => ((s.charCodeAt(i) * 31 + s.charCodeAt(i + 1)) * 31 + s.charCodeAt(i + 2)) | 0;

/** A function that replaces each of `names` (whatever its case, the longest first) by `<name>`. */
export function redactor(names: readonly string[]): (text: string) => string {
  // By their first three letters, then by length: thousands of names may begin alike ("player-1"...).
  const by = new Map<number, Map<number, Set<string>>>();
  for (const n of redactable(names, MOST)) {
    const l = low(n);
    const k = start(l, 0);
    const at = by.get(k) ?? new Map<number, Set<string>>();
    by.set(k, at.set(l.length, (at.get(l.length) ?? new Set()).add(l)));
  }
  if (!by.size) return (text) => text;
  return (text) => {
    const l = low(text);
    let out = '';
    let from = 0;
    for (let i = 0; i + 2 < l.length; ) {
      let hit = 0;
      // Longest first: `redactable` sorts them so.
      for (const [n, set] of by.get(start(l, i)) ?? []) {
        if (set.has(l.slice(i, i + n))) {
          hit = n;
          break;
        }
      }
      if (!hit) {
        i++;
        continue;
      }
      out += text.slice(from, i) + '<name>';
      i += hit;
      from = i;
    }
    return from ? out + text.slice(from) : text;
  };
}

const WORD = /^[a-z][A-Za-z0-9.-]{0,29}$/;
const KEY = /^[A-Za-z][\w:.-]{0,59}$/;
const SECRET = /token|secret|password|key$|url$|host$|address/i;

/** Words somebody typed or is called by, even when only one. */
const CALLED = /(names?|title|label|player|person|^who|^me)$/i;

/**
 * Settings and state as a report may show them: switches, numbers and short technical words. Free text (a note, a
 * name, a chat line) is only its length, a list its first entries, and a key that is no plain word is left out.
 */
export function plainState(v: unknown, clean: (text: string) => string, depth = 0): unknown {
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : String(v);
  if (typeof v === 'string') return v === '' || (WORD.test(v) && clean(v) === v && scrubRules(v) === v) ? v : `(text, ${v.length})`;
  if (typeof v !== 'object') return undefined;
  if (ArrayBuffer.isView(v)) return `(${v.constructor.name}, ${(v as Uint8Array).length})`;
  if (depth > 8) return '(more)';
  if (Array.isArray(v)) return v.length > 12 ? [...v.slice(0, 12).map((x) => plainState(x, clean, depth + 1)), `(${v.length} in all)`] : v.map((x) => plainState(x, clean, depth + 1));
  const out: Record<string, unknown> = {};
  let left = 0;
  for (const [k, x] of Object.entries(v)) {
    if (typeof x === 'function') continue;
    if (!KEY.test(k) || clean(k) !== k || Object.keys(out).length >= 200) left++;
    else out[k] = SECRET.test(k) && typeof x === 'string' ? (x ? '(set)' : '') : CALLED.test(k) && typeof x === 'string' && x ? `(text, ${x.length})` : plainState(x, clean, depth + 1);
  }
  if (left) out['(left out)'] = left;
  return out;
}
