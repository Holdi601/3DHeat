/**
 * Many units and big filters, judged by the worst frame: what the page's main thread does while the view turns.
 *
 *   crowd    recordings of `--units` units in all (made up, or `--data <folder>` of real ones, kept local): the frames
 *            of the Heatmap tab and of the Match tab, paused, playing, and with one of the matches played alone
 *   filter   `--rows` million rows; a number range, categories, players and a side filtered while the view turns:
 *            the longest frame after each, and how long until the heat draws it
 *   hits     thousands of units that hit and kill each other: the flashes and explosions counted on the picture,
 *            with a hidden side (none of its hits may show)
 *
 * Fails (exit 1) when a frame of a part takes longer than `--max-ms` (0: only said) or a hit is not drawn as it should.
 *
 *   node tools/probe-crowd.mjs --build <dir>                       this checkout built for the probe, no browser
 *   node tools/probe-crowd.mjs --dist <dir> [--parts crowd,filter,hits] [--backend webgpu|webgl2] [--out <dir>]
 *        [--units 51000] [--files 20] [--rows 40] [--data <folder> --take 20] [--max-ms 0] [--profile] [--soft]
 *
 * Hold the GPU lock (agent rules) for anything but `--build`. Starts with 12 GB of RAM free (`--need-gb`) and ends its own
 * browser above 10 GB (`--limit-gb`).
 */
import { mkdirSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { freemem, cpus } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { GUARD_ARGS, browserHeld, chromium, guardedEnv } from './browser-guard.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const has = (name) => process.argv.includes(`--${name}`);
const ROOT = path.resolve(import.meta.dirname, '..');

if (has('build')) {
  const vite = await import('vite');
  const outDir = path.resolve(arg('build'));
  // The page as people get it, but for the probe's handle on it (`main.tsx`) and names that can be read in a profile.
  await vite.build({ root: ROOT, logLevel: 'warn', define: { 'import.meta.env.DEV': 'true' }, build: { outDir, emptyOutDir: true, minify: false, reportCompressedSize: false } });
  console.log(`built into ${outDir}`);
  process.exit(0);
}

const DIST = path.resolve(arg('dist', ''));
const OUT = path.resolve(arg('out', path.join(process.env.TEMP ?? '.', 'probe-crowd')));
const PARTS = arg('parts', 'crowd,filter,hits').split(',');
const BACKEND = arg('backend', 'webgpu');
const PORT = Number(arg('port', 5311));
const UNITS = Number(arg('units', 51_000));
const FILES = Number(arg('files', 20));
const ROWS = Number(arg('rows', 40)) * 1e6;
const MAX_MS = Number(arg('max-ms', 0));
const NEED = Number(arg('need-gb', 12));
mkdirSync(OUT, { recursive: true });
if (!existsSync(path.join(DIST, 'index.html'))) throw new Error(`no build in ${DIST} (--build <dir> first)`);
if (freemem() < NEED * 2 ** 30) {
  console.log(`not run: ${(freemem() / 2 ** 30).toFixed(1)} GB of RAM free, ${NEED} GB needed (--need-gb)`);
  process.exit(2);
}

/** How busy the PC is over a second, 0..1: written beside every time measured. */
async function load() {
  const sum = () => cpus().reduce((n, c) => [n[0] + c.times.idle, n[1] + c.times.idle + c.times.user + c.times.sys + c.times.nice + c.times.irq], [0, 0]);
  const a = sum();
  await new Promise((r) => setTimeout(r, 1000));
  const b = sum();
  return 1 - (b[0] - a[0]) / Math.max(1, b[1] - a[1]);
}

const T0 = Date.now();
const lines = [];
const log = (s) => {
  const l = `[${((Date.now() - T0) / 1000).toFixed(0)} s] ${s}`;
  lines.push(l);
  console.log(l);
  writeFileSync(path.join(OUT, 'log.txt'), `${lines.join('\n')}\n`);
};
let bad = 0;
const fail = (s) => {
  bad++;
  log(`FAIL ${s}`);
};

/** A made-up Arma recording: `n` units, sent in one after another as it goes on, a quarter of them to stay, as long missions have. */
/* the names tell the recordings apart, or a unit of one is the same person as that of another */
function recording(k, n, frames = 1200) {
  const roles = ['Rifleman', 'Medic', 'Autorifleman', 'Marksman', 'Team Leader'];
  const entities = [];
  for (let i = 0; i < n; i++) {
    const west = i % 2 === 0;
    const from = Math.floor((i / n) * frames * 0.8);
    const stay = Math.min(frames - from, i % 4 ? 40 + ((i * 37) % 60) : 700);
    const positions = [];
    const x0 = 3000 + ((i * 7919) % 9000);
    const y0 = 3000 + ((i * 104729) % 9000);
    const name = `${i % 20 ? roles[i % 5] : `Player ${i}`} ${k + 1}`;
    for (let f = 0; f < stay; f++) positions.push([[x0 + f * (west ? 1.2 : -1.2), y0 + Math.sin(f / 9 + i) * 4, 20], west ? 90 : 270, f > stay - 5 && i % 3 === 0 ? 0 : 1, 0, name, i % 20 ? 0 : 1, roles[i % 5]]);
    entities.push({ id: i, type: 'unit', name, side: west ? 'WEST' : 'EAST', group: `G${i >> 3}`, role: roles[i % 5], isPlayer: i % 20 ? 0 : 1, startFrameNum: from, positions, framesFired: [[from + 5, [x0 + 60, y0, 20]]] });
  }
  const events = [];
  for (let i = 3; i < n; i += 3) events.push([entities[i].startFrameNum + entities[i].positions.length - 5, i % 2 ? 'killed' : 'hit', i, [i - 1, 'MX 6.5 mm'], 60]);
  events.sort((a, b) => a[0] - b[0]);
  return { missionName: `Crowd ${k}`, worldName: 'lythium', captureDelay: 1, endFrame: frames - 1, extensionBuild: 'synthetic', times: [{ frameNum: 0, systemTimeUTC: `2026-11-${String(1 + (k % 28)).padStart(2, '0')}T20:00:00.000` }], entities, events, Markers: [] };
}

/** Units in rows, the left half red, that are hit (every fourth) and killed (every fourth) at `HIT_AT`. */
const HIT_AT = 20;
function fight() {
  const rows = ['t,player,team,type,event,other,x,y,z'];
  const N = 4000;
  const say = (t, i, event, other) => rows.push(`${t},u${i},${i % 80 < 40 ? 'red' : 'blue'},Tank,${event},${other},${(i % 80) * 30 - 1185},0,${Math.floor(i / 80) * 30 - 735}`);
  for (let t = 0; t <= 40; t += 2) {
    for (let i = 0; i < N; i++) say(t, i, 'position', '');
    if (t === HIT_AT) for (let i = 0; i < N; i += 2) say(t, i, i % 4 ? 'hit' : 'death', `u${(i + 41) % N}`);
  }
  return rows.join('\n');
}

const vite = await import('vite');
Object.assign(process.env, guardedEnv(path.join(OUT, 'env')));
const server = await vite.preview({ root: ROOT, logLevel: 'warn', build: { outDir: DIST }, preview: { port: PORT, strictPort: true, host: '127.0.0.1' } });
const SOFT = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--use-webgpu-adapter=swiftshader'];
let ended = '';
const browser = await chromium.launch({
  guardGb: Number(arg('limit-gb', 10)),
  onTooBig: (s) => {
    ended = s;
    fail(s);
  },
  headless: true,
  ...(has('soft') ? {} : { channel: 'msedge' }),
  args: [...GUARD_ARGS, '--enable-unsafe-webgpu', ...(has('soft') ? SOFT : ['--use-angle=d3d11', '--ignore-gpu-blocklist'])],
});

/**
 * A profile's functions by their own time and by the time in them and what they call, ms; `span`: only those of
 * `ms` from `at` on, by the page's clock, which began at `nav` (microseconds of the profile's clock).
 */
function profileText(whole, top = 14, span = null) {
  let p = whole;
  if (span) {
    let t = whole.startTime;
    const at = whole.timeDeltas.map((d) => (t += d));
    const from = span.nav + span.at * 1000, keep = at.map((x) => x >= from && x < from + span.ms * 1000);
    p = { nodes: whole.nodes, samples: whole.samples.filter((_, i) => keep[i]), timeDeltas: whole.timeDeltas.filter((_, i) => keep[i]) };
  }
  const byId = new Map(p.nodes.map((n) => [n.id, n]));
  const own = new Map();
  p.samples.forEach((s, i) => own.set(s, (own.get(s) ?? 0) + p.timeDeltas[i] / 1000));
  const name = (n) => `${n.callFrame.functionName || '(anonymous)'} ${n.callFrame.url.split('/').pop()?.slice(0, 24)}:${n.callFrame.lineNumber + 1}`;
  const self = new Map();
  const total = new Map();
  const walk = (n, seen) => {
    const k = name(n);
    const first = !seen.has(k);
    if (first) seen.add(k);
    let t = own.get(n.id) ?? 0;
    self.set(k, (self.get(k) ?? 0) + t);
    for (const c of n.children ?? []) t += walk(byId.get(c), seen);
    if (first) {
      total.set(k, (total.get(k) ?? 0) + t);
      seen.delete(k);
    }
    return t;
  };
  walk(p.nodes[0], new Set());
  const list = (m) => [...m].filter(([k, v]) => v >= 0.5 && !(span ? /^\(root\)/ : /^\((root|program|idle)\)/).test(k)).sort((a, b) => b[1] - a[1]).slice(0, top).map(([k, v]) => `      ${v.toFixed(0).padStart(6)} ms  ${k}`).join('\n');
  return `    own time:\n${list(self)}\n    with what they call:\n${list(total)}`;
}

async function open() {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  page.setDefaultTimeout(180_000);
  page.on('console', (m) => ['warning', 'error'].includes(m.type()) && !/ERR_NAME_NOT_RESOLVED|404|READ-usage buffer|powerPreference/.test(m.text()) && log(`  the page says: ${m.text().slice(0, 300)}`));
  page.on('pageerror', (e) => fail(`page error: ${e.message.slice(0, 300)}`));
  await page.addInitScript(() => localStorage.setItem('heat3d.crash.settings', JSON.stringify({ send: false, told: true })));
  // What the page says of files it leaves out, before the next word replaces it.
  await page.addInitScript(() => { globalThis.probeSaid = new Set(); setInterval(() => { const l = globalThis.__3dheat?.useStore.getState().load.label; if (l && /skip/i.test(l)) globalThis.probeSaid.add(l); }, 20); });
  await page.goto(`http://127.0.0.1:${PORT}/?backend=${BACKEND}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!globalThis.__3dheat?.modules && !!globalThis.__3dheat_engine);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
  await cdp.send('Performance.enable');
  const nav = (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'NavigationStart').value * 1e6;
  /** `work` run with the main thread's profile taken (`--profile`), which goes to the log after `say(result)`. */
  const profiled = async (work, say) => {
    if (has('profile')) await cdp.send('Profiler.start');
    const r = await work();
    const p = has('profile') ? (await cdp.send('Profiler.stop')).profile : null;
    say(r);
    if (p) log(profileText(p));
    if (p && r.max > 50) log(`  in the longest frame (${r.max.toFixed(0)} ms):\n${profileText(p, 10, { at: r.start, ms: r.max, nav })}`);
    return r;
  };
  /** The frames of `secs` seconds with the view turning. */
  const frames = async (name, secs, judge = true) => {
    const busy = await load();
    return profiled(
      () =>
        page.evaluate(async (secs) => {
          const e = globalThis.__3dheat_engine;
          const dts = [], took = new Map(), heat = [];
          let said = 0;
          const t0 = performance.now();
          for (let last = t0; performance.now() - t0 < secs * 1000; ) {
            e.camera.setOrientationDegrees(e.camera.yawDegrees + 0.4, e.camera.pitchDegrees);
            e.invalidate?.(1);
            await new Promise((r) => requestAnimationFrame(r));
            const ms = performance.now() - last;
            dts.push(ms);
            took.set(ms, last);
            // What the heat costs the card and how fine it is drawn, twice a second.
            if (last - said > 500) {
              said = last;
              heat.push(`${(e.renderer.gpuPassMs?.heat ?? NaN).toFixed(0)}@${e.live.heatScale}`);
            }
            last = performance.now();
          }
          dts.sort((a, b) => a - b);
          return { n: dts.length, p50: dts[dts.length >> 1], p99: dts[Math.floor(dts.length * 0.99)], max: dts[dts.length - 1], start: took.get(dts[dts.length - 1]), heat: heat.join(' ') };
        }, secs),
      (r) => {
        log(`${name}: ${r.n} frames, p50 ${r.p50.toFixed(1)} / p99 ${r.p99.toFixed(1)} / longest ${r.max.toFixed(1)} ms (PC ${(busy * 100).toFixed(0)} % busy)${r.max > 50 ? `; heat, ms of the card @ scale: ${r.heat}` : ''}`);
        if (judge && MAX_MS && r.max > MAX_MS) fail(`${name}: a frame of ${r.max.toFixed(0)} ms (at most ${MAX_MS})`);
      },
    );
  };
  const tab = (name) => page.evaluate(async (n) => (await globalThis.__3dheat.modules['state/raceStore']()).useRaceStore.getState().setTab(n), name);
  /** Files given to the page as a pick does, and waited for; seconds. */
  const give = async (files) => {
    await page.evaluate(async () => {
      (await globalThis.__3dheat.modules['ui/panels/OpenData']()).showLoadGroup();
      const i = Object.assign(document.createElement('input'), { type: 'file', multiple: true, id: 'probe-files' });
      i.style.display = 'none';
      document.body.append(i);
      await new Promise((r) => setTimeout(r, 500));
    });
    await page.setInputFiles('#probe-files', files);
    const t0 = Date.now();
    await page.evaluate(async () => {
      const list = [...document.querySelector('#probe-files').files].map((file) => ({ file, relativePath: file.name }));
      (await globalThis.__3dheat.modules['session/dataRefs']()).handPicked(list, true);
    });
    await page.waitForFunction(() => {
      const s = globalThis.__3dheat.useStore.getState();
      return s.dataset && s.dataset.count > 0 && !s.load.active;
    }, null, { timeout: 600_000 });
    return (Date.now() - t0) / 1000;
  };
  /** The units placed by the graphics card, the view turning meanwhile; seconds. Says how things stand when they never are. */
  const placed = async () => {
    const r = await page.evaluate(async () => {
      const e = globalThis.__3dheat_engine, t0 = performance.now();
      while (!e.gpuTracksInfo() && performance.now() - t0 < 240_000) {
        e.camera.setOrientationDegrees(e.camera.yawDegrees + 0.4, e.camera.pitchDegrees);
        await new Promise((r) => requestAnimationFrame(r));
      }
      const s = globalThis.__3dheat.useStore.getState(), d = s.dataset;
      const how = { units: d?.personLabels.length, rows: d?.count, matches: d?.sessionLabels.length, mode: s.mode, session: s.team.session, figures: s.team.figures, raw: s.team.showRawSamples, room: e.renderer?.gpuTracksMaxBytes, load: s.load };
      return { secs: (performance.now() - t0) / 1000, info: e.gpuTracksInfo(), how };
    });
    log(`  units placed by the graphics card after ${r.secs.toFixed(0)} s: ${JSON.stringify(r.info ?? r.how)}`);
    if (!r.info) throw new Error('the graphics card never placed the units');
  };
  return { page, frames, tab, give, profiled, placed };
}

const parts = {
  async crowd() {
    const { page, frames, tab, give, placed } = await open();
    let files;
    if (arg('data', '')) {
      files = readdirSync(arg('data')).filter((f) => /\.json(\.gz)?$/i.test(f) && f !== 'operations.json').map((f) => path.join(arg('data'), f));
      files = files.sort((a, b) => statSync(b).size - statSync(a).size).slice(0, Number(arg('take', 20)));
    } else {
      const dir = path.join(OUT, `crowd2-${UNITS}-${FILES}`);
      mkdirSync(dir, { recursive: true });
      files = Array.from({ length: FILES }, (_, k) => path.join(dir, `crowd-${k}.json.gz`));
      files.forEach((f, k) => existsSync(f) || writeFileSync(f, gzipSync(JSON.stringify(recording(k, Math.round(UNITS / FILES))), { level: 1 })));
    }
    const secs = await give(files);
    log(
      await page.evaluate((secs) => {
        const d = globalThis.__3dheat.useStore.getState().dataset;
        return `crowd: ${d.personLabels.length} units, ${d.count} rows, ${d.sessionLabels.length} matches, loaded in ${secs.toFixed(0)} s, ${globalThis.__3dheat_engine.live.backend}`;
      }, secs),
    );
    const matches = await page.evaluate(() => globalThis.__3dheat.useStore.getState().dataset.sessionLabels);
    if (matches.length < files.length) log(`  ${files.length} files gave ${matches.length} matches: ${matches.join(' | ').slice(0, 900)}; ${await page.evaluate(() => JSON.stringify([[...globalThis.probeSaid], globalThis.__3dheat.useStore.getState().dataset.notes]).slice(0, 900))}`);
    await tab('heat');
    await frames('crowd, just loaded', 8, false);
    await frames('crowd, Heatmap', 6);
    await tab('match');
    await frames('crowd, Match tab opened', 8, false);
    await placed();
    await frames('crowd, Match tab, units just placed', 6, false);
    await page.evaluate(() => {
      const s = globalThis.__3dheat.useStore.getState(), r = s.dataset.timeRange;
      s.seek(r[0] + (r[1] - r[0]) * 0.65);
    });
    await frames('crowd, Match tab after a jump', 6, false);
    await frames('crowd, Match tab paused', 6);
    await page.evaluate(() => globalThis.__3dheat.useStore.getState().setPlaying(true));
    await frames('crowd, Match tab playing', 8);
    await page.screenshot({ path: path.join(OUT, `crowd-${BACKEND}.png`) });
    if (await page.evaluate(() => globalThis.__3dheat.useStore.getState().dataset.sessionLabels.length > 1)) {
      await page.evaluate(() => globalThis.__3dheat.useStore.getState().patchTeam({ session: 0 }));
      await frames('crowd, one match alone, just chosen', 5, false);
      await frames('crowd, one match alone, playing', 6);
    }
    await page.close();
  },

  async filter() {
    const { page, frames, profiled } = await open();
    await page.evaluate(async (rows) => {
      const h = globalThis.__3dheat, s = h.useStore.getState(), e = globalThis.__3dheat_engine;
      const ds = h.generateSynthetic({ ...h.DEFAULT_SYNTH, rows });
      const num = new Float32Array(ds.count), cat = new Uint8Array(ds.count);
      for (let i = 0; i < ds.count; i++) {
        num[i] = i % 100;
        cat[i] = (i >> 6) % 12;
      }
      ds.attrs.push({ name: 'stage', kind: 'number', data: num, min: 0, max: 99 });
      ds.attrs.push({ name: 'gun', kind: 'category', data: cat, min: 0, max: 11, categories: Array.from({ length: 12 }, (_, i) => `gun ${i}`) });
      s.setDataset(ds);
      s.setMode('heat-simple');
      s.patchTimeline({ mode: 'all' });
      const until = performance.now() + 120_000;
      while (performance.now() < until && (e.live.residentRows < ds.count || e.renderer.dataPending)) await new Promise((r) => requestAnimationFrame(r));
    }, ROWS);
    // The view settles first: just after a load WebGL2 turned at 115 ms a picture for seconds, and a filter then was judged by that.
    for (let k = 0; k < 12; k++) if ((await frames(`filter, ${(ROWS / 1e6).toFixed(0)}M rows before`, 5, false)).p50 < 25) break;
    const kinds = {
      'a number range': [{ kind: 'range', column: 'stage', min: 0, max: 49 }],
      'the same range moved': [{ kind: 'range', column: 'stage', min: 20, max: 49 }],
      categories: [{ kind: 'categories', column: 'gun', allowed: [0, 1, 2, 3] }],
      players: [{ kind: 'persons', allowed: [0, 1, 2, 3, 4] }],
      'a side': [{ kind: 'teams', allowed: [0] }],
      none: [],
    };
    for (const [name, filters] of Object.entries(kinds)) {
      const busy = await load();
      await profiled(
        () =>
          page.evaluate(async (filters) => {
            const h = globalThis.__3dheat, e = globalThis.__3dheat_engine;
            const turn = () => e.camera.setOrientationDegrees(e.camera.yawDegrees + 0.3, e.camera.pitchDegrees);
            const frame = () => new Promise((r) => requestAnimationFrame(r));
            for (let k = 0; k < 20; k++) {
              turn();
              await frame();
            }
            const t0 = performance.now();
            const dts = [];
            let last = t0, shown = 0;
            h.useStore.getState().setFilters(filters);
            for (let k = 0; performance.now() - t0 < 3000 || (e.live.filtersPending && performance.now() - t0 < 60_000); k++) {
              turn();
              await frame();
              const now = performance.now();
              dts.push(now - last);
              last = now;
              if (!shown && k > 1 && !e.live.filtersPending) shown = now - t0;
            }
            const top = [...dts].sort((a, b) => b - a);
            return { max: top[0], next: top.slice(1, 4), p99: top[Math.floor(top.length * 0.01)], at: dts.indexOf(top[0]), start: t0 + dts.slice(0, dts.indexOf(top[0])).reduce((a, b) => a + b, 0), shown };
          }, filters),
        (r) => {
          log(`filter, ${name}: longest frame ${r.max.toFixed(1)} ms (frame ${r.at} after it; then ${r.next.map((x) => x.toFixed(0)).join(', ')}), p99 ${r.p99.toFixed(1)}, drawn after ${r.shown.toFixed(0)} ms (PC ${(busy * 100).toFixed(0)} % busy)`);
          if (MAX_MS && r.max > MAX_MS) fail(`filter, ${name}: a frame of ${r.max.toFixed(0)} ms (at most ${MAX_MS})`);
        },
      );
    }
    await page.close();
  },

  async hits() {
    const { page, give, placed } = await open();
    const file = path.join(OUT, 'fight.csv');
    writeFileSync(file, fight());
    await give([file]);
    await page.evaluate(async (at) => {
      const h = globalThis.__3dheat;
      (await h.modules['state/raceStore']()).useRaceStore.getState().setTab('match');
      const s = h.useStore.getState();
      s.setPlaying(false);
      s.setMode('team');
      s.patchTimeline({ mode: 'play' });
      (await h.modules['state/replayStore']()).useReplayStore.setState({ labels: false, eventKinds: [] });
      s.patchTeam({ trailSeconds: 0, effects: 'all', hitMarks: false, fires: false });
      s.seek(s.dataset.timeRange[0] + at - 6);
    }, HIT_AT);
    await placed();
    await page.evaluate(() => {
      const e = globalThis.__3dheat_engine;
      e.camera.setOrientationDegrees(0, -50);
      // The middle of them, near enough that an explosion is a dozen pixels wide.
      e.camera.frame({ minX: -400, minY: 0, minZ: -250, maxX: 400, maxY: 10, maxZ: 250 }, 50, true);
    });
    await page.waitForTimeout(3000);
    const picture = async (name, at) => {
      await page.evaluate((t) => {
        const s = globalThis.__3dheat.useStore.getState();
        s.seek(s.dataset.timeRange[0] + t);
      }, at);
      await page.waitForTimeout(700);
      return (await page.locator('.stage canvas').first().screenshot({ path: path.join(OUT, `hits-${BACKEND}-${name}.png`) })).toString('base64');
    };
    /** Pixels, left and right half, that the hits turned to the colour of fire: against the same view before them, as one side is red itself. */
    const fire = async (name, at = HIT_AT + 0.2) => {
      const was = await picture(`${name}-0`, HIT_AT - 6), is = await picture(name, at);
      return page.evaluate(async (two) => {
        const [a, b] = await Promise.all(two.map(async (b64) => {
          const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
          const g = new OffscreenCanvas(img.width, img.height).getContext('2d');
          g.drawImage(img, 0, 0);
          return { w: img.width, p: g.getImageData(0, 0, img.width, img.height).data };
        }));
        let left = 0, right = 0;
        const p = b.p;
        for (let i = 0; i < p.length; i += 4) {
          if (p[i] <= 170 || p[i + 1] <= 90 || p[i] - p[i + 2] <= 70) continue;
          if (Math.abs(p[i] - a.p[i]) + Math.abs(p[i + 1] - a.p[i + 1]) + Math.abs(p[i + 2] - a.p[i + 2]) < 60) continue;
          if ((i / 4) % b.w < b.w / 2) left++;
          else right++;
        }
        return { left, right };
      }, [was, is]);
    };
    const both = await fire('both');
    log(`hits (${BACKEND}): fire on the picture, left/right half: ${both.left}/${both.right}`);
    if (both.left < 200 || both.right < 200) fail('hits and kills are not drawn in a crowd');
    // A side switched off in the legend, then the same by a filter: none of its hits either.
    for (const [how, on] of [['switched off', true], ['filtered', false]]) {
      await page.evaluate((legend) => {
        const st = globalThis.__3dheat.useStore;
        st.setState({ teamVisibility: legend ? { 0: false } : {}, filters: legend ? [] : [{ kind: 'teams', allowed: [1] }] });
      }, on);
      const one = await fire(on ? 'one-side-off' : 'one-side-filtered');
      log(`  one side ${how}: ${one.left}/${one.right}`);
      if (Math.min(one.left, one.right) > 0.05 * Math.min(both.left, both.right)) fail(`a side ${how} still shows its hits`);
      if (Math.max(one.left, one.right) < 200) fail(`with a side ${how} the other side's hits are gone too`);
    }
    await page.evaluate(() => globalThis.__3dheat.useStore.setState({ teamVisibility: {}, filters: [] }));
    const after = await fire('after', HIT_AT + 8);
    log(`  eight seconds later: ${after.left}/${after.right}`);
    if (after.left > 200 || after.right > 200) fail('hits stay on the picture');
    await page.close();
  },
};

try {
  for (const p of PARTS) {
    if (ended) break;
    try {
      await parts[p]();
    } catch (e) {
      fail(`${p}: ${e instanceof Error ? e.message.slice(0, 600) : e}`);
    }
    log(`${p}: the browser holds ${browserHeld(browser).gb.toFixed(1)} GB`);
  }
} finally {
  await browser.close().catch(() => {});
  await server.close();
}
log(bad ? `${bad} failed` : 'ok');
process.exit(bad ? 1 : 0);
