/**
 * The desktop app used as a person does with many matches: a folder added to the Library, all of it opened from there,
 * Load pressed, the Match tab, the round watched; pictures and the engine's numbers at several moments, then the
 * Heatmap tab's figures of all matches together (the overlay).
 *
 *   node tools/probe-user-way.mjs --exe=<3dheat-app.exe with a probe build of the page in web/> --folder=<matches>
 *     --out=DIR --name=NAME [--levels=<levels folder>] [--at=30,120,240,360] [--overlay=60,180] [--cam=<file of probe-effects>]
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { SourceMapConsumer } from 'source-map-js';
import { sleep, startApp } from './app-page.mjs';
import { describe, longFrames } from './trace-frames.mjs';
import { lateOf } from './capacity-limiter.mjs';

const opt = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const OUT = opt('out');
const NAME = opt('name', 'user');
const nums = (s) => (s ?? '').split(',').filter(Boolean).map(Number);
const cams = opt('cam') && existsSync(opt('cam')) ? JSON.parse(readFileSync(opt('cam'), 'utf8')) : {};
const errors = [];
const t0 = Date.now();
const say = (m) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(4)} s  ${m}`);
// `--browserargs=`: more of the web engine's arguments (a feature turned off, to compare).
const app = await startApp({ exe: resolve(opt('exe')), out: OUT, args: opt('browserargs', ''), env: opt('levels') ? { HEAT3D_LEVELS: resolve(opt('levels')) } : {}, onError: (m) => errors.push(m) });
const { page, cdp } = app;
// How many model workers (`heat3d.modelWorkers`): asked for before the load, so the first kinds go to that many.
if (opt('workers')) await page.evaluate((n) => localStorage.setItem('heat3d.modelWorkers', n), opt('workers'));
// The late models sent as whole stores again, as before 2026-12-22 (`heat3d.retable` off): the comparison.
if (opt('retable') === 'off') await page.evaluate(() => localStorage.setItem('heat3d.retable', 'off'));
page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning' || /3dheat native|overlay/i.test(m.text())) && !/404|Failed to load resource/.test(m.text()) && errors.push(`${((Date.now() - t0) / 1000).toFixed(0)} s ${m.type()}: ${m.text().slice(0, 300)}`));
const stop = setTimeout(() => (console.log('took too long, stopped'), [...new Set(errors)].slice(0, 25).forEach((m) => console.log(`  ${m}`)), app.close().then(() => process.exit(3))), Number(opt('limit', '400')) * 1000);

async function picture(name) {
  const url = await page.evaluate(async () => {
    const f = await globalThis.__3dheat_engine.captureFrame();
    const c = Object.assign(document.createElement('canvas'), { width: f.width, height: f.height });
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(f.rgba), f.width, f.height), 0, 0);
    return c.toDataURL('image/png');
  });
  writeFileSync(join(OUT, `${NAME}-${name}.png`), Buffer.from(url.split(',')[1], 'base64'));
}

/** What the engine draws the units and explosions from now, and what the page holds. */
const state = () =>
  page.evaluate(async () => {
    const h = globalThis.__3dheat;
    const e = globalThis.__3dheat_engine;
    const s = h.useStore.getState();
    const d = s.dataset;
    const p = e.gpuTracksParams;
    const g = p?.store;
    const mb = (n) => Math.round(n / 1e6);
    const kinds = (await h.modules['render/gpuTracks/store']?.())?.kindModelsState();
    const t = e.live.playhead ?? e.playhead;
    let live = 0;
    let bare = 0;
    let bursts = 0;
    if (g) {
      const f = new Float32Array(g.trackData.buffer, g.trackData.byteOffset, g.trackData.length);
      for (let i = 0; i < g.tracks; i++) {
        const o = i * 16;
        if (f[o + 12] > t || f[o + 12] + f[o + 13] * 65535 < t) continue;
        live++;
        if (!g.trackData[o + 3]) bare++;
      }
      const v = g.events;
      for (let i = 0; v && i < v.count; i++) {
        const o = i * 12;
        if (v.data[o + 8] >= 8.5 && v.data[o + 3] <= t && v.data[o + 3] + v.data[o + 7] >= t) bursts++;
      }
    }
    const shown = d.attrs.reduce((n, a) => n + (Object.getOwnPropertyDescriptor(a, 'data')?.get ? 0 : (a.data?.byteLength ?? 0)), 0);
    const nt = e.renderer?.tracks;
    // What the events column holds, by label (an overlay's page copy: are its explosions there?).
    const ev = d.attrs.find((a) => a.kind === 'category' && a.categories && /^events?$/i.test(a.name.trim()));
    let labels = null;
    if (ev && d.sessionId == null) {
      const n = new Uint32Array(ev.categories.length);
      for (let r = 0; r < d.count; r++) n[ev.data[r]]++;
      labels = Object.fromEntries([...n].map((k, i) => [ev.categories[i], k]).filter(([, k]) => k > 0).sort((x, y) => y[1] - x[1]).slice(0, 12));
    }
    const type = d.attrs.find((a) => a.kind === 'category' && /^(vehicle|unittype|unit type)$/i.test(a.name));
    const m = performance.memory;
    return {
      t: Math.round(t * 10) / 10,
      mode: s.mode,
      tab: (await h.modules['state/raceStore']()).useRaceStore.getState().tab,
      playing: s.timeline.playing,
      session: s.team.session,
      rows: d.count,
      overlay: d.sessionId == null,
      native: d.native ? { rows: d.native.rows, step: d.native.pageStep, columns: d.native.columns } : null,
      columnsMB: mb(shown),
      columns: d.attrs.length,
      gpu: g ? { tracks: g.tracks, live, bare, bursts, events: g.events?.count ?? null, scope: p.effectScope ?? null, visible: !!p.visible } : null,
      sent: nt ? { drawn: nt.drawn, same: nt.store === g, slices: nt.slices?.length, asking: nt.asking, posting: nt.posting, core: !!nt.core, held: !!nt.held, mb: mb(nt.bytes ?? 0), frames: nt.frames ?? null } : null,
      effects: e.effectsShown ?? null,
      core: globalThis.__heat3dOverlayCore ?? null,
      kinds,
      heapMB: m ? [mb(m.usedJSHeapSize), mb(m.totalJSHeapSize)] : null,
      frameMs: e.live.frameMs,
      labels,
      type: type ? { name: type.name, kinds: type.categories.length } : null,
      meshes: g ? { n: g.meshes.length, most: Math.max(0, ...g.meshTracks), kinds: g.kindMeshes?.size ?? null, none: g.kindMeshes ? [...g.kindMeshes].filter(([, v]) => !v).map(([k]) => k).slice(0, 12) : null, late: g.late ? [...g.late].slice(0, 12) : null } : null,
      note: document.querySelector('[data-testid=handover-note]')?.textContent ?? null,
      level: s.level ? { kind: s.level.kind, tex: s.level.showTexture ?? null, atlas: !!s.level.atlas, uvs: !!s.level.uvs, wire: s.level.groundWireOpacity ?? null, tris: s.level.triangles ?? null, bounds: s.level.bounds ? [s.level.bounds.minX, s.level.bounds.maxX, s.level.bounds.minZ, s.level.bounds.maxZ].map(Math.round) : null, look: (await h.modules['state/replayStore']?.())?.useReplayStore.getState().look?.on ?? null } : null,
      toast: [...document.querySelectorAll('[data-toast-tag=overlay-note], .toast')].map((x) => x.textContent).slice(0, 3),
    };
  });

