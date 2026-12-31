/**
 * What a match replay draws of its explosions, shots and smoke, against what the recording holds - for real
 * recordings (kept local), one or many played over each other:
 *
 * - every second of play: the burst rows, the distinct detonations among them (the same place and time once), how
 *   many bursts are under way, and how many of those the engine draws and the camera sees;
 * - the frame times while it plays;
 * - pictures at given seconds, from one camera kept by name (`--cam`), so that before and after can be compared.
 *
 *   node tools/probe-effects.mjs --files=<folder|file,file> --out=DIR --name=before [--match=<regex on file names>]
 *     [--levels=<levels folder>] [--url=http://127.0.0.1:5297/] [--backend=webgl2] [--gputracks=0|1]
 *     [--at=60,120] [--focus=burst|units] [--dist=<m>] [--yaw=] [--pitch=] [--cam=<file.json>] [--play=<s>]
 *     [--view=match|overlay] [--events=<regex>] [--exe=<the desktop app>] [--limit=<s>] [--set='{"team":{...}}'] [--follow=<unit label regex>] [--pick] [--phases=default,all,pick] [--runs=<n>] [--no-level]
 *
 * `--pick`: a unit of the match with the most bursts at the first of `--at` is selected, as by a click.
 * `--phases`: the pictures and frame times with the default, with all matches' effects and with a unit picked, one after
 *   the other on one load; `--runs`: the frame times so many times. The units drawn as a stand-in are counted by type.
 * With `--cam` the camera is read from the file where it exists, else written there. Hold the GPU lock (agent
 * rules) while it runs. Numbers go to `<out>/<name>.json`; nothing of a recording goes into the repository.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from './browser-guard.mjs';
import { startApp } from './app-page.mjs';

const argv = process.argv.slice(2);
const opt = (name, d = null) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d;
const has = (name) => argv.includes(`--${name}`);
const OUT = resolve(opt('out', '.'));
const NAME = opt('name', 'effects');
const RE = new RegExp(opt('match', '.'));
let files = (opt('files') ?? '').split(',').filter(Boolean);
if (files.length === 1 && statSync(files[0]).isDirectory()) files = readdirSync(files[0]).filter((f) => RE.test(f)).map((f) => join(files[0], f));
if (!files.length) {
  console.log('give --files=<folder|file,file>');
  process.exit(2);
}
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The desktop app (`--exe`, started by app-page.mjs in a data folder of its own; a development build of the page in `web/` beside it) or a browser.
const EXE = opt('exe');
let base = opt('url');
let server = null;
if (!base && !EXE) {
  const port = Number(opt('port', 5297));
  base = `http://127.0.0.1:${port}/`;
  const env = { ...process.env };
  if (opt('levels')) env.HEAT3D_LEVELS = resolve(opt('levels'));
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { stdio: 'ignore', env, windowsHide: true });
  for (const until = Date.now() + 90_000; ; await sleep(300)) {
    try {
      if ((await fetch(base)).ok) break;
    } catch {
      // Not up yet.
    }
    if (Date.now() > until || server.exitCode !== null) {
      console.log('the dev server did not start');
      process.exit(2);
    }
  }
}
process.on('exit', () => server?.kill());

const software = has('software');
const errors = [];
const app = EXE ? await startApp({ exe: resolve(EXE), out: OUT, env: opt('levels') ? { HEAT3D_LEVELS: resolve(opt('levels')) } : {}, onError: (m) => errors.push(m) }) : null;
const browser = app ? null : await chromium.launch({
  channel: 'chromium',
  headless: true,
  args: [
    ...(software ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--ignore-gpu-blocklist', '--enable-gpu', '--enable-unsafe-webgpu', '--use-angle=d3d11']),
    '--renderer-process-limit=2',
    '--num-raster-threads=2',
    '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND',
  ],
});
const page = app?.page ?? (await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 }));
if (!app) {
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !/404|Failed to load resource/.test(m.text()) && errors.push(m.text().slice(0, 200)));
  await page.routeWebSocket(/./, () => {});
  await page.addInitScript(() => localStorage.setItem('heat3d.tour.done', '1'));
  const query = new URLSearchParams();
  if (opt('backend')) query.set('backend', opt('backend'));
  if (opt('gputracks')) query.set('gputracks', opt('gputracks'));
  await page.goto(`${base}?${query}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine && globalThis.__3dheat), null, { timeout: 180_000 });
}
// Never left running: a browser and a server without their script hold the GPU for good.
setTimeout(async () => {
  console.log('  took too long, stopped (--limit)');
  server?.kill();
  await Promise.race([Promise.all([browser?.close(), app?.close()]).catch(() => {}), sleep(5000)]);
  process.exit(3);
}, Number(opt('limit', '900')) * 1000).unref();
if (app) page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning' || /3dheat native|overlay/i.test(m.text())) && !/404|Failed to load resource/.test(m.text()) && errors.push(`${m.type()}: ${m.text().slice(0, 300)}`));
await sleep(1500);

const t0 = Date.now();
// By their paths through a file input and dropped on the view, as a user drops them.
await page.evaluate(() => {
  const i = document.createElement('input');
  i.type = 'file';
  i.multiple = true;
  i.id = '__probe_files';
  i.style.display = 'none';
  document.body.append(i);
});
await page.setInputFiles('#__probe_files', files);
await page.evaluate(() => {
  const i = document.querySelector('#__probe_files');
  const dt = new DataTransfer();
  for (const f of i.files) dt.items.add(f);
  i.remove();
  document.querySelector('.stage').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
});
await page.waitForFunction(() => {
  const b = document.querySelector('[data-testid=load-card-go]');
  return b && !b.disabled;
}, null, { timeout: 600_000 });
await page.screenshot({ path: join(OUT, `${NAME}-card.png`) });
await page.evaluate(() => document.querySelector('[data-testid=load-card-go]').click());
await page.waitForFunction(() => !!globalThis.__3dheat.useStore.getState().dataset, null, { timeout: 900_000 });
await page.waitForFunction(() => !globalThis.__3dheat_engine.renderer?.dataPending, null, { timeout: 300_000 }).catch(() => {});
const loaded = await page.evaluate(async (view) => {
  const h = globalThis.__3dheat;
  const st = h.useStore.getState();
  const asLoaded = { mode: st.mode, tab: st.tab ?? null, team: { figures: st.team.figures, weapons: st.team.weapons, overlay: st.team.overlay ?? null } };
  const race = (await h.modules['state/raceStore']()).useRaceStore;
  if (view === 'match') race.getState().setTab('match');
  await new Promise((r) => setTimeout(r, 500));
  if (view !== 'match') st.setMode('team');
  st.patchTeam({ figures: true, weapons: true });
  st.patchTimeline({ mode: 'play', window: 'cumulative', playing: false, speed: 1 });
  const d = h.useStore.getState().dataset;
  return { rows: d.count, step: d.native?.pageStep ?? 1, persons: d.personLabels.length, sessions: d.sessionLabels.length, range: d.timeRange, attrs: d.attrs.map((a) => a.name), asLoaded };
}, opt('view', 'match'));
console.log(JSON.stringify(loaded.asLoaded));
console.log(`${files.length} files: ${loaded.rows} rows (page step ${loaded.step}), ${loaded.persons} units, ${loaded.sessions} sessions, ${loaded.range.map((x) => x.toFixed(0)).join('-')} s, loaded in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
if (!has('no-level')) await page.waitForFunction(() => globalThis.__3dheat_engine.live.levelBytes > 0, null, { timeout: 90_000 }).catch(() => console.log('no level came by itself'));
if (opt('set')) {
  await page.evaluate(async (set) => {
    const h = globalThis.__3dheat;
    if (set.team) h.useStore.getState().patchTeam(set.team);
    if (set.replay) (await h.modules['state/replayStore']()).useReplayStore.setState(set.replay);
    if (set.level) h.useStore.getState().patchLevel?.(set.level);
  }, JSON.parse(opt('set')));
}
if (opt('follow')) {
  await page.evaluate(async (re) => {
    const h = globalThis.__3dheat;
    const d = h.useStore.getState().dataset;
    const p = d.personLabels.findIndex((l) => new RegExp(re).test(l));
    if (p >= 0) (await h.modules['state/replayStore']()).useReplayStore.getState().followTo(p);
  }, opt('follow'));
}

// The figure overlay is a dataset of its own, built after the mode is on (43 matches: a minute): wait for it, then until the
// store keeps one for three seconds.
if (opt('view') === 'overlay')
  await page.waitForFunction(() => globalThis.__3dheat.useStore.getState().dataset.sessionId == null, null, { timeout: 180_000 }).catch(() => console.log('  the overlay was not built'));
await page.evaluate(async () => {
  let was = null;
  for (let since = performance.now(); performance.now() - since < 3000; ) {
    const d = globalThis.__3dheat.useStore.getState().dataset;
    if (d !== was || globalThis.__3dheat_engine.renderer?.dataPending) since = performance.now();
    was = d;
    await new Promise((r) => setTimeout(r, 100));
  }
});

// What the data holds, and where the camera goes.
const at = opt('at', '60').split(',').map(Number);
// A crowd's figures are placed by the graphics card, from tracks made ready in the background: none is drawn before they are.
await page.evaluate((t) => globalThis.__3dheat.useStore.getState().seek(t), at[0]);
if (opt('view') === 'overlay' && opt('gputracks') !== '0') {
  const since = Date.now();
  await page.waitForFunction(() => !!globalThis.__3dheat_engine.gpuTracksParams?.store?.events, null, { timeout: 150_000, polling: 250 }).catch(() => {});
  console.log(`  units ready after ${((Date.now() - since) / 1000).toFixed(0)} s`);
}
const camFile = opt('cam');
const kept = camFile && existsSync(camFile) ? JSON.parse(readFileSync(camFile, 'utf8')) : null;
const shots = [];
const phases = (opt('phases') ?? '').split(',');
const plays = [];
await page.evaluate((events) => {
  const h = globalThis.__3dheat;
  const d = h.useStore.getState().dataset;
  const ev = d.attrs.find((a) => a.kind === 'category' && /^events?$/i.test(a.name));
  const re = new RegExp(`^(${events})$`, 'i');
  const is = ev ? ev.categories.map((c) => re.test(c.trim())) : [];
  const mark = d.attrs.find((a) => a.name === 'markKind');
  const rows = [];
  for (let r = 0; ev && r < d.count; r++) if (is[ev.data[r]] && !(mark && mark.categories[mark.data[r]])) rows.push(r);
  rows.sort((a, b) => d.time[a] - d.time[b]);
  // An overlay's matches are a column of its own.
  const own = d.attrs.find((a) => a.name === 'session' && a.kind === 'category');
  const ids = d.sessionId ?? own?.data ?? null;
  const seen = new Set();
  const once = rows.filter((r) => {
    const k = `${ids ? ids[r] : 0}|${d.time[r]}|${d.px[r]}|${d.py[r]}|${d.pz[r]}`;
    return !seen.has(k) && seen.add(k);
  });
  globalThis.__burst = { d, rows, once };
}, opt('events', 'impact|impacts|explosion|explode|exploded|detonation|detonate|flak|splash|effect_start'));
const perSecond = await page.evaluate(() => {
  const { d, rows, once } = globalThis.__burst;
  const n = Math.ceil(d.timeRange[1] - d.timeRange[0]) + 1;
  const out = { rows: new Array(n).fill(0), distinct: new Array(n).fill(0) };
  for (const r of rows) out.rows[Math.floor(d.time[r] - d.timeRange[0])]++;
  for (const r of once) out.distinct[Math.floor(d.time[r] - d.timeRange[0])]++;
  return { ...out, total: rows.length, once: once.length };
});
console.log(`burst rows ${perSecond.total}, distinct ${perSecond.once}`);
const pick = () =>
  page.evaluate(async (t) => {
    const h = globalThis.__3dheat;
    const { d, once } = globalThis.__burst;
    const ids = d.sessionId ?? d.attrs.find((a) => a.name === 'session' && a.kind === 'category')?.data;
    const n = new Map();
    for (const r of once) if (Math.abs(d.time[r] - t) < 2) n.set(ids[r], (n.get(ids[r]) ?? 0) + 1);
    const g = [...n].sort((a, b) => b[1] - a[1])[0]?.[0];
    const here = new Set();
    for (let r = 0; r < d.count; r++) if (ids[r] === g && Math.abs(d.time[r] - t) < 0.5) here.add(d.personId[r]);
    const { unitsOf } = await h.modules['ui/replay/units']();
    for (const [key, u] of unitsOf(d).byKey) if (u.persons.some((p) => here.has(p))) {
      (await h.modules['state/replayStore']()).useReplayStore.getState().select(key);
      break;
    }
  }, at[0]);
if (has('pick')) await pick();

/** The live units and those of them without a model (a stand-in is drawn), by type; how far the model worker is. */
const models = () =>
  page.evaluate(async () => {
    const e = globalThis.__3dheat_engine;
    const s = e.gpuTracksParams?.store;
    const kinds = (await globalThis.__3dheat.modules['render/gpuTracks/store']?.())?.kindModelsState();
    const mem = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null;
    if (!s) return { ready: false, kinds, mem };
    const t = e.live.playhead ?? e.playhead;
    const f = new Float32Array(s.trackData.buffer, s.trackData.byteOffset, s.trackData.length);
    const type = s.dataset.attrs.find((a) => a.kind === 'category' && /^(vehicle|unittype|unit type)$/i.test(a.name));
    const names = {};
    let live = 0, bare = 0;
    for (let i = 0; i < s.tracks; i++) {
      const o = i * 16;
      if (f[o + 12] > t || f[o + 12] + f[o + 13] * 65535 < t) continue;
      live++;
      if (s.trackData[o + 3]) continue;
      bare++;
      const row = s.keyRow ? s.keyRow[s.trackData[o]] : -1;
      const n = row >= 0 && type ? type.categories[type.data[row]] : '?';
      names[n] = (names[n] ?? 0) + 1;
    }
    return { ready: true, live, bare, meshes: s.meshes.length, kinds, mem, names: Object.fromEntries(Object.entries(names).sort((a, b) => b[1] - a[1]).slice(0, 25)) };
  });

