/**
 * Team sides (`src/data/teamSides.ts`) on a load the core built: the page lines up each match's teams
 * by their side of the map, and the chunks the core packs must carry those groups too (`SetTeamMap`,
 * `ReadChunk.team_map`, the native viewport's `viewport_dataset` team map), or half the matches draw
 * in the other side's colour. A synthetic file of matches whose two teams start on either side, match
 * by match, loaded built by the page (`heat3d.nativeBuild` off) and by the core, on each backend; the
 * heat field and the picture compared for:
 *
 *   teams       heat-teams: every side its own hue
 *   difference  heat-difference split by teams: side 1 against side 2
 *   raw         heat-simple filtered on `teamRaw` (the data's own team), a category filter on core chunks
 *   mapside     (the mapside file) heat-simple filtered on `mapSide` 1, a range filter on core chunks
 *
 * Files: `plain` (team sides by spawn only) and `mapside`: the converters' `mapSide` / `mapSideFrom`
 * columns (docs/map-side.md) in a third of the matches by spawn, a third declared against the spawns
 * (the columns win) and a third without (the page's own rule). On the mapside file each load must also
 * number every row of a side column by it (`off`: rows numbered otherwise, gate 0).
 *
 * Gate (core vs page, same backend): field L1 within 1 %, picture mean <= 1/255. `--before 1` also
 * runs the core load with the map off (`heat3d.coreTeamMap` off): what the app drew before.
 *
 *   node native/tools/probe-team-sides.mjs [--backends webgpu,native] [--files plain,mapside] [--matches 200]
 *        [--before 1] [--page-rows N] [--out <folder>] [--exe ...] [--port 9453]
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from '../../tools/browser-guard.mjs';
import { ParquetWriter, fileWriter } from 'hyparquet-writer';
import { ownAppEnv, RELAY_OFF } from '../../tools/own-app-env.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const target = process.env.CARGO_TARGET_DIR ?? resolve(import.meta.dirname, '..', 'target');
const exe = arg('exe', join(target, 'release', '3dheat-app.exe'));
const out = resolve(arg('out', join(process.env.TEMP ?? '.', 'heat3d-team-sides')));
const backends = String(arg('backends', 'webgpu,native')).split(',');
const variants = String(arg('files', 'plain,mapside')).split(',');
const M = Number(arg('matches', 200));
const before = arg('before', null) !== null;
// The page's row ceiling for the core's loads (`heat3d.nativePageRows`): below the file's rows the page copy is thinned.
const pageRows = Number(arg('page-rows', 0));
const PORT = Number(arg('port', 9453));
const UNITS = 10;
const S = 60;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(out, { recursive: true });

function makeFile(variant) {
  const mapside = variant === 'mapside';
  const file = join(out, `sides-${M}${mapside ? '-mapside' : ''}.parquet`);
  if (existsSync(file)) return file;
  let seed = 11;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  // Per match: which of the data's teams starts west.
  const west = Array.from({ length: M }, () => (rnd() < 0.5 ? 0 : 1));
  const units = [];
  for (let m = 0; m < M; m++)
    for (let t = 0; t < 2; t++)
      for (let u = 0; u < UNITS; u++) {
        const side = t === west[m] ? -1 : 1;
        // Each side keeps to its own half and wanders; a little more of it near its own end.
        units.push({ m, t, name: `m${m}-${t ? 'bravo' : 'alpha'}-${u}`, x: side * (1200 + 300 * rnd()), z: (rnd() - 0.5) * 1600, vx: -side * (5 + 10 * rnd()), vz: (rnd() - 0.5) * 8 });
      }
  const n = units.length * S;
  const x = new Float32Array(n), y = new Float32Array(n), z = new Float32Array(n), t = new Float64Array(n);
  const pl = new Array(n), tm = new Array(n), ma = new Array(n), ms = new Int32Array(n), mf = new Array(n);
  // The converter's columns, match by match: by spawn (the west team 1), declared (alpha 1), none.
  const sideOf = (m, team) => (m % 3 === 0 ? (team === west[m] ? 1 : 2) : m % 3 === 1 ? (team === 0 ? 1 : 2) : 0);
  const fromOf = (m) => ['spawn', 'declared', 'unknown'][m % 3];
  let i = 0;
  for (let k = 0; k < S; k++)
    for (const u of units) {
      x[i] = u.x + u.vx * k + 30 * Math.sin(k * 0.3 + u.z);
      y[i] = u.z + u.vz * k;
      z[i] = 0;
      t[i] = k;
      pl[i] = u.name;
      tm[i] = u.t ? 'bravo' : 'alpha';
      ma[i] = `match ${u.m}`;
      ms[i] = sideOf(u.m, u.t);
      mf[i] = fromOf(u.m);
      i++;
    }
  const w = new ParquetWriter({
    writer: fileWriter(file),
    schema: [
      { name: 'root', num_children: mapside ? 9 : 7 },
      ...['x', 'y', 'z'].map((name) => ({ name, type: 'FLOAT', repetition_type: 'REQUIRED' })),
      { name: 'time', type: 'DOUBLE', repetition_type: 'REQUIRED' },
      ...['player', 'team', 'match'].map((name) => ({ name, type: 'BYTE_ARRAY', converted_type: 'UTF8', repetition_type: 'REQUIRED' })),
      ...(mapside
        ? [
            { name: 'mapSide', type: 'INT32', repetition_type: 'REQUIRED' },
            { name: 'mapSideFrom', type: 'BYTE_ARRAY', converted_type: 'UTF8', repetition_type: 'REQUIRED' },
          ]
        : []),
    ],
    kvMetadata: [],
    statistics: true,
  });
  w.write({ columnData: [{ name: 'x', data: x }, { name: 'y', data: y }, { name: 'z', data: z }, { name: 'time', data: t }, { name: 'player', data: pl }, { name: 'team', data: tm }, { name: 'match', data: ma }, ...(mapside ? [{ name: 'mapSide', data: ms }, { name: 'mapSideFrom', data: mf }] : [])], rowGroupSize: n });
  w.finish();
  return file;
}

/** In the page: one load (page- or core-built), then each case's converged field and picture. */
async function loadInPage({ build, teamMapOff, key, mapside, pageRows }) {
  if (pageRows > 0) localStorage.setItem('heat3d.nativePageRows', String(pageRows));
  else localStorage.removeItem('heat3d.nativePageRows');
  if (build === 'page') localStorage.setItem('heat3d.nativeBuild', 'off');
  else localStorage.removeItem('heat3d.nativeBuild');
  if (teamMapOff) localStorage.setItem('heat3d.coreTeamMap', 'off');
  else localStorage.removeItem('heat3d.coreTeamMap');
  console.log('probe: start ' + build);
  const useStore = await globalThis.__heat3dNative.store();
  const eng = globalThis.__3dheat_engine;
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  const files = [...document.getElementById('__probe_files').files];
  const mapping = {
    x: 'x', y: 'y', z: 'z', time: 'time', personId: 'player', teamId: 'team', sessionId: 'match',
    ...(mapside ? { extra: ['mapSide', 'mapSideFrom'], extraNumeric: { mapSide: true, mapSideFrom: false } } : {}),
    axes: { up: 'z', flipX: false, flipY: false, flipZ: false, scale: 1 },
  };
  console.log('probe: loading ' + files.length);
  await globalThis.__heat3dNative.loadFiles(files, 1, mapping, true);
  console.log('probe: loaded');
  const st = () => useStore.getState();
  const d = st().dataset;
  const settle = async () => {
    const until = performance.now() + 60_000;
    for (let i = 0; i < 10 || (performance.now() < until && (eng.renderer.uploadsPending || eng.live.residentRows + eng.live.droppedRows < (d.native?.rows ?? d.count))); i++) await raf();
    for (let i = 0; i < 40; i++) {
      eng.invalidate?.(2);
      await raf();
    }
  };
  console.log('probe: settling');
  await settle();
  console.log('probe: settled');
  eng.camera.setOrientationDegrees(0, -89);
  eng.frameDataset(true, true);
  st().patchTimeline({ mode: 'all', playing: false });
  st().patchBudget({ adaptive: false, exact: true, heatScale: 1 });
  const raw = d.attrs.find((a) => a.name === 'teamRaw');
  // Rows of a side column (by spawn or declared) numbered otherwise than it says.
  let off = null;
  const side = d.attrs.find((a) => a.name === 'mapSide');
  const from = d.attrs.find((a) => a.name === 'mapSideFrom');
  if (mapside && side && from) {
    off = 0;
    const ok = (from.categories ?? []).map((c) => c === 'spawn' || c === 'declared');
    for (let r = 0; r < d.count; r++) if (ok[from.data[r]] && d.teamLabels[d.teamId[r]] !== String(side.data[r])) off++;
  }
  const got = { native: !!d.native, pageStep: d.native?.pageStep ?? null, lined: !!raw, teams: d.teamLabels, off, cases: {} };
  for (const c of mapside ? ['teams', 'difference', 'raw', 'mapside'] : ['teams', 'difference', 'raw']) {
    st().setFilters([]);
    if (c === 'teams') st().setMode('heat-teams');
    if (c === 'difference') {
      st().setSplit({ kind: 'teams' });
      st().setMode('heat-difference');
    }
    if (c === 'raw') {
      st().setMode('heat-simple');
      if (raw) st().setFilters([{ kind: 'categories', column: 'teamRaw', allowed: [0] }]);
    }
    if (c === 'mapside') {
      st().setMode('heat-simple');
      st().setFilters([{ kind: 'range', column: 'mapSide', min: 1, max: 1 }]);
    }
    console.log('probe: case ' + c);
    await settle();
    console.log('probe: reading ' + c);
    const f = await eng.renderer.readHeatField(0, true);
    console.log('probe: read ' + c + ' ' + (f ? f.length : 'none'));
    const cap = await eng.captureFrame();
    // Kept in the page (a load's fields and pictures are tens of megabytes): compared there.
    (globalThis.__probe ??= {})[key + '/' + c] = { field: f ? Float32Array.from(f) : null, picture: cap ? { width: cap.width, height: cap.height, rgba: cap.rgba } : null };
    got.cases[c] = true;
  }
  st().setFilters([]);
  st().setMode('heat-simple');
  localStorage.removeItem('heat3d.nativeBuild');
  localStorage.removeItem('heat3d.coreTeamMap');
  localStorage.removeItem('heat3d.nativePageRows');
  return got;
}