/**
 * Where the units are at `t` (each round's own time; an overlay's rows are so already): how many are alive (a row
 * within a second), and the camera put `dist` metres off their middle, looking down at it. The figures drawn then
 * (`figureBatches`: the CPU's; the GPU store's live tracks in `state`) are said with it.
 */
async function aimNear(t, dist = 220) {
  return page.evaluate(([t, dist]) => {
    const e = globalThis.__3dheat_engine;
    const st = globalThis.__3dheat.useStore.getState();
    const d = st.dataset;
    const sess = d.sessionId;
    // The Match tab shows one round (`team.session`): its units only.
    const shown = sess && st.team?.session >= 0 ? st.team.session : -1;
    const start = new Float64Array(Math.max(1, d.sessionLabels?.length ?? 1)).fill(Infinity);
    if (sess) for (let r = 0; r < d.count; r++) if (d.time[r] < start[sess[r]]) start[sess[r]] = d.time[r];
    const xs = [];
    const zs = [];
    const ys = [];
    const who = new Set();
    for (let r = 0; r < d.count; r++) {
      const tt = sess ? d.time[r] - start[sess[r]] : d.time[r];
      if (shown >= 0 && sess[r] !== shown) continue;
      if (Math.abs(tt - t) > 1) continue;
      const p = (sess ? sess[r] * 65536 : 0) + (d.personId ? d.personId[r] : 0);
      if (who.has(p)) continue;
      who.add(p);
      xs.push(d.px[r]);
      ys.push(d.py[r]);
      zs.push(d.pz[r]);
    }
    const mid = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? 0;
    const c = { x: mid(xs), y: mid(ys), z: mid(zs) };
    let near = 0;
    for (let i = 0; i < xs.length; i++) if (Math.hypot(xs[i] - c.x, zs[i] - c.z) < dist * 1.5) near++;
    const cam = e.camera;
    cam.setOrientationDegrees(40, -30);
    const f = cam.forward(cam.position.clone());
    cam.position.set(c.x - f.x * dist, c.y - f.y * dist, c.z - f.z * dist);
    cam.moved = true;
    const b = e.figureBatches;
    return { shown, alive: who.size, near, centre: [c.x, c.y, c.z].map(Math.round), cpuFigures: b ? { batches: b.length, instances: b.reduce((n, x) => n + x.count, 0), meshes: new Set(b.map((x) => x.mesh)).size } : null };
  }, [t, dist]);
}

