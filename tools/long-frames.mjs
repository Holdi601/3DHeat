/** What held a page in its long frames, read out of a CPU profile: for the probes of a level's arrival. */
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { originalPositionFor, TraceMap } from '@jridgewell/trace-mapping';

/** A built page's functions by the place in the source they start at, from the maps beside its scripts in `folder`. */
export function readableNames(folder) {
  const maps = new Map();
  const named = new Map();
  return (at) => {
    const file = basename(at.url || '');
    if (!file) return null;
    if (!maps.has(file)) {
      const f = join(folder, `${file}.map`);
      maps.set(file, existsSync(f) ? new TraceMap(readFileSync(f, 'utf8')) : null);
    }
    const map = maps.get(file);
    if (!map) return null;
    const key = `${file}:${at.lineNumber}:${at.columnNumber}`;
    if (!named.has(key)) {
      const o = originalPositionFor(map, { line: at.lineNumber + 1, column: Math.max(0, at.columnNumber) });
      named.set(key, o.source ? `${o.name ?? at.functionName ?? ''} ${basename(o.source)}:${o.line}` : null);
    }
    return named.get(key);
  };
}

/**
 * What the page's main thread did in each long frame: `frames` are [start, end] in the page's performance.now(),
 * `mark` the page time at which it ran `__heat3dProbeMark` (a 3 ms busy loop whose samples tie the profile's clock to
 * the page's). Per frame the functions it spent its time in, self and with their callers. `where` (`readableNames`)
 * names the functions of a built page as its source does.
 */
export function longFrames(profile, frames, mark, where = null) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const label = (n) => (where && where(n.callFrame)) ?? `${n.callFrame.functionName || '(anon)'} ${basename(n.callFrame.url || '')}:${n.callFrame.lineNumber + 1}`;
  const times = [];
  let t = profile.startTime;
  for (let i = 0; i < profile.samples.length; i++) times.push((t += profile.timeDeltas[i]));
  const isMark = (id) => {
    for (let n = id; n !== undefined; n = parent.get(n)) if (byId.get(n).callFrame.functionName === '__heat3dProbeMark') return true;
    return false;
  };
  const m = profile.samples.findIndex(isMark);
  if (m < 0) return [];
  const toProfile = (now) => times[m] + (now - mark) * 1000;
  return frames.map(([from, to]) => {
    const self = new Map();
    const total = new Map();
    const a = toProfile(from);
    const b = toProfile(to);
    for (let i = 0; i < times.length; i++) {
      if (times[i] < a || times[i] > b) continue;
      const id = profile.samples[i];
      const dt = (times[i + 1] ?? times[i]) - times[i];
      const s = label(byId.get(id));
      self.set(s, (self.get(s) ?? 0) + dt);
      const seen = new Set();
      for (let n = id; n !== undefined; n = parent.get(n)) {
        const l = label(byId.get(n));
        if (seen.has(l)) continue;
        seen.add(l);
        total.set(l, (total.get(l) ?? 0) + dt);
      }
    }
    const top = (map, k) => [...map].sort((x, y) => y[1] - x[1]).slice(0, k).map(([l, us]) => `${Math.round(us / 1000)} ${l}`);
    return { atMs: Math.round(from - mark), ms: Math.round(to - from), self: top(self, 6), total: top(total, 16) };
  });
}