/** In the page: each case of load `b` against load `a` (`loadInPage`'s keys): field L1 and picture mean. */
function compareInPage({ a, b, cases }) {
  const l1 = (x, y) => {
    if (!x || !y || x.length !== y.length) return null;
    let d = 0, s = 0;
    for (let i = 0; i < x.length; i++) {
      d += Math.abs(x[i] - y[i]);
      s += Math.abs(x[i]);
    }
    return s > 0 ? d / s : d > 0 ? 1 : 0;
  };
  const pic = (x, y) => {
    if (!x || !y || x.width !== y.width) return null;
    let sum = 0;
    for (let i = 0; i < x.rgba.length; i += 4) sum += Math.max(Math.abs(x.rgba[i] - y.rgba[i]), Math.abs(x.rgba[i + 1] - y.rgba[i + 1]), Math.abs(x.rgba[i + 2] - y.rgba[i + 2]));
    return sum / (x.rgba.length / 4);
  };
  const P = globalThis.__probe;
  return Object.fromEntries(cases.map((c) => [c, { field: l1(P[a + '/' + c].field, P[b + '/' + c].field), picture: pic(P[a + '/' + c].picture, P[b + '/' + c].picture) }]));
}

const fileOf = Object.fromEntries(variants.map((v) => [v, makeFile(v)]));
let failed = false;
for (const backend of backends) {
  if (await fetch(`http://127.0.0.1:${PORT}/json/version`).then(() => true, () => false)) throw new Error(`port ${PORT} is taken (another app's DevTools): pass --port`);
  const profile = join(out, `webview2-${PORT}-${Date.now()}`);
  const app = spawn(exe, [], { env: { ...ownAppEnv(out), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${PORT}`, WEBVIEW2_USER_DATA_FOLDER: profile }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  app.stdout.on('data', (d) => (log += d));
  app.stderr.on('data', (d) => (log += d));
  let browser;
  const errors = [];
  try {
    for (const until = Date.now() + 120_000; !browser && Date.now() < until; ) {
      try {
        browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
      } catch {
        await sleep(200);
      }
    }
    let page;
    for (let i = 0; i < 300 && !page; i++) {
      page = browser.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost|127\.0\.0\.1/.test(p.url()));
      if (!page) await sleep(100);
    }
    errors.length = 0;
    page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning' || /^probe:/.test(m.text())) && !/powerPreference/.test(m.text()) && errors.push(m.text()));
    page.on('crash', () => errors.push('CRASH'));
    page.on('close', () => errors.push('CLOSED'));
    page.on('framenavigated', (f) => f === page.mainFrame() && errors.push('navigated ' + f.url()));
    await page.waitForFunction(() => !!globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none', null, { timeout: 60_000 });
    await page.evaluate((on) => localStorage.setItem('heat3d.nativeViewport', on ? 'on' : 'off'), backend === 'native');
    await page.reload();
    await page.waitForFunction((b) => !!globalThis.__heat3dNative && globalThis.__3dheat_engine?.live?.backend === b, backend, { timeout: 60_000 });
    // A fresh profile's service worker takes over and the page loads once more: wait it out.
    await sleep(5000);
    await page.waitForFunction((b) => !!globalThis.__heat3dNative && globalThis.__3dheat_engine?.live?.backend === b, backend, { timeout: 60_000 });
    // The input the file goes in; again whenever the page loaded anew (a fresh profile's service worker
    // takes over and reloads it once, at a moment of its own).
    let variant = variants[0];
    const prepare = async () => {
      await page.waitForFunction((b) => !!globalThis.__heat3dNative && globalThis.__3dheat_engine?.live?.backend === b, backend, { timeout: 60_000 });
      await page.evaluate(() => {
        document.getElementById('__probe_files')?.remove();
        const input = document.createElement('input');
        input.type = 'file';
        input.id = '__probe_files';
        input.style.display = 'none';
        document.body.appendChild(input);
      });
      const cdp = await page.context().newCDPSession(page);
      const { root } = await cdp.send('DOM.getDocument');
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#__probe_files' });
      await cdp.send('DOM.setFileInputFiles', { nodeId, files: [fileOf[variant]] });
    };
    const load = async (args) => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await page.evaluate(loadInPage, args);
        } catch (e) {
          if (attempt >= 2 || !/context was destroyed|navigation/i.test(String(e?.message))) throw e;
          await sleep(3000);
          await prepare();
        }
      }
    };
    for (variant of variants) {
      const mapside = variant === 'mapside';
      await prepare();
      const ref = await load({ build: 'page', teamMapOff: false, key: variant + '/page', mapside, pageRows });
      const runs = [['core', await load({ build: 'core', teamMapOff: false, key: variant + '/core', mapside, pageRows }), variant + '/core']];
      if (before) runs.push(['core, map off (before)', await load({ build: 'core', teamMapOff: true, key: variant + '/before', mapside, pageRows }), variant + '/before']);
      console.log(`${backend} ${variant}: page-built native=${ref.native} lined=${ref.lined} teams ${JSON.stringify(ref.teams)}${mapside ? ` off ${ref.off}` : ''}`);
      if (mapside && ref.off !== 0) failed = true;
      for (const [name, r, key] of runs) {
        const cmp = await page.evaluate(compareInPage, { a: variant + '/page', b: key, cases: Object.keys(ref.cases) });
        const gate = !name.includes('before');
        console.log(`  ${name}: native=${r.native} pageStep=${r.pageStep} lined=${r.lined}${mapside ? ` off ${r.off}` : ''}`);
        if (gate && mapside && r.off !== 0) failed = true;
        for (const c of Object.keys(ref.cases)) {
          const e = cmp[c].field;
          const p = cmp[c].picture;
          const ok = e !== null && e <= 0.01 && p !== null && p <= 1;
          if (gate && !ok) failed = true;
          console.log(`    ${c}: field L1 ${e === null ? 'n/a' : (e * 100).toFixed(3) + ' %'}, picture mean ${p === null ? 'n/a' : p.toFixed(2) + '/255'}${gate ? (ok ? '  ok' : '  FAIL') : ' (report)'}`);
        }
      }
      await page.evaluate(() => delete globalThis.__probe);
    }
    if (errors.length) console.log(`  page said: ${errors.slice(0, 4).join(' | ')}`);
  } catch (e) {
    console.error(`${backend}: ${e.message}\n${log.slice(-2000)}`);
    console.error(`  page said: ${errors.slice(-12).join(" | ")}`);
    failed = true;
  } finally {
    await browser?.close().catch(() => {});
    app.kill();
    await sleep(2500);
    spawnSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | ? { $_.Name -eq 'msedgewebview2.exe' -and $_.CommandLine -like '*${profile.replace(/'/g, "''")}*' } | % { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`]);
    await sleep(500);
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch {}
  }
}
process.exit(failed ? 1 : 0);