async function frames(seconds) {
  return page.evaluate(async (s) => {
    const gaps = [];
    const begin = performance.now();
    for (let last = begin, end = last + s * 1000; last < end; ) {
      const now = await new Promise((r) => requestAnimationFrame(() => r(performance.now())));
      gaps.push(now - last);
      last = now;
    }
    // The page's frames over 50 ms: when after the start (ms) and how long.
    const long = [];
    for (let i = 0, t = 0; i < gaps.length; t += gaps[i++]) if (gaps[i] > 50) long.push([Math.round(t), Math.round(gaps[i])]);
    gaps.sort((a, b) => a - b);
    const q = (p) => Math.round(gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * p))] * 10) / 10;
    return { frames: gaps.length, p50: q(0.5), p99: q(0.99), max: q(1), long: long.slice(0, 12), began: performance.timeOrigin + begin };
  }, seconds);
}

/**
 * The explosions at `t`, paused: the place where most are under way at once, seen from close by, and what that frame
 * draws of them by the shader's own rules (`gpuTracks/events.ts`: kind 7.5 on, age within its time, the match shown)
 * and in the view: how many, of which kind, their size.
 */
async function bursts(t) {
  await page.evaluate((t) => { const st = globalThis.__3dheat.useStore.getState(); st.patchTimeline({ playing: false }); st.seek(t); }, t);
  await sleep(1500);
  // As the person has it ('auto': every match's only up to three at once, else the followed unit's match), then every match's.
  const auto = await page.evaluate(() => ({ setting: globalThis.__3dheat.useStore.getState().team.effects, shown: globalThis.__3dheat_engine.effectsShown }));
  say(`bursts as set ${JSON.stringify(auto)}`);
  await page.evaluate(() => globalThis.__3dheat.useStore.getState().patchTeam({ effects: 'all' }));
  await sleep(1000);
  const live = () =>
    page.evaluate(() => {
      const e = globalThis.__3dheat_engine;
      const p = e.gpuTracksParams;
      const v = p?.store?.events;
      if (!v) return null;
      const t = e.live.playhead ?? e.playhead;
      const scope = p.effectScope ?? -1;
      const out = [];
      for (let i = 0; i < v.count; i++) {
        const o = i * 12;
        const age = t - v.data[o + 3];
        if (v.data[o + 8] < 7.5 || age < 0 || age > v.data[o + 7]) continue;
        // None drawn (-2, `match/together.ts` SCOPE_NONE: many matches at once, no unit followed), or another match's.
        if (scope === -2 || (scope > -0.5 && Math.abs(v.data[o + 10] - scope) > 0.5)) continue;
        out.push([v.data[o], v.data[o + 1], v.data[o + 2], v.data[o + 8], v.data[o + 9], age, v.data[o + 7]]);
      }
      const m = e.pickViewProj;
      const seen = out.filter(([x, y, z]) => {
        const w = m[3] * x + m[7] * y + m[11] * z + m[15];
        const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
        const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
        return w > 0 && Math.abs(cx) <= w && Math.abs(cy) <= w;
      });
      return { t: Math.round(t * 10) / 10, scope, live: out, seen: seen.length, cam: e.camera.position.toArray().map(Math.round) };
    });
  const a = await live();
  if (!a || !a.live.length) return say(`bursts at ${t} s: none under way`);
  // The densest place of the big ones (fireballs, smoke, water): the one with the most others within 120 m.
  const big = a.live.filter((x) => x[3] > 8.5 && x[3] < 11.5);
  const from = big.length ? big : a.live;
  let best = from[0];
  let most = -1;
  for (const b of from.slice(0, 3000)) {
    let n = 0;
    for (const c of from) if (Math.hypot(b[0] - c[0], b[2] - c[2]) < 120) n++;
    if (n > most) (most = n), (best = b);
  }
  const names = { 8: 'flash', 9: 'fireball', 10: 'water', 11: 'cloud', 12: 'pop' };
  for (const dist of [160, 50]) {
    await page.evaluate(([[x, y, z], dist]) => {
      const cam = globalThis.__3dheat_engine.camera;
      // From high above: a burst in a street is not behind the houses in front of it.
      cam.setOrientationDegrees(40, -65);
      const f = cam.forward(cam.position.clone());
      cam.position.set(x - f.x * dist, y - f.y * dist, z - f.z * dist);
      cam.moved = true;
    }, [best, dist]);
    await sleep(1500);
    await picture(`bursts-${t}s-${dist}m`);
    const b = await live();
    // By kind: how many under way, how many of them within 120 m, their radius (m) there.
    const by = {};
    for (const x of b.live) {
      const k = names[Math.round(x[3])] ?? String(x[3]);
      const e = (by[k] ??= { all: 0, near: 0, r: [] });
      e.all++;
      if (Math.hypot(x[0] - best[0], x[2] - best[2]) < 120) e.near++, e.r.push(x[4]);
    }
    for (const e of Object.values(by)) {
      const r = e.r.sort((x, y) => x - y);
      e.r = r.length ? [r[0], r[Math.floor(r.length / 2)], r[r.length - 1]].map((v) => Math.round(v * 10) / 10) : [];
    }
    say(`bursts (every match's) ${dist} m ${JSON.stringify({ t: b.t, scope: b.scope, underWay: b.live.length, inView: b.seen, byKind: by, at: best.slice(0, 3).map(Math.round), kind: names[Math.round(best[3])], radius: best[4], age: `${best[5].toFixed(1)}/${best[6].toFixed(1)} s` })}`);
  }
}

