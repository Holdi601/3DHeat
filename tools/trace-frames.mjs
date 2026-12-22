/**
 * The page's long frames in a Chrome trace (devtools.timeline + the V8 sampling profiler): for every gap between two
 * animation frames longer than `over` ms, what the page's main thread did in it - the trace's own phases by self time
 * (script, GC, style, layout, paint, IPC tasks), the JS functions by self time and the JS call paths by total time -
 * and the same summed over all long frames. Used by `probe-user-way.mjs --seektrace=1`; on its own:
 *
 *   node tools/trace-frames.mjs <trace.json> [--over=50] [--map=<web/assets folder with the .map files>]
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Trace events of one recording, `traceEvents` or a bare list. */
const eventsOf = (json) => (Array.isArray(json) ? json : json.traceEvents ?? []);

/** The renderer's main thread: the thread named CrRendererMain with the most animation frames. */
function mainThread(ev) {
  const names = new Map();
  for (const e of ev) if (e.ph === 'M' && e.name === 'thread_name' && e.args?.name === 'CrRendererMain') names.set(`${e.pid}:${e.tid}`, 0);
  for (const e of ev) if (e.name === 'FireAnimationFrame' && names.has(`${e.pid}:${e.tid}`)) names.set(`${e.pid}:${e.tid}`, names.get(`${e.pid}:${e.tid}`) + 1);
  const best = [...names].sort((a, b) => b[1] - a[1])[0];
  if (!best) return null;
  const [pid, tid] = best[0].split(':').map(Number);
  return { pid, tid };
}

/** Complete spans [ts, end, name, args] of a thread (X events and B/E pairs), sorted by start, longest first on ties. */
function spans(ev, pid, tid) {
  const out = [];
  const open = [];
  for (const e of ev) {
    if (e.pid !== pid || e.tid !== tid) continue;
    if (e.ph === 'X' && e.dur !== undefined) out.push([e.ts, e.ts + e.dur, e.name, e.args]);
    else if (e.ph === 'B') open.push(e);
    else if (e.ph === 'E') {
      const b = open.pop();
      if (b) out.push([b.ts, e.ts, b.name, b.args]);
    }
  }
  return out.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
}

/** Self time (µs) by span name within [from, to]: each span's time less its children's. */
function selfTimes(sp, from, to) {
  const by = new Map();
  const stack = [];
  const clip = (a, b) => Math.max(0, Math.min(b, to) - Math.max(a, from));
  const add = (name, us) => us > 0 && by.set(name, (by.get(name) ?? 0) + us);
  // A span's children are those that start inside it; self = own clipped time less the children's clipped time.
  const pop = () => {
    const s = stack.pop();
    add(s.name, clip(s.a, s.b) - s.kids);
    if (stack.length) stack[stack.length - 1].kids += clip(s.a, s.b);
  };
  for (const [a, b, name] of sp) {
    if (b < from || a > to) continue;
    while (stack.length && stack[stack.length - 1].b <= a) pop();
    stack.push({ a, b: Math.min(b, stack.length ? stack[stack.length - 1].b : b), name, kids: 0 });
  }
  while (stack.length) pop();
  return by;
}

/** The sampled JS stacks of the main thread: [{ ts, node }], and the node table (id -> { frame, parent }). */
function samples(ev, pid, tid) {
  const nodes = new Map();
  const out = [];
  const starts = new Map();
  for (const e of ev) if (e.name === 'Profile' && e.pid === pid) starts.set(e.id, { t: e.args?.data?.startTime ?? e.ts, tid: e.tid });
  const clocks = new Map();
  for (const e of ev) {
    if (e.name !== 'ProfileChunk' || e.pid !== pid) continue;
    const st = starts.get(e.id);
    if (st && st.tid !== tid) continue;
    const d = e.args?.data ?? {};
    for (const n of d.cpuProfile?.nodes ?? []) nodes.set(`${e.id}:${n.id}`, { frame: n.callFrame, parent: n.parent === undefined ? null : `${e.id}:${n.parent}` });
    let t = clocks.get(e.id) ?? st?.t ?? e.ts;
    const s = d.cpuProfile?.samples ?? [];
    const dt = d.timeDeltas ?? [];
    for (let i = 0; i < s.length; i++) {
      t += dt[i] ?? 0;
      out.push({ ts: t, node: `${e.id}:${s[i]}` });
    }
    clocks.set(e.id, t);
  }
  out.sort((a, b) => a.ts - b.ts);
  return { nodes, samples: out };
}

/** `name file:line` of a call frame, the source file and line through the source maps when they are there. */
function namer(mapDir) {
  const maps = new Map();
  let Consumer = null;
  return async (f) => {
    if (!f) return '(root)';
    if (!f.url) return f.functionName || '(native)';
    const file = f.url.split('/').pop().split('?')[0];
    if (mapDir && !maps.has(file)) {
      const at = join(mapDir, `${file}.map`);
      Consumer ??= existsSync(at) ? (await import('source-map-js')).SourceMapConsumer : null;
      maps.set(file, existsSync(at) && Consumer ? new Consumer(JSON.parse(readFileSync(at, 'utf8'))) : null);
    }
    const o = maps.get(file)?.originalPositionFor({ line: f.lineNumber + 1, column: f.columnNumber });
    const at = o?.source ? `${o.source.replace(/^.*?src\//, '')}:${o.line}` : `${file}:${f.lineNumber + 1}`;
    return `${f.functionName || '(anon)'} ${at}`;
  };
}

const IDLE = new Set(['(idle)', '(program)', '(root)', '(garbage collector)']);

