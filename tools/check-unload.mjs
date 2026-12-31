/**
 * Unloading gives the memory back: nothing on the page may still hold a match, its level or what was worked out from
 * them once they are unloaded - no panel, no listener, no store, no cache.
 *
 *   node tools/check-unload.mjs [--software] [--out <folder>] [--each] [--layout docks] [--files <match.3dheat>,...] [--port 5298]
 *
 * A made-up match (tanks that turn their turrets, shots with hit points, deaths) and a made-up level go through every
 * tab as a person would, then are unloaded with the panel's own button; every dataset and level the store ever held is
 * watched by a WeakRef, and none may be there once the garbage was collected. The next match in place of the first one
 * must let go of it the same way. A failure names what holds it (`heap-holders.mjs`).
 *
 * `--each`: each tab by itself too, with what stays in megabytes. `--files`: recordings instead of the made-up match
 * (they stay local). `--software`: without a graphics card (CI). The page is built as it ships (React's development
 * build keeps more than the shipped one), with the probes' hooks. Hold the GPU lock (agent rules).
 *
 * Exit 0: all let go and the page near its empty size; 1: something is still held (listed); 2: the run could not judge.
 */
import { createWriteStream, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './browser-guard.mjs';
import { parquetWriteBuffer } from 'hyparquet-writer';
import { build, preview } from 'vite';
import { writeContainer } from './container.mjs';
import { heapHolders, holdersText, retainersOf } from './heap-holders.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const has = (name) => process.argv.includes(`--${name}`);
const OUT = path.resolve(arg('out', path.join(process.env.RUNNER_TEMP ?? process.env.TEMP ?? '/tmp', 'check-unload')));
const PORT = Number(arg('port', '5298'));
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const T0 = Date.now();
/** What the page may keep over an empty one after every tab was used and all is unloaded, MB: code, catalogues, scratch. */
const OVER_MB = Number(arg('over-mb', '45'));
const log = (s) => console.log(`[${String(Math.round((Date.now() - T0) / 1000)).padStart(3)} s] ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });

// ------------------------------------------------------------------ the match

const VEHICLES = ['germ_pzkpfw_vi_ausf_h1_tiger', 'us_m4a3_76w_sherman', 'ussr_t_34_85_zis_53', 'bf-109f-4'];

/** A battle of 16 vehicles as a converter writes it: positions with the turrets' aim, shots with hit points, deaths. */
async function madeMatch(name, seed) {
  let s = seed;
  const R = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const rows = [], N = 16, at = (k, t) => ({ x: 300 * Math.cos(k + t / 90) + k * 8, y: k % 4 === 3 ? 200 : 0, z: 300 * Math.sin(k * 1.7 + t / 80) });
  const who = (k) => ({ player: `player ${k}`, team: k % 2 ? 'blue' : 'red', Vehicle: VEHICLES[k % 4], life: `player ${k}#1`, kind: k % 4 === 3 ? 'aircraft' : 'tank', match: name });
  for (let t = 0; t <= 240; t += 0.25)
    for (let k = 0; k < N; k++) {
      const yaw = ((t * 9 + k * 40) % 360) - 180;
      rows.push({ time: t, event: 'position', ...who(k), ...at(k, t), heading: (k * 30 + t) % 360, turretYaw: yaw, gunPitch: 3, viewYaw: yaw, viewPitch: 2, speed: 5 + k, fuel: 1 - t / 500 });
    }
  for (let i = 0; i < 700; i++) {
    const t = 2 + i * 0.33, k = i % N, o = (k + 1 + 2 * (i % 5)) % N;
    rows.push({ time: t, event: 'shot', ...who(k), ...at(k, t), other: `player ${o}`, otherVehicle: VEHICLES[o % 4], otherLife: `player ${o}#1`, hitOutcome: i % 5 ? 'nonpenetration' : 'penetration', calibre: 88, ammoType: 'APHE', hitLocalX: R() * 4 - 2, hitLocalY: 1 + R(), hitLocalZ: R() * 2 - 1, hitDirX: -1, hitDirY: 0, hitDirZ: 0.1 });
  }
  for (let k = 0; k < 6; k++) rows.push({ time: 150 + k * 9, event: 'death', ...who(k), ...at(k, 150 + k * 9), other: `player ${k + 1}`, weapon: '88 mm' });
  rows.sort((a, b) => a.time - b.time);
  const names = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const columnData = names.map((n) => ({ name: n, type: n === 'time' ? 'DOUBLE' : rows.some((r) => typeof r[n] === 'string') ? 'STRING' : 'FLOAT', data: rows.map((r) => r[n] ?? null) }));
  const roles = { x: 'x', y: 'y', z: 'z', time: 'time', timeUnit: 'seconds', personId: 'player', teamId: 'team', sessionId: 'match' };
  const about = { version: 1, kind: 'warthunder-replay', game: 'War Thunder', axes: { up: 'y', flipX: false, flipY: false, flipZ: true, scale: 1 }, columns: { ...roles, extra: names.filter((n) => !'x y z time'.split(' ').includes(n)) } };
  const table = path.join(OUT, `${name}.parquet`), file = path.join(OUT, `${name}.3dheat`);
  writeFileSync(table, Buffer.from(parquetWriteBuffer({ columnData, kvMetadata: [{ key: 'heat3d', value: JSON.stringify(about) }] })));
  rmSync(file, { force: true });
  await writeContainer(file, [{ file: table, role: 'table' }], { game: 'warthunder', match: name, map: 'test_map', mode: 'test', started: '2026-11-01T12:00:00Z', converter: { name: 'probe', version: '0.3.0' } });
  return file;
}

// ------------------------------------------------------------------ the page, as it ships

process.env.NODE_ENV = 'production';
const web = path.join(OUT, 'web');
await build({ root: ROOT, logLevel: 'error', mode: 'production', define: { 'import.meta.env.DEV': 'true' }, build: { outDir: web, emptyOutDir: true, minify: false, reportCompressedSize: false } });
const server = await preview({ root: ROOT, logLevel: 'error', build: { outDir: web }, preview: { port: PORT, strictPort: true, host: '127.0.0.1' } });
log('page built');
const gl = has('software') ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=d3d11'];
const browser = await chromium.launch({ channel: 'chromium', args: ['--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', ...gl] });
let failed = 0;
try {
  const given = arg('files', '').split(',').filter(Boolean);
  const files = given.length ? given : [await madeMatch('made_1', 11), await madeMatch('made_2', 7)];
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => log(`page error: ${String(e.message).slice(0, 200)}`));
  await page.routeWebSocket(/./, () => {});
  await page.addInitScript(() => localStorage.setItem('heat3d.tour.done', '1'));
  await page.goto(`http://127.0.0.1:${PORT}/?backend=${arg('backend', 'webgl2')}${arg('layout', '') ? `&layout=${arg('layout', '')}` : ''}`);
  await page.waitForFunction(() => globalThis.__3dheat_engine && globalThis.__3dheat, null, { timeout: 120_000 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('HeapProfiler.enable');
  await page.evaluate(() => {
    const i = document.createElement('input');
    Object.assign(i, { type: 'file', id: 'check-files', multiple: true });
    i.style.display = 'none';
    document.body.append(i);
    // Every dataset and level the store ever holds, watched without holding it.
    const refs = (globalThis.__unloadRefs = []), seen = new WeakSet();
    const watch = (o, what) => {
      if (!o || seen.has(o)) return;
      seen.add(o);
      refs.push({ what, ref: new WeakRef(o) });
    };
    globalThis.__3dheat.useStore.subscribe((s) => {
      watch(s.dataset, 'match');
      watch(s.level, 'level');
    });
  });

  const tab = (name) => page.evaluate(async (n) => (await globalThis.__3dheat.modules['state/raceStore']()).useRaceStore.getState().setTab(n), name);
  const seek = (f) => page.evaluate((f) => {
    const s = globalThis.__3dheat.useStore.getState(), [a, b] = s.dataset.timeRange;
    s.seek(a + (b - a) * f);
    s.patchTimeline({ playing: true, speed: 1 });
  }, f);
  const load = async (file, level) => {
    await tab('heat');
    await page.setInputFiles('#check-files', file);
    const before = await page.evaluate(() => {
      const dt = new DataTransfer();
      for (const f of document.querySelector('#check-files').files) dt.items.add(f);
      for (const type of ['dragover', 'drop']) document.querySelector('.stage').dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
      document.querySelector('#check-files').value = '';
      return globalThis.__unloadRefs.length;
    });
    await page.waitForFunction(() => { const b = document.querySelector('[data-testid=load-card-go]'); return b && !b.disabled; }, null, { timeout: 120_000 });
    await page.getByTestId('load-card-go').click();
    await page.waitForFunction((n) => { const s = globalThis.__3dheat.useStore.getState(); return globalThis.__unloadRefs.length > n && s.dataset && !s.load.active; }, before, { timeout: 300_000 });
    if (level)
      await page.evaluate(() => {
        // Ground 2 km square in 10 m quads: 40,000 of them.
        const v = [], idx = [], G = 200;
        for (let j = 0; j <= G; j++) for (let i = 0; i <= G; i++) v.push(-1000 + i * 10, 0, -1000 + j * 10, 0, 1, 0);
        for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) { const a = j * (G + 1) + i; idx.push(a, a + 1, a + G + 2, a, a + G + 2, a + G + 1); }
        globalThis.__3dheat.useStore.getState().setLevel({ kind: 'model', name: 'made up', vertices: new Float32Array(v), indices: new Uint32Array(idx), triangles: idx.length / 3, sourceTriangles: idx.length / 3, partNames: ['ground:all'], partClasses: ['ground'], partReasons: ['check'], bounds: { minX: -1000, minY: 0, minZ: -1000, maxX: 1000, maxY: 1, maxZ: 1000 }, opacity: 1, desaturate: 1, brightness: 0.9, wireframe: false });
      });
    await sleep(1500);
  };
  /** Every section of the side panel open, and a filter on: each panel has seen the match. */
  const openAll = async () => {
    for (let k = 0; k < 3; k++) {
      const n = await page.evaluate(() => {
        const shut = [...document.querySelectorAll('[data-section] > header[aria-expanded=false], .more-toggle[aria-expanded=false]')];
        for (const h of shut) h.click();
        return shut.length;
      });
      await sleep(400);
      if (!n) break;
    }
  };
  /** The Charts bar open, its charts counted (`--layout docks` has it). */
  const charts = async () => {
    if (arg('layout', '') !== 'docks') return;
    if (!(await page.locator('[data-testid=charts-bar]').count())) await page.locator('[data-testid=charts-button]').first().click({ timeout: 10_000 });
    await page.waitForFunction(() => document.querySelectorAll('[data-testid=charts-card] canvas').length > 0, null, { timeout: 30_000 });
  };
  const TABS = {
    heat: async () => {
      await tab('heat');
      await openAll();
      await charts();
      for (const display of ['surface', 'volume', 'bars', 'sprites']) {
        await page.evaluate((d) => globalThis.__3dheat.useStore.getState().patchHeat({ display: d }), display);
        await sleep(700);
      }
      await page.evaluate(() => globalThis.__3dheat.useStore.getState().setFilters([{ kind: 'range', column: 'speed', min: 6, max: 15 }]));
      await sleep(700);
      await page.evaluate(() => globalThis.__3dheat.useStore.getState().setFilters([]));
    },
    match: async () => {
      await tab('match');
      await sleep(1500);
      await openAll();
      await charts();
      for (const f of [0.1, 0.45, 0.7]) {
        await seek(f);
        await sleep(1200);
      }
      // A unit picked, its card and its damage window.
      await page.evaluate(() => globalThis.__3dheat_replay.getState().select(globalThis.__3dheat.useStore.getState().dataset.personLabels[0]));
      await sleep(1000);
      await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /^damage$/i.test(b.textContent.trim()))?.click());
      await sleep(1000);
      await page.mouse.move(700, 350);
      await sleep(300);
    },
    vehicle: async () => {
      await tab('vehicle');
      await openAll();
      await sleep(3000);
      await page.evaluate(async () => {
        const { useVehicleStore } = await globalThis.__3dheat.modules['state/vehicleStore']();
        useVehicleStore.setState({ plates: true });
      });
      await sleep(1000);
      // Its own load beside the match: the hit analysis over the same files, in a worker.
      await page.setInputFiles('#check-files', files);
      await page.evaluate(async () => {
        const hits = await globalThis.__3dheat.modules['vehicle/mass/client']();
        await hits.loadHits([...document.querySelector('#check-files').files]);
        document.querySelector('#check-files').value = '';
        globalThis.__hits = () => hits.useHitMass.getState();
      });
      // Truth values only: what a wait returns the probe itself would hold.
      await page.waitForFunction(() => { const { stats, result } = globalThis.__hits(); return !!stats && !stats.running && stats.hits > 0 && !!result; }, null, { timeout: 60_000 });
      await sleep(1000);
    },
    plan: async () => {
      await tab('plan');
      await openAll();
      await sleep(1500);
    },
    race: async () => {
      await tab('race');
      await openAll();
      await sleep(700);
    },
  };

  const usage = async () => {
    await cdp.send('HeapProfiler.collectGarbage');
    const u = await cdp.send('Runtime.getHeapUsage');
    return (u.usedSize + (u.backingStorageSize ?? 0)) / 1048576;
  };
  /** Those still there of the first `upTo` watched, by index, after up to `secs` of collecting. */
  const alive = async (upTo, secs = 8) => {
    let left = [];
    for (let t = 0; t < secs; t += 1) {
      await cdp.send('HeapProfiler.collectGarbage');
      left = await page.evaluate((n) => globalThis.__unloadRefs.slice(0, n).flatMap((r, i) => (r.ref.deref() ? [i] : [])), upTo);
      if (!left.length) break;
      await sleep(1000);
    }
    return left;
  };
  /** Names what still holds the watched objects `left`, and with `sizes` what holds the page's memory. */
  const holders = async (left, sizes = false) => {
    const ids = [];
    for (const i of left) {
      const { result } = await cdp.send('Runtime.evaluate', { expression: `globalThis.__unloadRefs[${i}].ref.deref()` });
      if (!result.objectId) continue;
      const id = async () => Number((await cdp.send('HeapProfiler.getHeapObjectId', { objectId: result.objectId })).heapSnapshotObjectId);
      // Objects have an id once a snapshot was taken (this one's chunks go nowhere).
      if (!(await id())) await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
      ids.push(await id());
      await cdp.send('Runtime.releaseObject', { objectId: result.objectId });
    }
    const file = path.join(OUT, 'page.heapsnapshot'), w = createWriteStream(file);
    const take = (e) => w.write(e.chunk);
    cdp.on('HeapProfiler.addHeapSnapshotChunk', take);
    await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
    cdp.off('HeapProfiler.addHeapSnapshotChunk', take);
    await new Promise((r) => w.end(r));
    const list = ids.length ? await retainersOf(file, ids) : [];
    if (sizes) console.log(holdersText(await heapHolders(file), 14).split('\n').map((l) => `    ${l.slice(0, 260)}`).join('\n'));
    if (!has('keep')) rmSync(file, { force: true });
    return list;
  };
  const judge = async (what, idle, upTo) => {
    const left = await alive(upTo);
    // The figures go a little after the match (`releaseUndrawn`, `MeshLru`).
    let now = await usage();
    for (let t = 0; t < 30 && now - idle > OVER_MB; t++) {
      await sleep(1000);
      now = await usage();
    }
    const names = await page.evaluate((l) => l.map((i) => globalThis.__unloadRefs[i].what), left);
    const over = now - idle > OVER_MB;
    const line = `${what}: ${left.length ? `still held: ${names.join(', ')}` : 'let go'}; page ${now.toFixed(1)} MB, ${(now - idle).toFixed(1)} over the empty page (at most ${OVER_MB})`;
    log(`${left.length || over ? 'FAIL' : 'ok  '} ${line}`);
    if (!left.length && !over) return;
    failed++;
    const list = await holders(left, over);
    log(`  ${list.length} holders`);
    for (const h of list.sort((a, b) => a.path.length - b.path.length).slice(0, Number(arg('top', '25')))) console.log(`    ${h.by}\n        ${h.path.slice(-Number(arg('chars', '600')))}`);
  };
  const unload = async () => {
    // On whatever tab is open, as the command palette does it: that tab's parts stay on the page.
    const run = (id) => page.evaluate(async (id) => {
      const { buildCommands } = await globalThis.__3dheat.modules['ui/shell/commands']();
      await buildCommands(globalThis.__3dheat_engine).find((c) => c.id === id)?.run();
    }, id);
    await run('action.unload.data');
    await page.waitForFunction(() => !globalThis.__3dheat.useStore.getState().dataset, null, { timeout: 20_000 });
    await sleep(500);
    // The Vehicles tab's own load goes with the data, its worker too; the map that stays is said to take memory.
    const kept = await page.evaluate(() => ({ hits: !!globalThis.__hits?.().stats, said: [...document.querySelectorAll('.toast')].some((e) => e.textContent.includes('still takes memory')), panel: !!document.querySelector('[data-testid=map-left]') }));
    await page.screenshot({ path: path.join(OUT, 'data-unloaded.png') });
    log(`"Unload the data": the map said to take memory by ${[kept.said && 'a message', kept.panel && 'the panel'].filter(Boolean).join(' and ') || 'nothing'}`);
    const workers = page.workers().filter((w) => /hitWorker/.test(w.url())).length;
    if (kept.hits || workers || !kept.said) {
      failed++;
      log(`FAIL after "Unload the data": hits ${kept.hits ? 'still loaded' : 'gone'}, ${workers} hit workers, the map ${kept.said ? '' : 'not '}said to take memory`);
    }
    await run('action.unload.level');
    await page.waitForFunction(() => { const s = globalThis.__3dheat.useStore.getState(); return !s.dataset && !s.level; }, null, { timeout: 20_000 });
    await sleep(1500);
  };

  await sleep(2000);
  // Fonts, catalogues and code come in with the first use of each tab: they stay, and are no match.
  const tour = async () => {
    for (const visit of Object.values(TABS)) await visit();
  };
  const count = () => page.evaluate(() => globalThis.__unloadRefs.length);
  const empty = await usage();
  log(`empty page: ${empty.toFixed(1)} MB`);
  if (has('each'))
    for (const [name, visit] of Object.entries(TABS)) {
      const before = await usage();
      await load(files[0], true);
      await visit();
      const full = await usage();
      await unload();
      log(`${name}: ${(full - before).toFixed(1)} MB with the match`);
      await judge(`${name} tab, unloaded`, before, await count());
    }
  await load(files[0], true);
  await tour();
  const full = await usage(), first = await count();
  log(`match and level through every tab: ${full.toFixed(1)} MB`);
  if (files.length > 1) {
    await load(files[1], false);
    await tab('match');
    await seek(0.5);
    await sleep(2500);
    // The level stays with the new match: only the first match's datasets may not.
    const gone = (await alive(first, 25)).length ? await page.evaluate((n) => globalThis.__unloadRefs.slice(0, n).flatMap((r, i) => (r.what === 'match' && r.ref.deref() ? [i] : [])), first) : [];
    log(`${gone.length ? 'FAIL' : 'ok  '} another match in its place: ${gone.length ? `${gone.length} datasets of the first still held` : 'the first let go'}`);
    if (gone.length) {
      failed++;
      for (const h of (await holders(gone)).sort((a, b) => a.path.length - b.path.length).slice(0, 12)) console.log(`    ${h.by}\n        ${h.path.slice(-600)}`);
    }
  }
  await tab('heat');
  await unload();
  await judge('every tab, unloaded from Heatmap', empty, await count());
  // Unloaded where the match was watched, with its parts still on the page.
  for (const name of ['match', 'vehicle']) {
    await load(files[0], true);
    await TABS[name]();
    await unload();
    await judge(`unloaded from ${name === 'match' ? 'Match' : 'Vehicles'}`, empty, await count());
  }
} catch (e) {
  log(`could not judge: ${String(e?.stack ?? e).slice(0, 900)}`);
  failed = failed || -1;
} finally {
  await browser.close();
  await new Promise((r) => server.httpServer.close(r));
}
log(failed ? 'FAIL' : 'ok');
process.exit(failed < 0 ? 2 : failed ? 1 : 0);