/** The page's source maps (the build's `web/assets/*.map`), read once each. */
const maps = new Map();
function original(url, line, column) {
  const file = (url.split('/').pop() || '').split('?')[0];
  if (!maps.has(file)) {
    const at = join(dirname(resolve(opt('exe'))), 'web', 'assets', `${file}.map`);
    maps.set(file, existsSync(at) ? new SourceMapConsumer(JSON.parse(readFileSync(at, 'utf8'))) : null);
  }
  const m = maps.get(file);
  const o = m?.originalPositionFor({ line: line + 1, column });
  return o?.source ? `${o.source.replace(/^.*?src\//, '')}:${o.line}` : `${file}:${line + 1}`;
}

/** A CPU profile while `work` runs: where the page's time went, by function (self time, its source), the top ones. */
async function profile(label, work) {
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 250 });
  await cdp.send('Profiler.start');
  const f = await work();
  const { profile: pr } = await cdp.send('Profiler.stop');
  const self = new Map();
  const byId = new Map(pr.nodes.map((n) => [n.id, n]));
  const dt = new Map();
  for (let i = 0; i < pr.samples.length; i++) dt.set(pr.samples[i], (dt.get(pr.samples[i]) ?? 0) + (pr.timeDeltas[i] ?? 0) / 1000);
  let total = 0;
  for (const [id, ms] of dt) {
    const c = byId.get(id).callFrame;
    const key = c.url ? `${c.functionName || '(anon)'} ${original(c.url, c.lineNumber, c.columnNumber)}` : c.functionName;
    self.set(key, (self.get(key) ?? 0) + ms);
    total += ms;
  }
  const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 18).map(([k, ms]) => `${Math.round(ms)} ms ${k}`);
  say(`profile ${label} ${JSON.stringify(f)} sampled ${Math.round(total)} ms:\n    ${top.join('\n    ')}`);
}