/** The view as a picture; the app's own viewport is no part of its page's screenshot. */
async function picture(path) {
  if (!app) return page.screenshot({ path });
  const url = await page.evaluate(async () => {
    const f = await globalThis.__3dheat_engine.captureFrame();
    const c = Object.assign(document.createElement('canvas'), { width: f.width, height: f.height });
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(f.rgba), f.width, f.height), 0, 0);
    return c.toDataURL('image/png');
  });
  writeFileSync(path, Buffer.from(url.split(',')[1], 'base64'));
}

/** The balls drawn this frame: the CPU layer's bursts, or the GPU events under way. */
const count = () =>
  page.evaluate(() => {
    const e = globalThis.__3dheat_engine;
    const { d, once, rows } = globalThis.__burst;
    const t = e.live.playhead ?? e.playhead;
    const [w, hh] = e.viewSize();
    let live = 0, liveRows = 0, seen = 0;
    for (const r of rows) if (d.time[r] <= t && d.time[r] > t - 0.9) liveRows++;
    for (const r of once) {
      if (!(d.time[r] <= t && d.time[r] > t - 0.9)) continue;
      live++;
      const p = e.project(d.px[r], d.py[r], d.pz[r]);
      if (p && p.x >= 0 && p.y >= 0 && p.x <= w && p.y <= hh) seen++;
    }
    // What the engine draws of them: the events under way in the GPU's buffer of the match shown, or the page layer's.
    const store = e.gpuTracksParams?.store;
    let bursts = null, burstsInView = 0;
    if (store?.events) {
      const v = store.events;
      const scope = e.gpuTracksParams.effectScope ?? -1;
      bursts = 0;
      for (let i = 0; i < v.count; i++) {
        const o = i * 12;
        const s = v.data;
        if (s[o + 8] < 8.5 || s[o + 3] > t || s[o + 3] + s[o + 7] < t || scope === -2 || (scope >= 0 && s[o + 10] !== scope)) continue;
        bursts++;
        const p = e.project(s[o], s[o + 1], s[o + 2]);
        if (p && p.x >= 0 && p.y >= 0 && p.x <= w && p.y <= hh) burstsInView++;
      }
    }
    return { t, bursts, burstsInView, liveRows, live, inView: seen, gpu: !!e.gpuTracksParams, balls: e.weaponBalls?.total ?? 0, drawn: e.weapons?.drawn ?? 0, shown: e.effectsShown ?? null };
  });

