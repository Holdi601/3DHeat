/**
 * The page's memory with many matches loaded, in the desktop app, through what a person does: matches loaded on the
 * Heatmap tab, the Match tab played, the Vehicles tab with its hit analysis, the data unloaded. After each step the
 * page's memory (V8's objects and the array buffers) is read, garbage collected first, with the frames meanwhile.
 *
 *   node tools/probe-page-memory.mjs --exe <3dheat-app.exe> --matches <folder>[,<folder>...] | --list <text file of paths> [--files N]
 *        [--seconds 60] [--tour N] [--out <folder>] [--holders] [--fill] [--max-mb-per-million 0] [--flat-mb 200]
 *
 * `--holders`: what holds the memory (`heap-holders.mjs`), before and after unloading. `--tour N`: N jumps through
 * the match while it plays, so the models of all its units come in. `--fill`: the page filled to where an allocation
 * fails (a tab's arrays end at about 15.75 GB whatever the PC has), then played and turned: how the app does there.
 * `--max-mb-per-million`:
 * exit 1 when the page's memory over the idle app grows by more than this per million rows, when it is not flat while
 * the match plays (`--flat-mb`), when less than 80 % of it comes back after unloading, or a frame p99 is over 33 ms (50 filled).
 * Hidden window; the recordings stay local; hold the GPU lock (agent rules).
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, createWriteStream } from 'node:fs';
import path from 'node:path';
import { listening, loadFiles, openTab, processMemory, sleep, startApp, workerHeaps } from './app-page.mjs';
import { heapHolders, holdersText } from './heap-holders.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const OUT = path.resolve(arg('out', path.join(process.env.TEMP ?? '.', 'probe-page-memory')));
const SECONDS = Number(arg('seconds', '60'));
const MOST = Number(arg('max-mb-per-million', '0'));
const FLAT = Number(arg('flat-mb', '200'));
const T0 = Date.now();
const log = (s) => console.log(`[${((Date.now() - T0) / 1000).toFixed(0)} s] ${s}`);
mkdirSync(OUT, { recursive: true });
if (await listening(7878)) {
  console.log('a session server runs on this PC (7878): not measured beside it');
  process.exit(2);
}
const seen = new Set();
const files = arg('matches', '').split(',').filter(Boolean)
  .flatMap((d) => readdirSync(d, { recursive: true }).map((f) => path.join(d, String(f))))
  .concat(arg('list', '') ? readFileSync(arg('list', ''), 'utf8').split(/\r?\n/).filter(Boolean) : [])
  .filter((f) => f.endsWith('.3dheat') && !seen.has(path.basename(f)) && seen.add(path.basename(f)))
  .sort().slice(0, Number(arg('files', '1000')));

const bad = [];
const { page, cdp, pid, close } = await startApp({ exe: arg('exe', ''), out: OUT, port: Number(arg('port', '5391')), onError: (e) => log(`page error: ${e}`) });
try {
  const warns = new Map();
  page.on('console', (m) => {
    if (m.type() !== 'warning' && m.type() !== 'error') return;
    const k = m.text().replace(/[\w-]+@[\w:.-]+/g, '<unit>').slice(0, 140);
    warns.set(k, (warns.get(k) ?? 0) + 1);
  });
  await cdp.send('HeapProfiler.enable');
  const MB = 1048576;
  /** The page's memory, MB: as it is, and with what nobody holds collected. */
  const memory = async (name) => {
    const raw = await cdp.send('Runtime.getHeapUsage');
    await cdp.send('HeapProfiler.collectGarbage');
    const u = await cdp.send('Runtime.getHeapUsage');
    const m = { js: u.usedSize / MB, buffers: (u.backingStorageSize ?? 0) / MB };
    // The rows' columns the core shares with the page: one copy, the core's, mapped here.
    m.mapped = await page.evaluate(async () => {
      const shared = await globalThis.__3dheat.modules['data/native/shared']?.();
      if (shared) return shared.mappedBytes() / 1048576;
      const d = globalThis.__3dheat.useStore.getState().dataset;
      if (!d?.native?.shared) return 0;
      const seen = new Set();
      const add = (a) => a?.buffer && seen.add(a.buffer);
      for (const v of Object.values(d)) if (ArrayBuffer.isView(v)) add(v);
      for (const a of d.attrs) add(a.data);
      return [...seen].reduce((n, b) => n + b.byteLength, 0) / 1048576;
    });
    const p = await processMemory(pid);
    const w = Object.entries(await workerHeaps()).filter(([, v]) => v > 5).sort((a, b) => b[1] - a[1]);
    m.workers = w.reduce((n, [, v]) => n + v, 0);
    log(`${name}: page ${(m.js + m.buffers - m.mapped).toFixed(0)} MB of its own and ${m.mapped.toFixed(0)} MB of the core's rows (arrays ${m.buffers.toFixed(0)}, objects ${m.js.toFixed(0)}; ${((raw.usedSize + (raw.backingStorageSize ?? 0)) / MB).toFixed(0)} before collecting); workers ${m.workers} MB${w.length ? ` (${w.map(([k, v]) => `${k} ${v}`).join(', ')})` : ''}; processes ${Object.entries(p).map(([k, v]) => `${k} ${v}`).join(', ')} MB`);
    return m.js + m.buffers + m.workers - m.mapped;
  };
  /**
   * Frame times over `secs`, their p99 at most `most` ms; `opening`: a tab just opened, where one frame may take longer
   * (a quarter of a second).
   */
  const frames = async (name, secs, opening = false, most = 33) => {
    const f = await page.evaluate(async (secs) => {
      const e = globalThis.__3dheat_engine, dts = [], t0 = performance.now();
      const d0 = e.live.frames;
      for (let last = t0; performance.now() - t0 < secs * 1000; ) {
        await new Promise((r) => requestAnimationFrame(r));
        dts.push(performance.now() - last);
        last = performance.now();
        e.invalidate?.(1);
      }
      const s = [...dts].sort((a, b) => a - b);
      return { p50: s[s.length >> 1], p99: s[Math.floor(s.length * 0.99)], max: s[s.length - 1], fps: (e.live.frames - d0) / secs };
    }, secs);
    log(`${name}: frames ${f.p50.toFixed(1)}/${f.p99.toFixed(1)}/${f.max.toFixed(1)} ms, ${f.fps.toFixed(1)} drawn a second`);
    if (MOST && !opening && f.p99 > most) bad.push(`${name}: frames p99 ${f.p99.toFixed(1)} ms`);
    if (MOST && opening && f.max > 250) bad.push(`${name}: a frame of ${f.max.toFixed(0)} ms`);
  };
  const holders = async (name) => {
    if (!process.argv.includes('--holders')) return;
    const file = path.join(OUT, 'page.heapsnapshot'), w = createWriteStream(file);
    const take = (e) => w.write(e.chunk);
    cdp.on('HeapProfiler.addHeapSnapshotChunk', take);
    await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
    cdp.off('HeapProfiler.addHeapSnapshotChunk', take);
    await new Promise((r) => w.end(r));
    log(`what holds it, ${name}:\n${holdersText(await heapHolders(file), 45)}`);
    rmSync(file, { force: true });
  };
  const idle = await memory('idle');
  const l = await loadFiles(page, files);
  log(`${l.card.slice(0, 140)}; loaded in ${l.seconds.toFixed(1)} s`);
  await frames('just loaded', 5, true);
  await sleep(5_000);
  const rows = await page.evaluate(() => globalThis.__3dheat.useStore.getState().dataset.count);
  log(await page.evaluate(() => { const d = globalThis.__3dheat.useStore.getState().dataset, n = d.native; return `rows in the page ${d.count} of ${n?.rows ?? d.count}; ${d.attrs.length} columns (${d.attrs.map((a) => a.name).join(' ')}), left in the files: ${n?.onDemand.map((c) => c.name).join(' ') || 'none'}`; }));
  log(`session: ${await page.evaluate(() => { const s = globalThis.__heat3dSession?.store.getState(); return s ? `${s.state}, ${Object.keys(s.members ?? {}).length} in it` : "none"; })}`);
  await memory(`${files.length} matches, ${(rows / 1e6).toFixed(1)}M rows, Heatmap`);
  await openTab(page, 'match');
  await sleep(3000);
  await page.evaluate(() => {
    const st = globalThis.__3dheat.useStore, d = st.getState().dataset;
    st.getState().seek(d.timeRange[0] + (d.timeRange[1] - d.timeRange[0]) * 0.4);
    st.getState().patchTimeline({ playing: true, speed: 1 });
  });
  let early = 0, late = 0;
  for (let t = 0; t < SECONDS; t += 20) {
    await frames(`Match tab playing (${t} s)`, 15);
    late = await memory(`Match tab after ${t + 15} s`);
    if (t >= 20 && !early) early = late;
  }
  const jumps = Number(arg('tour', '0'));
  for (let k = 0; k < jumps; k++) {
    await page.evaluate((f) => {
      const st = globalThis.__3dheat.useStore, d = st.getState().dataset;
      st.getState().seek(d.timeRange[0] + (d.timeRange[1] - d.timeRange[0]) * f);
      st.getState().patchTimeline({ playing: true });
    }, 0.05 + (0.9 * k) / Math.max(1, jumps));
    await sleep(5000);
    if (k % 4 === 3) await memory(`tour, ${k + 1} jumps`);
  }
  if (jumps) await frames('after the tour', 10);
  await holders('Match tab');
  await openTab(page, 'vehicle');
  await page.setInputFiles('#probe-files', files);
  await page.evaluate(async () => {
    const c = await globalThis.__3dheat.modules['vehicle/mass/client']();
    void c.loadHits([...document.querySelector('#probe-files').files]);
  });
  let hits = 0;
  for (let k = 0; k < 600; k++) {
    await sleep(1000);
    const s = await page.evaluate(async () => {
      const { stats, result, platesPending, busy, vehicle, error } = (await globalThis.__3dheat.modules['vehicle/mass/client']()).useHitMass.getState();
      return { stats, busy, vehicle, error, done: !!stats && !stats.running && !!result && !platesPending };
    });
    hits = s.stats?.hits ?? 0;
    if (s.done) break;
    if (k % 20 === 19) log(`hits being read: ${JSON.stringify(s).slice(0, 400)}`);
  }
  await sleep(3000);
  await frames(`Vehicles tab, ${hits} hits`, 10);
  let most = await memory('Vehicles tab');
  await holders('Vehicles tab');
  await openTab(page, 'plan');
  await sleep(5000);
  most = Math.max(most, await memory('Tactics tab'));
  if (process.argv.includes('--fill')) {
    const got = await page.evaluate(() => {
      const held = (globalThis.__probeBallast = []);
      try {
        for (;;) held.push(new Uint8Array(128 << 20));
      } catch {
        held.pop();
      }
      return held.length * 128;
    });
    log(`filled with ${got} MB until an allocation failed`);
    for (const tab of ['vehicle', 'match']) {
      await openTab(page, tab);
      await frames(`page full, ${tab} tab opening`, 3, true);
      // Not a byte left: the browser collects at every allocation. Slower for moments, never slow motion.
      await frames(`page full, ${tab} tab`, 15, false, 50);
      await page.evaluate(() => globalThis.__3dheat.useStore.getState().seek(globalThis.__3dheat.useStore.getState().dataset.timeRange[1] * 0.75));
      await frames(`page full, ${tab} tab after a jump`, 15, false, 50);
    }
    await page.evaluate(() => void delete globalThis.__probeBallast);
    await sleep(5000);
    await frames('ballast gone', 10);
    await memory('ballast gone');
    for (const tab of ['vehicle', 'match']) {
      await openTab(page, tab);
      await frames(`${tab} tab opening again`, 3, true);
    }
  }
  await openTab(page, 'heat');
  await page.evaluate(async () => {
    (await globalThis.__3dheat.modules['vehicle/mass/client']()).releaseHits();
    globalThis.__3dheat.useStore.getState().setDataset(null);
  });
  await frames('just unloaded', 5, true);
  await sleep(3000);
  await memory('unloaded');
  await holders('unloaded');
  // The map stays on show without its match, as before one was loaded: put away too, for what the match itself gives back.
  await page.evaluate(() => globalThis.__3dheat.useStore.getState().setLevel(null));
  // The models go last, once nothing drew them for a while (`releaseUndrawn`, `MeshLru`).
  await sleep(4000);
  await memory('unloaded, and the map, after 4 s');
  await sleep(25_000);
  const left = await memory('unloaded, and the map');
  await holders('unloaded, and the map');
  const per = (most - idle) / (rows / 1e6);
  log(`${per.toFixed(0)} MB a million rows over the idle page; ${((100 * (most - left)) / Math.max(1, most - idle)).toFixed(0)} % given back`);
  if (MOST && per > MOST) bad.push(`${per.toFixed(0)} MB a million rows (at most ${MOST})`);
  if (MOST && early && late - early > FLAT) bad.push(`grew by ${(late - early).toFixed(0)} MB while playing`);
  if (MOST && most - left < 0.8 * (most - idle)) bad.push('less than 80 % given back after unloading');
  for (const [k, n] of [...warns].sort((a, b) => b[1] - a[1]).slice(0, 8)) log(`${n}x ${k}`);
} catch (e) {
  bad.push(String(e?.stack ?? e).slice(0, 900));
} finally {
  await close();
}
for (const b of bad) console.log(`FAIL ${b}`);
process.exit(bad.length ? 1 : 0);
