/**
 * Aim and shells of a World of Warships replay in a real browser: loads a converted replay (heat3d-wows with `salvo`
 * rows), picks the recording player's ship, goes to one of its volleys and checks
 *  - the volleys are read (`salvo/volleys.ts`) with their shells and ends;
 *  - the view draws the volley (aim cross, ellipse, target, shells: lines on the trail buffer) for the selected ship;
 *  - after the shells land, each shell's end has its line from the aim point, coloured by short / over / beside / hit
 *    (`salvo/aimLines.ts`), and where the aim was off the correction arrow carries its words over the view;
 *  - the card's "Aim & shells" button opens the panel with a verdict, the picture from the guns, the legend and the
 *    "volleys kept" choice;
 *  - building the lines for every ship at a busy moment costs under 1 ms (median of 200 builds; with the last 10
 *    volleys of each kept, under 3 ms), and playing with every ship's volleys shown (1 and 10 kept) keeps frames as
 *    smooth as without them (p99 within a frame, max within two).
 * The browser's memory is watched every 10 s: over 10 GB it is closed and the probe fails.
 * A War Thunder replay (heat3d-wt-replay with `salvo` rows: one shell a shot, judged in the upright plane) is
 * checked the same way, with each shot's end instead of its shells and the target's box instead of the ellipse.
 * Exit code 1 on a failed check. Pictures (they show the replay: keep them local) in SHOTS or H:/temp/aim-shells/shots.
 *
 *   node tools/probe-wows-salvos.mjs <replay.parquet> [port=5397] [backend=webgl2]   (SOFTWARE=1: the software adapter;
 *   AT=<seconds>: the recording player's volley fired nearest that time instead of its biggest)
 */
import { chromium } from './browser-guard.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const file = process.argv[2];
const PORT = Number(process.argv[3] ?? 5397);
const BACKEND = process.argv[4] ?? 'webgl2';
if (!file) throw new Error('a converted replay (.parquet) is needed');
const OUT = process.env.SHOTS ?? 'H:/temp/aim-shells/shots';
mkdirSync(OUT, { recursive: true });

const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('dev server did not start')), 120_000);
  server.stdout.on('data', (b) => {
    if (/Local/.test(String(b).replace(/\x1b\[[0-9;]*m/g, ''))) {
      clearTimeout(t);
      res();
    }
  });
  server.on('exit', (c) => rej(new Error(`dev server exited ${c}`)));
});

const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

// On the graphics card unless SOFTWARE=1 (the software adapter: slow frames whatever is drawn).
const SOFTWARE = process.env.SOFTWARE === '1';
const gpuArgs =
  BACKEND === 'webgpu'
    ? ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', ...(SOFTWARE ? ['--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan', '--disable-vulkan-surface'] : ['--enable-gpu', '--use-angle=d3d11'])]
    : SOFTWARE
      ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
      : ['--use-angle=d3d11', '--ignore-gpu-blocklist'];