/**
 * A Chrome trace while `work` runs (`--seektrace=1`): the page's long frames and what filled them (`trace-frames.mjs`),
 * the viewport's own present intervals and CPU times over the same seconds; the trace kept as `<name>-trace-<label>.json`.
 */
async function trace(label, work) {
  const done = new Promise((r) => cdp.once('Tracing.tracingComplete', r));
  const cats = ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'toplevel', 'v8', 'v8.execute', 'disabled-by-default-v8.cpu_profiler', 'disabled-by-default-v8.gc', 'blink.user_timing', 'gpu'];
  await cdp.send('Tracing.start', { transferMode: 'ReturnAsStream', traceConfig: { recordMode: 'recordAsMuchAsPossible', includedCategories: cats } });
  // The sampler's start holds the page a moment: not counted as the jump's.
  await sleep(1000);
  const f = await work();
  await cdp.send('Tracing.end');
  const { stream } = await done;
  const parts = [];
  for (;;) {
    const r = await cdp.send('IO.read', { handle: stream, size: 1 << 22 });
    parts.push(Buffer.from(r.data, r.base64Encoded ? 'base64' : 'utf8'));
    if (r.eof) break;
  }
  await cdp.send('IO.close', { handle: stream });
  const file = join(OUT, `${NAME}-trace-${label.replace(/\W+/g, '-')}.json`);
  writeFileSync(file, Buffer.concat(parts));
  const r = await longFrames(JSON.parse(readFileSync(file, 'utf8')), { mapDir: join(dirname(resolve(opt('exe'))), 'web', 'assets') });
  say(`trace ${label} ${JSON.stringify(f)}\n${describe(r)}`);
  return { f, r };
}

/** The viewport's own times since the last call (`NativeRenderer.times`), null without a viewport. */
const viewportTimes = () => page.evaluate(async () => (await globalThis.__3dheat_engine.renderer?.times?.()) ?? null);

/**
 * The viewport's presents over the seconds of `f` (a `frames` answer): their intervals (p50, p99, max) and those
 * over 50 ms - when after the jump (ms), why (`lateOf`: page clock, page work, transit, viewport, carried) and the
 * present's own steps.
 */
function sayViewport(label, nt, f) {
  if (!nt) return null;
  const q = (a, p) => (a?.length ? Math.round(a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] * 10) / 10 : null);
  const late = lateOf(nt, q(nt.intervals, 0.5) ?? 16, 50);
  const began = f?.began ?? 0;
  const v = { presents: nt.intervals.length, p50: q(nt.intervals, 0.5), p99: q(nt.intervals, 0.99), max: q(nt.intervals, 1), cpu: [q(nt.cpu, 0.99), q(nt.cpu, 1)], late: late.by };
  say(`viewport ${label} ${JSON.stringify(v)}${late.worst.map((w) => `\n    +${Math.round(w.at - began)} ms ${w.ms} ms ${w.cause} ${JSON.stringify(w.parts)} step ${JSON.stringify(w.step)}`).join('')}`);
  return v;
}