// How long units stay without their model after a load: every ten seconds, until nothing has changed for a while.
if (opt('phases'))
  for (let i = 0, same = 0, was = ''; i < 18 && same < 4; i++) {
    const m = await models();
    console.log(`  models after ${((Date.now() - t0) / 1000).toFixed(0)} s: ${JSON.stringify({ ...m, names: undefined })}`);
    const now = `${m.bare}|${m.kinds?.back}`;
    same = m.ready && now === was ? same + 1 : 0;
    was = now;
    await sleep(10_000);
  }
for (const phase of phases) {
  if (phase === 'default') await page.evaluate(() => globalThis.__3dheat.useStore.getState().patchTeam({ effects: 'auto' }));
  if (phase === 'all') await page.evaluate(() => globalThis.__3dheat.useStore.getState().patchTeam({ effects: 'all' }));
  if (phase === 'pick') {
    await page.evaluate(() => globalThis.__3dheat.useStore.getState().patchTeam({ effects: 'auto' }));
    await pick();
  }
  const tag = phase ? `-${phase}` : '';
  if (phase) console.log(` ${phase}`);
  for (const t of at) {
    const cam = await page.evaluate(
      async ([t, kept, focus, dist, yaw, pitch, follow]) => {
        const h = globalThis.__3dheat;
        const e = globalThis.__3dheat_engine;
        const raf = () => new Promise((r) => requestAnimationFrame(r));
        const { d, once } = globalThis.__burst;
        const st = h.useStore.getState();
        st.seek(t);
        st.patchTimeline({ playing: false });
        for (let i = 0; i < 30; i++) await raf();
        if (follow) return null;
        if (kept) {
          e.camera.setOrientationDegrees(kept.yaw, kept.pitch);
          e.camera.position.set(...kept.pos);
          e.camera.moved = true;
          return kept;
        }
        const near = once.filter((r) => Math.abs(d.time[r] - t) < 3);
        let c;
        const med = (a) => a.sort((x, y) => x - y)[a.length >> 1];
        if (focus === 'burst' && near.length) {
          // The burst with the most others about it.
          let best = -1;
          for (const r of near) {
            const n = near.filter((q) => Math.hypot(d.px[q] - d.px[r], d.pz[q] - d.pz[r]) < dist / 2).length;
            if (n > best) {
              best = n;
              c = [d.px[r], d.py[r], d.pz[r]];
            }
          }
        } else {
          const x = [], y = [], z = [];
          for (let r = 0; r < d.count; r += Math.max(1, Math.floor(d.count / 40000))) {
            x.push(d.px[r]);
            y.push(d.py[r]);
            z.push(d.pz[r]);
          }
          c = [med(x), med(y), med(z)];
        }
        e.camera.setOrientationDegrees(yaw, pitch);
        const f = e.camera.forward(e.camera.position.clone());
        const pos = [c[0] - f.x * dist, c[1] - f.y * dist, c[2] - f.z * dist];
        e.camera.position.set(...pos);
        e.camera.moved = true;
        return { yaw, pitch, pos };
      },
      [t, kept?.[t] ?? null, opt('focus', 'units'), Number(opt('dist', '400')), Number(opt('yaw', '40')), Number(opt('pitch', '-25')), opt('follow')],
    );
    if (cam) shots.push([t, cam]);
    await sleep(Number(opt('settle', '4000')));
    const c = await count();
    await picture(join(OUT, `${NAME}${tag}-${t}s.png`));
    console.log(`  ${t} s: ${JSON.stringify(c)}`);
    if (opt('phases')) console.log(`    models: ${JSON.stringify(await models())}`);
  }
  if (camFile && !kept) writeFileSync(camFile, JSON.stringify(Object.fromEntries(shots)));

  const seconds = Number(opt('play', '0'));
  for (let run = 0; seconds > 0 && run < Number(opt('runs', '1')); run++) {
    await page.evaluate((t) => {
      const st = globalThis.__3dheat.useStore.getState();
      st.seek(t);
      st.patchTimeline({ playing: true, speed: 1 });
    }, at[0]);
    const play = await page.evaluate(async (seconds) => {
      const e = globalThis.__3dheat_engine;
      const raf = () => new Promise((r) => requestAnimationFrame(r));
      for (const t1 = performance.now(); performance.now() - t1 < 4000; ) await raf();
      const gaps = [];
      const work = [];
      let last = performance.now();
      for (const t1 = last; performance.now() - t1 < seconds * 1000; ) {
        await raf();
        const now = performance.now();
        gaps.push(now - last);
        last = now;
        if (e.live.frameMs !== undefined) work.push(e.live.frameMs);
      }
      globalThis.__3dheat.useStore.getState().patchTimeline({ playing: false });
      const q = (a, p) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))];
      return { frames: gaps.length, p50: q(gaps, 0.5), p99: q(gaps, 0.99), max: q(gaps, 1), work50: work.length ? q(work, 0.5) : null, work99: work.length ? q(work, 0.99) : null };
    }, seconds);
    plays.push({ phase, ...play });
    console.log(`  play: ${JSON.stringify(play)}`);
  }
}
if (opt('eval')) console.log(JSON.stringify(await page.evaluate(opt('eval')).catch((e) => String(e).slice(0, 300))));
writeFileSync(join(OUT, `${NAME}.json`), JSON.stringify({ loaded, perSecond, plays, errors }));
for (const m of [...new Set(errors)].slice(0, 12)) console.log(`  error: ${m}`);
await browser?.close();
await app?.close();
server?.kill();
process.exit(0);