// WebGPU on the graphics card needs the full browser's headless mode, not the headless shell (as tools/check-visual.mjs).
const browser = await chromium.launch({ ...(BACKEND === 'webgpu' && !SOFTWARE ? { channel: 'chromium' } : {}), args: [...gpuArgs, '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND'] });
// The browser's memory, every 10 s (Playwright's own browser processes, never the user's): closed over 10 GB.
// (A launched browser has no process handle to find its profile by, so by name and Playwright's folder.)
let tooBig = 0;
const watch = setInterval(() => {
  const ps = spawn('powershell.exe', ['-NoProfile', '-Command', "(Get-Process chrome-headless-shell,chrome -ErrorAction SilentlyContinue | Where-Object { $_.Path -match 'ms-playwright' } | Measure-Object PrivateMemorySize64 -Sum).Sum"], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  let out = '';
  ps.stdout.on('data', (b) => (out += b));
  ps.on('exit', () => {
    const gb = Number(out.trim()) / 1e9;
    if (gb > 10 && !tooBig) {
      tooBig = gb;
      console.log(`FAIL the browser took ${gb.toFixed(1)} GB: closed`);
      failures.push('browser memory');
      browser.close().catch(() => {});
    }
  });
}, 10_000);
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // A cold dev server on a busy PC takes longer than Playwright's 30 s default for the first page.
  await page.goto(`http://127.0.0.1:${PORT}/?backend=${BACKEND}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none'), null, { timeout: 180_000 });
  const adapter = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
    return { backend: globalThis.__3dheat_engine.live.backend, gl: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : '?' };
  });
  console.log(`adapter: ${JSON.stringify(adapter)}`);
  await page.evaluate(() => {
    const i = document.createElement('input');
    i.type = 'file';
    i.id = 'probe-files';
    i.style.display = 'none';
    document.body.appendChild(i);
  });
  await page.setInputFiles('#probe-files', [file]);
  const AT = Number(process.env.AT ?? NaN);
  const picked = await page.evaluate(async (AT) => {
    const { loader } = await import('/src/data/loader.ts');
    const { autoMap } = await import('/src/data/automap.ts');
    const H = globalThis.__3dheat;
    const files = [...document.getElementById('probe-files').files];
    const preview = await loader.preview(files[0]);
    const mapping = autoMap({ columns: preview.columns, rows: preview.rows, numeric: preview.numeric, logicalTypes: preview.logicalTypes, hints: preview.hints, constant: preview.constant, fileCount: 1 });
    const size = await loader.measure(files);
    const ds = await loader.ingest(files, mapping, preview.columns, 'probe', 1, size.rows, () => {}, { threads: 2, ram: H.useStore.getState().budgets.ram });
    const { prepareUnits, unitsOf } = await import('/src/ui/replay/units.ts');
    await prepareUnits(ds);
    H.useStore.getState().setDataset(ds);
    const st = H.useStore.getState();
    st.setMode('team');
    st.patchTeam({ figures: true });
    const { volleysOf } = await import('/src/salvo/volleys.ts');
    const { isUpright } = await import('/src/salvo/verdict.ts');
    // The store's own copy: a match of rounds is put on the rounds' clock there (CS2), and the page draws from it.
    const sd = H.useStore.getState().dataset;
    const log = volleysOf(sd);
    // The recording player's volley with the most shells that has a target and a known result.
    const own = log.volleys.filter((v) => v.own && v.target && Number.isFinite(v.hits));
    const v = (Number.isFinite(AT) ? own.sort((a, b) => Math.abs(a.time - AT) - Math.abs(b.time - AT)) : own.sort((a, b) => b.shells - a.shells))[0] ?? log.volleys.find((x) => x.target);
    await prepareUnits(sd);
    const index = unitsOf(sd);
    const unit = index.units[index.personUnit[v.person]];
    const rs = (await H.modules['state/replayStore']()).useReplayStore;
    rs.getState().setAids({ salvos: 'selected' });
    rs.setState({ selected: unit.key });
    const land = v.time + (Number.isFinite(v.seconds) ? v.seconds : 8);
    st.seek(land + 1.5);
    st.patchTimeline({ mode: 'play', window: 'cumulative', playing: false });
    const e = globalThis.__3dheat_engine;
    const upright = isUpright(v);
    const span = upright ? Math.max(v.distance * 0.7, 60) : Math.max(v.ellipseAlong, v.ellipseSide) * 2.5;
    e.frameAround(v.aim[0], v.aim[1], v.aim[2], span);
    return {
      volleys: log.volleys.length,
      withShells: log.volleys.filter((x) => x.shellH.length === x.shells).length,
      withEnds: log.volleys.filter((x) => x.ends.length).length,
      targeted: log.volleys.filter((x) => x.target).length,
      targetedEnds: log.volleys.filter((x) => x.target && x.ends.length).length,
      unit: unit.key,
      shells: v.shells,
      time: v.time,
      land,
      aim: v.aim,
      span,
      upright,
    };
  }, AT);
  console.log(JSON.stringify({ ...picked, unit: undefined }));
  check(picked.volleys > 0, `volleys read: ${picked.volleys}`);
  if (picked.upright) check(picked.targetedEnds / picked.targeted > 0.95, `each shot at a target has its end (${picked.targetedEnds} of ${picked.targeted})`);
  else check(picked.withShells / picked.volleys > 0.95, `each volley's shells found (${picked.withShells} of ${picked.volleys})`);
  check(picked.withEnds > 0, `volleys with ends: ${picked.withEnds}`);
  await page.waitForTimeout(3000);
  const drawn = await page.evaluate(async ({ land, unit, time }) => {
    const e = globalThis.__3dheat_engine;
    const H = globalThis.__3dheat;
    const store = (await H.modules['state/replayStore']()).useReplayStore;
    const d = H.useStore.getState().dataset;
    // A match of rounds (CS2) is put on the rounds' clock once the view is up, a new dataset with its own times and
    // persons: a volley picked again there by the same rule.
    const { volleysOf } = await import('/src/salvo/volleys.ts');
    const { prepareUnits, unitsOf } = await import('/src/ui/replay/units.ts');
    const all = volleysOf(d).volleys;
    if (!all.some((v) => v.time === time && v.target)) {
      const own = all.filter((v) => v.own && v.target && Number.isFinite(v.hits));
      const v = own.sort((a, b) => b.shells - a.shells)[0] ?? all.find((x) => x.target);
      await prepareUnits(d);
      const ix = unitsOf(d);
      unit = ix.units[ix.personUnit[v.person]].key;
      land = v.time + (Number.isFinite(v.seconds) ? v.seconds : 8);
    }
    if (store.getState().selected !== unit) store.setState({ selected: unit });
    // The load may set the playhead back once the view is up (later on a slower start): the volley's moment again.
    if (Math.abs(H.useStore.getState().timeline.playhead - (land + 1.5)) > 0.5) {
      H.useStore.getState().seek(land + 1.5);
      await new Promise((r) => setTimeout(r, 500));
    }
    const t = H.useStore.getState().timeline.playhead;
    const before = e.salvos.build(d, t, 'off', null, 0);
    // The page's unit index is worked out in steps (`unitsSoon`): until it is there, no ship is "selected".
    let sel = null;
    for (let i = 0; i < 150 && !sel; i++) {
      sel = e.salvos.build(d, t, 'selected', null, 0);
      if (!sel) await new Promise((r) => setTimeout(r, 100));
    }
    const rs = (await H.modules['state/replayStore']()).useReplayStore.getState();
    return { off: before ? before.count : 0, selected: sel ? sel.count : 0, why: { t, sel: rs.selected, aid: rs.aids.salvos, follow: rs.follow } };
  }, { land: picked.land, unit: picked.unit, time: picked.time });
  console.log(JSON.stringify(drawn.why));
  check(drawn.off === 0, 'nothing drawn with the aid off');
  check(drawn.selected >= 2 * (picked.upright ? 7 : 48 * 2 + 2), `the volley drawn for the selected unit: ${drawn.selected / 2} lines`);
  await page.screenshot({ path: join(OUT, `salvo-view-${BACKEND}.png`) });
  // The aim lines: each end called against the target, and the correction's words over the view where it was off.
  const lines = await page.evaluate(async () => {
    const e = globalThis.__3dheat_engine;
    const H = globalThis.__3dheat;
    const d = H.useStore.getState().dataset;
    const { volleysOf } = await import('/src/salvo/volleys.ts');
    const { aimEnds, aimFix } = await import('/src/salvo/aimLines.ts');
    const scale = d.axes?.scale || 1;
    const kinds = {};
    let fixes = 0;
    let recorded = 0;
    const vs = volleysOf(d).volleys.filter((v) => v.target);
    for (const v of vs) {
      for (const x of aimEnds(v, scale)) {
        kinds[x.kind] = (kinds[x.kind] ?? 0) + 1;
        recorded += x.recorded ? 1 : 0;
      }
      if (aimFix(v, scale)) fixes++;
    }
    await new Promise((r) => setTimeout(r, 600));
    const words = [...document.querySelectorAll('.salvo-fix')].filter((x) => x.style.display !== 'none').map((x) => x.textContent);
    return { kinds, recorded, fixes, volleys: vs.length, labels: e.salvos.labels.length, words };
  });
  console.log(JSON.stringify(lines));
  check(Object.keys(lines.kinds).filter((k) => k !== 'free').length >= 3, `shell ends called: ${JSON.stringify(lines.kinds)} (${lines.recorded} recorded)`);
  check(lines.fixes > 0, `corrections worked out for ${lines.fixes} of ${lines.volleys} volleys at a target`);
  check(lines.labels === lines.words.length, `every correction arrow drawn has its words (${lines.labels} arrows, ${lines.words.length} words: ${JSON.stringify(lines.words.slice(0, 2))})`);

  // The card's button opens the panel.
  const button = page.getByRole('button', { name: /Aim & shells/ }).first();
  const hasButton = (await button.count()) > 0;
  check(hasButton, 'the unit card has an "Aim & shells" button');
  if (hasButton) await button.click();
  else await page.evaluate(async (k) => (await import('/src/ui/salvo/SalvoPanel.tsx')).useSalvoUi.getState().open(k), picked.unit);
  await page.waitForTimeout(1500);
  const panel = await page.evaluate(() => {
    const w = document.querySelector('.salvo-window');
    return w
      ? { say: w.querySelector('.salvo-say')?.textContent ?? '', board: !!w.querySelector('.salvo-board ellipse'), target: !!w.querySelector('.salvo-board rect.target'), shells: w.querySelectorAll('.salvo-board .shell').length, rows: w.querySelectorAll('.salvo-row').length, legend: w.querySelectorAll('.salvo-legend-kind').length, keep: !!w.querySelector('.salvo-keep select') }
      : null;
  });
  check(!!panel && panel.say.length > 10, `the panel says a verdict: "${panel?.say ?? ''}"`);
  if (picked.upright) check(!!panel && panel.target, 'the picture from the gun: the target and where the shell passed');
  else check(!!panel && panel.board && panel.shells > 0, `the picture from the guns: ellipse and ${panel?.shells ?? 0} shells`);
  check(!!panel && panel.legend >= 5 && panel.keep, `the legend (${panel?.legend ?? 0} colours) and the "kept in the view" choice`);
  await page.screenshot({ path: join(OUT, `salvo-panel-${BACKEND}.png`) });
  await page.getByRole('button', { name: 'Summary' }).first().click().catch(() => {});
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(OUT, `salvo-summary-${BACKEND}.png`) });

  // Cost: every ship's volleys at the busiest moment, and frames while playing with all shown.
  const cost = await page.evaluate(async () => {
    const e = globalThis.__3dheat_engine;
    const H = globalThis.__3dheat;
    const d = H.useStore.getState().dataset;
    const { volleysOf } = await import('/src/salvo/volleys.ts');
    const { volleysAt } = await import('/src/render/salvoLines.ts');
    const vs = volleysOf(d).volleys;
    let best = vs[0].time;
    let most = 0;
    for (let i = 0; i < vs.length; i += 5) {
      const n = volleysAt(vs, vs[i].time + 5).length;
      if (n > most) [most, best] = [n, vs[i].time + 5];
    }
    const times = [];
    let lines = 0;
    for (let i = 0; i < 200; i++) {
      const a = performance.now();
      const r = e.salvos.build(d, best, 'all', null, 0);
      times.push(performance.now() - a);
      lines = r ? r.count / 2 : 0;
    }
    times.sort((a, b) => a - b);
    // The last 10 volleys of each ship kept.
    const rs = (await H.modules['state/replayStore']()).useReplayStore;
    rs.getState().setAids({ salvoKeep: 10 });
    const t10 = [];
    let lines10 = 0;
    for (let i = 0; i < 100; i++) {
      const a = performance.now();
      const r = e.salvos.build(d, best, 'all', null, 0);
      t10.push(performance.now() - a);
      lines10 = r ? r.count / 2 : 0;
    }
    rs.getState().setAids({ salvoKeep: 1 });
    t10.sort((a, b) => a - b);
    return { most, lines, median: times[100], p99: times[197], at: best, lines10, median10: t10[50] };
  });
  console.log(JSON.stringify(cost));
  check(cost.median < 1, `build for every ship (${cost.most} volleys, ${cost.lines} lines): ${cost.median.toFixed(3)} ms median, ${cost.p99.toFixed(3)} ms p99`);
  check(cost.median10 < 3, `build for every ship with 10 volleys kept (${cost.lines10} lines): ${cost.median10.toFixed(3)} ms median`);
  // The same 6 s played twice from the same moment, the whole match in view: without the volleys, then with every
  // ship's. Judged against each other (the software adapter's frames are slow whatever is drawn).
  const play = (scope, keep = 1) =>
    page.evaluate(
      async ({ at, scope, keep }) => {
        const H = globalThis.__3dheat;
        const rs = (await H.modules['state/replayStore']()).useReplayStore;
        rs.getState().setAids({ salvos: scope, salvoKeep: keep });
        globalThis.__3dheat_engine.frameDataset(false);
        const st = H.useStore.getState();
        st.seek(at - 10);
        await new Promise((r) => setTimeout(r, 500));
        st.patchTimeline({ playing: true, speed: 4 });
        const gaps = [];
        let last = performance.now();
        await new Promise((res) => {
          const end = last + 6000;
          const tick = (now) => {
            gaps.push(now - last);
            last = now;
            if (now < end) requestAnimationFrame(tick);
            else res();
          };
          requestAnimationFrame(tick);
        });
        st.patchTimeline({ playing: false });
        st.seek(at);
        return gaps;
      },
      { at: cost.at, scope, keep },
    );
  // The first play after a load warms up (half a second once, with or without the volleys): not counted. Then
  // ROUNDS rounds of the three in turn, their frames pooled per kind: a missed refresh or two now and then on a busy
  // PC moves one 6 s run's p99 by a whole frame, the pooled one hardly.
  await play('off');
  const ROUNDS = Math.max(1, Number(process.env.ROUNDS ?? 3));
  const pool = { off: [], all: [], all10: [] };
  const rounds = [];
  const stat = (g) => {
    const s = [...g].sort((a, b) => a - b);
    return { n: s.length, p50: s[s.length >> 1], p99: s[Math.floor(s.length * 0.99)], max: s[s.length - 1] };
  };
  for (let i = 0; i < ROUNDS; i++) {
    const o = await play('off');
    const a = await play('all');
    const a10 = await play('all', 10);
    pool.off.push(...o);
    pool.all.push(...a);
    pool.all10.push(...a10);
    rounds.push({ off: stat(o).p99, all: stat(a).p99, all10: stat(a10).p99 });
  }
  const base = stat(pool.off);
  const frames = stat(pool.all);
  const frames10 = stat(pool.all10);
  console.log(JSON.stringify({ off: base, all: frames, all10: frames10, rounds }));
  const say = (f) => `p50 ${f.p50.toFixed(1)} ms, p99 ${f.p99.toFixed(1)} ms, max ${f.max.toFixed(1)} ms, ${f.n} frames`;
  check(frames.p99 <= base.p99 + 17 && frames.max <= base.max + 34, `frames with every ship's volleys (${say(frames)}) against none (${say(base)})`);
  check(frames10.p99 <= base.p99 + 17 && frames10.max <= base.max + 34, `frames with every ship's last 10 volleys (${say(frames10)})`);
  console.log(`  rounds' p99 (off / all / all 10): ${rounds.map((r) => `${r.off.toFixed(1)} / ${r.all.toFixed(1)} / ${r.all10.toFixed(1)}`).join(', ')}`);
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(OUT, `salvo-all-${BACKEND}.png`) });
  check(!errors.length, `no page errors${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
} finally {
  if (watch) clearInterval(watch);
  await browser.close().catch(() => {});
  server.kill();
}
process.exit(failures.length ? 1 : 0);