/**
 * React's work in the frames after a jump (`--fibers=1`): the components' fibers before it, then after `ms` those that
 * are new objects (each one React went over makes a new one), counted by the nearest element named by its class or
 * test id. A long list drawn again shows as one name with thousands.
 */
async function fibersBefore() {
  await page.evaluate(() => {
    const el = document.getElementById('root');
    const key = el && Object.keys(el).find((k) => k.startsWith('__reactContainer$'));
    const root = key ? el[key].stateNode : null;
    const seen = new Set();
    const walk = (f) => { for (; f; f = f.sibling) (seen.add(f), walk(f.child)); };
    if (root) walk(root.current);
    globalThis.__probeFibers = { root, seen };
  });
}
async function fibersAfter() {
  return page.evaluate(() => {
    const { root, seen } = globalThis.__probeFibers ?? {};
    if (!root) return null;
    const by = new Map();
    let all = 0;
    let changed = 0;
    const label = (f, up) => {
      if (typeof f.type !== 'string') return up;
      const p = f.memoizedProps ?? {};
      const c = typeof p.className === 'string' && p.className ? `.${p.className.trim().split(/\s+/)[0]}` : '';
      const id = p['data-testid'] ? `[${p['data-testid']}]` : '';
      return c || id ? `${f.type}${c}${id}` : up;
    };
    const walk = (f, up) => {
      for (; f; f = f.sibling) {
        all++;
        const name = label(f, up);
        if (!seen.has(f)) (changed++, by.set(name, (by.get(name) ?? 0) + 1));
        walk(f.child, name);
      }
    };
    walk(root.current, 'root');
    delete globalThis.__probeFibers;
    return { all, changed, most: [...by].sort((a, b) => b[1] - a[1]).slice(0, 8) };
  });
}