/**
 * The long frames of a trace and what filled them. `over`: a frame longer than this (ms) is long. Returns
 * { frames, p50, p99, max, long: [{ at, ms, phases, self, paths, gc }], phases, self, paths } (ms; top entries).
 */
export async function longFrames(json, { over = 50, mapDir = null, top = 12 } = {}) {
  const ev = eventsOf(json);
  const main = mainThread(ev);
  if (!main) return { error: 'no renderer main thread with animation frames in the trace' };
  const sp = spans(ev, main.pid, main.tid);
  // A frame's animation callbacks each have their FireAnimationFrame, all in the frame's one task: a frame starts
  // with the first of them in a top-level span.
  const raf = [];
  let topEnd = -Infinity;
  let topHas = false;
  for (const [a, b, n] of sp) {
    if (a >= topEnd) (topEnd = b), (topHas = false);
    if (n === 'FireAnimationFrame' && !topHas) (raf.push(a), (topHas = true));
  }
  const gaps = [];
  for (let i = 1; i < raf.length; i++) gaps.push([raf[i - 1], raf[i]]);
  const ms = gaps.map(([a, b]) => (b - a) / 1000).sort((a, b) => a - b);
  const q = (p) => Math.round((ms[Math.min(ms.length - 1, Math.floor(ms.length * p))] ?? 0) * 10) / 10;
  const { nodes, samples: smp } = samples(ev, main.pid, main.tid);
  const name = namer(mapDir);
  const names = new Map();
  const nodeName = async (id) => {
    if (!names.has(id)) names.set(id, await name(nodes.get(id)?.frame));
    return names.get(id);
  };
  const sumPhases = new Map();
  const sumSelf = new Map();
  const sumPaths = new Map();
  const long = [];
  const t0 = raf[0] ?? 0;
  let si = 0;
  for (const [a, b] of gaps) {
    if ((b - a) / 1000 <= over) continue;
    const phases = selfTimes(sp, a, b);
    const self = new Map();
    const paths = new Map();
    while (si < smp.length && smp[si].ts < a) si++;
    let prev = a;
    for (let k = si; k < smp.length && smp[k].ts <= b; k++) {
      const s = smp[k];
      const w = (s.ts - prev) / 1000;
      prev = s.ts;
      const leaf = await nodeName(s.node);
      self.set(leaf, (self.get(leaf) ?? 0) + w);
      if (IDLE.has(leaf)) continue;
      // The call path below the event loop: the outermost four named JS frames, joined.
      const chain = [];
      for (let id = s.node; id; id = nodes.get(id)?.parent) chain.push(await nodeName(id));
      const js = chain.reverse().filter((n) => !IDLE.has(n) && n !== '(anon)');
      // The outermost two, then the innermost three of the page's own (a library's frames, React's, left out).
      const own = js.slice(2).filter((n) => !/node_modules/.test(n)).slice(-3);
      const key = [...js.slice(0, 2), ...(own.length ? ['…', ...own] : [])].join(' > ').replace(/\S*node_modules\/([^/]+)\/\S*/g, '$1');
      paths.set(key, (paths.get(key) ?? 0) + w);
    }
    for (const [k, v] of phases) sumPhases.set(k, (sumPhases.get(k) ?? 0) + v / 1000);
    for (const [k, v] of self) sumSelf.set(k, (sumSelf.get(k) ?? 0) + v);
    for (const [k, v] of paths) sumPaths.set(k, (sumPaths.get(k) ?? 0) + v);
    const gc = [...phases].filter(([k]) => /GC|Scavenge|MarkCompact|Mark|Sweep/i.test(k)).reduce((n, [, v]) => n + v / 1000, 0);
    const topOf = (m, div = 1) => [...m].sort((x, y) => y[1] - x[1]).slice(0, top).map(([k, v]) => [k, Math.round((v / div) * 10) / 10]);
    long.push({ at: Math.round((a - t0) / 1000), ms: Math.round((b - a) / 100) / 10, gc: Math.round(gc * 10) / 10, phases: topOf(phases, 1000), self: topOf(self), paths: topOf(paths) });
  }
  const topOf = (m) => [...m].sort((x, y) => y[1] - x[1]).slice(0, top * 2).map(([k, v]) => [k, Math.round(v)]);
  return { frames: ms.length, p50: q(0.5), p99: q(0.99), max: q(1), over, long, phases: topOf(sumPhases), self: topOf(sumSelf), paths: topOf(sumPaths) };
}

/** A short text of `longFrames`' answer. */
export function describe(r, each = 6) {
  if (r.error) return r.error;
  const lines = [`frames ${r.frames} p50 ${r.p50} p99 ${r.p99} max ${r.max} ms; ${r.long.length} over ${r.over} ms`];
  for (const f of r.long.slice().sort((a, b) => b.ms - a.ms).slice(0, each)) {
    lines.push(`  at +${f.at} ms: ${f.ms} ms (GC ${f.gc})`);
    lines.push(`    phases ${f.phases.slice(0, 6).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    lines.push(`    self   ${f.self.slice(0, 6).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    for (const [k, v] of f.paths.slice(0, 5)) lines.push(`    path ${v} ms ${k}`);
  }
  lines.push(`all long frames, phases: ${r.phases.slice(0, 12).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  lines.push(`all long frames, self: ${r.self.slice(0, 16).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  for (const [k, v] of r.paths.slice(0, 16)) lines.push(`  path ${v} ms ${k}`);
  return lines.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const opt = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
  const r = await longFrames(JSON.parse(readFileSync(process.argv[2], 'utf8')), { over: Number(opt('over', '50')), mapDir: opt('map', null) });
  console.log(describe(r, Number(opt('each', '8'))));
}