let farCam = null;
try {
  // The Library, as from the welcome page: the folder added, everything in it picked and opened.
  await page.keyboard.press('Control+O');
  await page.getByRole('button', { name: 'Add a folder' }).first().click({ timeout: 60_000 });
  await page.getByPlaceholder('Folder path').fill(resolve(opt('folder')));
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const cards = page.locator('.lib-card:not(.placeholder)');
  await cards.first().waitFor({ timeout: 120_000 });
  // Until the scan has found them all: the count the same for three seconds.
  for (let was = '', since = Date.now(); Date.now() - since < 3000; ) {
    const now = await page.locator('.lib-status').innerText();
    if (now !== was) since = Date.now();
    was = now;
    await sleep(250);
  }
  await cards.first().click();
  // Every card: the range from the first to the last (shift-click, as in a photo library), the grid scrolled down.
  for (let i = 0; i < 3; i++) {
    await cards.last().scrollIntoViewIfNeeded();
    await cards.last().click({ modifiers: ['Shift'] });
    await sleep(300);
  }
  await sleep(500);
  say(`library: ${(await page.locator('.lib-status').innerText()).split('\n')[0]}`);
  await page.getByRole('button', { name: /^Open/ }).last().click();
  await page.waitForFunction(() => { const b = document.querySelector('[data-testid=load-card-go]'); return b && !b.disabled; }, null, { timeout: 180_000 });
  say(`card: ${(await page.locator('.load-card').innerText()).replace(/\s+/g, ' ').slice(0, 300)}`);
  await page.getByTestId('load-card-go').click();
  await page.waitForFunction(() => { const s = globalThis.__3dheat.useStore.getState(); return s.dataset && !s.load.active; }, null, { timeout: 300_000 });
  say(`loaded ${JSON.stringify(await state())}`);
  await page.evaluate(async () => (await globalThis.__3dheat.modules['state/raceStore']()).useRaceStore.getState().setTab('match'));
  await sleep(2000);
  say(`match tab ${JSON.stringify(await state())}`);
  // The page's elements: how many, and those with the most children (a long list a render goes over).
  const dom = () => page.evaluate(() => {
    const all = [...document.querySelectorAll('*')];
    const name = (e) => `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}${typeof e.className === 'string' && e.className ? `.${e.className.trim().split(/\s+/).slice(0, 2).join('.')}` : ''}${e.dataset?.testid ? `[${e.dataset.testid}]` : ''}`;
    const big = all.filter((e) => e.children.length > 40).sort((a, b) => b.children.length - a.children.length).slice(0, 6);
    return { elements: all.length, most: big.map((e) => `${name(e)} < ${e.parentElement ? name(e.parentElement) : ''}: ${e.children.length}`) };
  });
  say(`page elements ${JSON.stringify(await dom())}`);
  await page.evaluate(() => globalThis.__3dheat.useStore.getState().patchTimeline({ playing: true }));
  for (const t of nums(opt('at', '30,120,240,360'))) {
    // Watched, not looked at still: from ten seconds before.
    const seek = () => page.evaluate((t) => globalThis.__3dheat.useStore.getState().seek(t), t - 10);
    // Where the frames after a jump go (`--seekprofile=1`: the last moment's ten seconds profiled; `--seektrace=1`
    // the last moment's jump and ten seconds traced, `=all` every moment's).
    const last = t === nums(opt('at', '30,120,240,360')).at(-1);
    const traced = opt('seektrace') && (last || opt('seektrace') === 'all');
    let f;
    // The viewport's times from the jump on (`viewportTimes` gives those since the last call).
    const fibers = opt('fibers') && !traced;
    const measured = async () => {
      await viewportTimes();
      if (fibers) await fibersBefore();
      await seek();
      if (fibers) {
        // The first frames after the jump: what React went over in them.
        await sleep(150);
        say(`react after the jump to ${t - 10} s ${JSON.stringify(await fibersAfter())}`);
        f = await frames(10);
      } else f = await frames(10);
    };
    if (opt('seekprofile') && last) (await seek(), await profile(`after the jump to ${t - 10} s`, async () => (f = await frames(10))));
    else if (traced) await trace(`jump-${t - 10}s`, measured);
    else await measured();
    const vt = sayViewport(`jump-${t - 10}s`, await viewportTimes(), f);
    if (vt) f = { ...f, viewport: vt };
    if (opt('seekprofile') && last) say(`long slice steps ${JSON.stringify(await page.evaluate(() => { const s = globalThis.__heat3dSlices; const out = s ? { longest: Math.round(s.longest), long: s.long.slice(-8) } : null; if (s) s.long.length = 0; return out; }))}`);
    await picture(`match-${t}s`);
    // And from close by, where the battles are: the units alive then, and the figures drawn of them.
    const far = await page.evaluate(() => { const c = globalThis.__3dheat_engine.camera; return { pos: c.position.toArray(), yaw: c.yawDegrees, pitch: (c.pitch * 180) / Math.PI }; });
    const aim = await aimNear(t);
    await sleep(2000);
    await picture(`match-near-${t}s`);
    say(`match near ${JSON.stringify(aim)} figures now ${JSON.stringify(await page.evaluate(() => { const b = globalThis.__3dheat_engine.figureBatches; return b ? { batches: b.length, instances: b.reduce((n, x) => n + x.count, 0) } : null; }))}`);
    await page.evaluate((cam) => { const c = globalThis.__3dheat_engine.camera; c.setOrientationDegrees(cam.yaw, cam.pitch); c.position.set(...cam.pos); c.moved = true; }, far);
    farCam ??= far;
    say(`match ${JSON.stringify(f)} ${JSON.stringify(await state())}`);
  }
  // Where a Match tab frame's time goes: playing on from the last moment, the camera as the person had it.
  if (opt('profile')) await profile('match tab', () => frames(Number(opt('profile'))));
  const over = nums(opt('overlay', '60,180'));
  const farAgain = farCam;
  if (over.length) {
    await page.evaluate(async () => (await globalThis.__3dheat.modules['state/raceStore']()).useRaceStore.getState().setTab('heat'));
    // The tab puts its own mode back as it opens: the figures asked for once it has.
    for (let i = 0; i < 20; i++) {
      await sleep(500);
      const mode = await page.evaluate(() => {
        const s = globalThis.__3dheat.useStore.getState();
        if (s.mode !== 'team') s.setMode('team');
        return s.mode;
      });
      if (mode === 'team' && i >= 3) break;
    }
    await page.waitForFunction(() => globalThis.__3dheat.useStore.getState().dataset.sessionId == null, null, { timeout: 180_000 }).catch(() => say('the overlay was not built'));
    say(`overlay there ${JSON.stringify(await state())}`);
    // The models' fill: from the overlay on, until every kind asked is here (or 150 s), the frames timed all along
    // (p99 and max over the whole window) and how long from the first kind asked to the last back.
    const gaps = [];
    const chunk = () =>
      page.evaluate(async () => {
        const out = [];
        for (let last = performance.now(), end = last + 5000; last < end; ) {
          const now = await new Promise((r) => requestAnimationFrame(() => r(performance.now())));
          out.push(now - last);
          last = now;
        }
        return out;
      });
    for (let i = 0; i < 30; i++) {
      let got;
      if (i === 0 && opt('fillprofile')) await profile('fill, first 10 s', async () => { got = [...(await chunk()), ...(await chunk())]; return { frames: got.length }; });
      else got = await chunk();
      gaps.push(...got);
      const so = got.slice().sort((a, b) => a - b);
      say(`  chunk p99 ${Math.round(so[Math.floor(so.length * 0.99)])} max ${Math.round(so[so.length - 1])} over50 ${so.filter((g) => g > 50).length}`);
      const k = await page.evaluate(async () => (await globalThis.__3dheat.modules['render/gpuTracks/store']())?.kindModelsState());
      const nt = await page.evaluate(() => { const t = globalThis.__3dheat_engine.renderer?.tracks; return t ? { frames: t.frames, why: t.undrawnWhy, retables: t.retables } : null; });
      say(`kinds ${JSON.stringify(k)} ${JSON.stringify(nt)}${k && k.lastBackMs ? ` first-to-last ${((k.lastBackMs - k.firstAskMs) / 1000).toFixed(1)} s` : ''}`);
      if (!k || (k.back >= k.asked && !k.queued)) break;
    }
    const sorted = gaps.slice().sort((a, b) => a - b);
    const q = (x) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * x))] * 10) / 10;
    say(`fill window ${JSON.stringify({ frames: sorted.length, p50: q(0.5), p99: q(0.99), max: q(1), over50: sorted.filter((g) => g > 50).length })}`);
    // Its units: on the card, or not there within a minute.
    await page.waitForFunction(() => { const e = globalThis.__3dheat_engine; return e.renderer?.tracks?.drawn && e.renderer.tracks.store === e.gpuTracksParams?.store; }, null, { timeout: 60_000, polling: 250 }).catch(() => say('its units were not on the card after 60 s'));
    for (const t of over) {
      await page.evaluate(([t, cam]) => {
        const st = globalThis.__3dheat.useStore.getState();
        st.patchTimeline({ mode: 'play', window: 'cumulative', playing: true });
        st.seek(t - 6);
        const c = globalThis.__3dheat_engine.camera;
        if (cam) {
          c.setOrientationDegrees(cam.yaw, cam.pitch);
          c.position.set(...cam.pos);
          c.moved = true;
        }
      }, [t, farAgain]);
      const f = await frames(6);
      await picture(`overlay-${t}s`);
      say(`overlay ${JSON.stringify(f)} ${JSON.stringify(await state())}`);
      const aim = await aimNear(t);
      await sleep(2000);
      await picture(`overlay-near-${t}s`);
      say(`overlay near ${JSON.stringify(aim)} ${JSON.stringify(await state())}`);
    }
    say(`frames ${JSON.stringify(await page.evaluate(() => { const t = globalThis.__3dheat_engine.renderer?.tracks; return t ? { ...t.frames, why: t.undrawnWhy } : null; }))}`);
    if (over.length) await bursts(over[over.length - 1]);
  }
} catch (e) {
  say(`stopped: ${String(e).slice(0, 400)}`);
  await page.screenshot({ path: join(OUT, `${NAME}-stopped.png`) }).catch(() => {});
} finally {
  clearTimeout(stop);
  await app.close();
}
for (const m of [...new Set(errors)].slice(0, 25)) console.log(`  ${m}`);
