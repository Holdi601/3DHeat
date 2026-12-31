/**
 * Heat from tiles in the built app, as a person gets it (Stage 6): the app started, the
 * rows' files dropped on the Source panel the way a person drops them, so the app finds
 * they need a stride and draws the heat from the core's tile pyramid by itself. Run once
 * with the web engine and once with the native viewport (Settings > Native viewport):
 *
 *   node native/tools/probe-native-tiles.mjs --dir <rowceiling folder> [--files 45]
 *        [--backends webgpu,native] [--out <folder>] [--seconds 8] [--port 9347] [--window] [--rate]
 *        [--ext parquet|csv|acmi] [--click-tiles] [--column <name>]
 *
 * Reports per backend: the status line's text, time to the first tile and to the whole
 * pyramid, whether the legend shows, the picture (captureFrame, the viewport's own for
 * native) with its lit share, the page's and the viewport's frame intervals while the
 * camera orbits (p50 / p99 / max, over 25 ms), and the viewport's errors. Between the two
 * pictures: the mean per-pixel difference and the pixels off by more than 8/255.
 * `--window`: then the timeline's Window clicked and its end dragged over the span the way
 * a hand drags it (the slider's input events): how long until the window is drawn and whole,
 * frames while dragging (p50 / p99 / max), pyramids swapped in, frames that drew no tile
 * (page), the lit share of pictures taken while dragging (a blank one would be ~0), and the
 * settled window's picture, compared between the backends like the first.
 * `--column <name>`: Difference picked, then that column chosen in the split panel's "Split by"
 * the way a person picks it: the pyramid asked for again split by it (a text column's most
 * common values, a numeric column's two halves), the sides it starts with, the picture.
 * `--cloud`: then the heat display's Cloud clicked (the cloud from the core's octree of every
 * row, render/heatBricks/): how long until the first and the settled cloud, the bricks and rows
 * in it, its picture and lit share, compared between the backends like the first.
 * Needs the release app (`cargo build --release -p heat3d-app`) with the page's `dist`
 * copied to <target>/release/web. Windows (WebView2's DevTools port); the real GPU.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { chromium } from '../../tools/browser-guard.mjs';
import { ownAppEnv, RELAY_OFF } from '../../tools/own-app-env.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const target = process.env.CARGO_TARGET_DIR ?? resolve(import.meta.dirname, '..', 'target');
const exe = arg('exe', join(target, 'release', '3dheat-app.exe'));
const dir = arg('dir', null);
if (!dir) throw new Error('--dir <folder of parquet files>');
const count = Number(arg('files', 45));
const out = resolve(arg('out', join(process.env.TEMP ?? '.', 'heat3d-native-tiles')));
const secs = Number(arg('seconds', 8));
const backends = String(arg('backends', 'webgpu,native')).split(',');
const PORT = Number(arg('port', 9347));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(out, { recursive: true });

const files = readdirSync(dir)
  .filter((f) => f.endsWith(`.${arg('ext', 'parquet')}`))
  .sort()
  .slice(0, count)
  .map((f) => resolve(dir, f));

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function png(width, height, rgba) {
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0);
    b.write(type, 4, 'ascii');
    data.copy(b, 8);
    b.writeUInt32BE(crc(b.subarray(4, 8 + data.length)), 8 + data.length);
    return b;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  head[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

async function run(backend) {
  const vlog = join(out, `${backend}-viewport.log`);
  rmSync(vlog, { force: true });
  const app = spawn(exe, [], {
    env: { ...ownAppEnv(out), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${PORT}`, WEBVIEW2_USER_DATA_FOLDER: join(out, `webview2-${PORT}`), HEAT3D_VIEWPORT_LOG: vlog },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  app.stdout.on('data', (d) => (log += d));
  app.stderr.on('data', (d) => (log += d));
  let browser;
  try {
    for (const until = Date.now() + 120_000; !browser && Date.now() < until; ) {
      try {
        browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
      } catch {
        await sleep(200);
      }
    }
    if (!browser) throw new Error(`no DevTools port: ${log}`);
    let page;
    for (let i = 0; i < 300 && !page; i++) {
      page = browser.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost|127\.0\.0\.1/.test(p.url()));
      if (!page) await sleep(100);
    }
    const errors = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(e.message));
    await page.waitForFunction(() => !!globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none', null, { timeout: 60_000 });
    await page.evaluate((on) => localStorage.setItem('heat3d.nativeViewport', on ? 'on' : 'off'), backend === 'native');
    await page.reload();
    await page.waitForFunction(() => !!globalThis.__heat3dNative && !!globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none', null, { timeout: 60_000 });
    const got = await page.evaluate(() => globalThis.__3dheat_engine.live.backend);
    if (got !== backend) throw new Error(`asked for ${backend}, the app runs ${got}`);
    // The files as a drop on the Source panel's drop zone (what a person does with a folder's files).
    await page.evaluate(() => {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      input.id = '__probe_files';
      input.style.display = 'none';
      document.body.appendChild(input);
    });
    const cdp = await page.context().newCDPSession(page);
    const { root } = await cdp.send('DOM.getDocument');
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#__probe_files' });
    await cdp.send('DOM.setFileInputFiles', { nodeId, files });
    await page.waitForSelector('.dropzone', { timeout: 30_000 });
    const t0 = Date.now();
    await page.evaluate(() => {
      const dt = new DataTransfer();
      for (const f of document.getElementById('__probe_files').files) dt.items.add(f);
      const zone = document.querySelector('.dropzone');
      zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    });
    // `--click-tiles`: a pick that fits is drawn from tiles only when asked (the Source panel's button).
    // Clicked in the page: the button goes away as the tiles start (a locator's click waits on it and times out).
    if (process.argv.includes('--click-tiles')) {
      await page.waitForSelector('[data-testid="source-tiles"]', { timeout: 120_000 });
      await page.evaluate(() => document.querySelector('[data-testid="source-tiles"]')?.click());
    }
    const status = () => page.evaluate(() => document.querySelector('[data-testid="tile-heat-status"]')?.textContent ?? null);
    let firstAt = 0;
    let doneAt = 0;
    let text = null;
    for (const until = Date.now() + 300_000; Date.now() < until; ) {
      text = await status();
      if (text && !firstAt && /\d/.test(text) && !/waiting|wartet/.test(text)) firstAt = Date.now();
      if (text && firstAt && !/counting/.test(text)) {
        doneAt = Date.now();
        break;
      }
      await sleep(100);
    }
    // Settled: every tile of the view in (the native viewport says so with tilesPending).
    await page.evaluate(async () => {
      const eng = globalThis.__3dheat_engine;
      for (let i = 0; i < 600; i++) {
        await new Promise((r) => requestAnimationFrame(r));
        const rd = eng.renderer;
        if (i > 60 && !(rd.snap?.tilesPending ?? false)) break;
      }
    });
    const state = await page.evaluate(() => {
      const eng = globalThis.__3dheat_engine;
      const src = eng.heatTiles();
      return {
        status: document.querySelector('[data-testid="tile-heat-status"]')?.textContent ?? null,
        legend: document.querySelector('[data-testid="heat-legend"]')?.textContent ?? null,
        loadCard: !!document.querySelector('[data-testid="load-card"]'),
        tiles: src?.stats ? { tiles: src.stats.tiles, bytes: src.stats.bytes, level: src.stats.drawnLevel, leaf: src.info?.leafLevel, rows: src.info?.rowsCounted } : null,
        snap: eng.renderer.snap ? { tilesPending: eng.renderer.snap.tilesPending, frames: eng.renderer.snap.frames } : null,
        page: src ? { wanted: src.wanted.map((t) => `${t.level}/${t.x}/${t.y}`), cached: [...src.cache.keys()], empty: [...src.empty], asked: [...src.asked].length } : null,
      };
    });
    const cap = await page.evaluate(async () => {
      const c = await (async () => { for (let k = 0; ; k++) { try { return await globalThis.__3dheat_engine.captureFrame(); } catch (e) { if (k >= 20) throw e; for (let f = 0; f < 5; f++) await new Promise((r) => requestAnimationFrame(r)); } } })();
      return c ? { width: c.width, height: c.height, rgba: Array.from(c.rgba) } : null;
    });
    let lit = null;
    if (cap) {
      const rgba = Uint8Array.from(cap.rgba);
      writeFileSync(join(out, `${backend}.png`), png(cap.width, cap.height, rgba));
      let n = 0;
      // Lit: brighter than the background by a margin in any channel.
      for (let i = 0; i < rgba.length; i += 4) if (Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) > 60) n++;
      lit = n / (cap.width * cap.height);
    }
    await page.screenshot({ path: join(out, `${backend}-page.png`), timeout: 10_000 }).catch((e) => errors.push(`screenshot: ${e.message.split(String.fromCharCode(10))[0]}`));
    const frames = await page.evaluate(async (secs) => {
      const eng = globalThis.__3dheat_engine;
      if (eng.renderer.times) await eng.renderer.times();
      const dts = [];
      const spikes = [];
      const src = eng.heatTiles();
      let last = performance.now();
      const until = last + secs * 1000;
      for (let k = 0; performance.now() < until; k++) {
        eng.camera.setOrientationDegrees(eng.camera.yawDegrees + 0.4, eng.camera.pitchDegrees);
        const b0 = src?.stats.bytes ?? 0;
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        dts.push(now - last);
        // A frame over 25 ms: when in the orbit, and whether tiles came with it.
        if (now - last > 25) spikes.push({ k, ms: Math.round(now - last), bytes: (src?.stats.bytes ?? 0) - b0 });
        last = now;
      }
      const native = eng.renderer.times ? await eng.renderer.times() : null;
      const stats = (a) => {
        const s = a.slice(30).sort((x, y) => x - y);
        const q = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
        return s.length ? { n: s.length, p50: q(0.5), p99: q(0.99), max: s[s.length - 1], over25: s.filter((x) => x > 25).length } : null;
      };
      return { page: stats(dts), present: native ? stats(native.intervals) : null, spikes };
    }, secs);
    const rate = process.argv.includes('--rate') ? await rateRun(page, backend) : null;
    const column = arg('column', null) ? await columnRun(page, backend, arg('column', null)) : null;
    const win = process.argv.includes('--window') ? await windowRun(page, secs, backend) : null;
    const cloud = process.argv.includes('--cloud') ? await cloudRun(page, backend) : null;
    const vl = existsSync(vlog) ? readFileSync(vlog, 'utf8').trim() : '';
    return { backend, win, rate, column, cloud, firstMs: firstAt ? firstAt - t0 : null, doneMs: doneAt ? doneAt - t0 : null, state, lit, frames, cap, errors: errors.slice(0, 5), viewportLog: vl.slice(-1500) };
  } finally {
    await browser?.close().catch(() => {});
    app.kill();
    await sleep(2500);
  }
}

/**
 * `--rate`: Difference picked (the pyramid asked for again split by group), then "Share of +"
 * in the split panel (the rate map): the sides the panel names, the picture, its lit share.
 */
async function rateRun(page, backend) {
  const click = (text) =>
    page.evaluate((text) => {
      const b = [...document.querySelectorAll('button')].find((e) => e.textContent.trim() === text);
      b?.click();
      return !!b;
    }, text);
  if (!(await click('Difference'))) return { error: 'no Difference button' };
  const sides = await page
    .waitForSelector('[data-testid="tile-split-sides"]', { timeout: 120_000 })
    .then((e) => e.textContent())
    .catch(() => null);
  if (!sides) return { error: 'no tile split panel' };
  if (!(await click('Share of +'))) return { error: 'no rate toggle' };
  const state = await page.evaluate(async () => {
    const eng = globalThis.__3dheat_engine;
    for (let i = 0; i < 3000; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      const src = eng.heatTiles();
      if (src?.info?.complete && i > 60 && !(eng.renderer.snap?.tilesPending ?? false)) break;
    }
    const src = eng.heatTiles();
    return { channels: src?.info?.channelNames, weights: src?.weights?.key ?? null };
  });
  const cap = await page.evaluate(async () => {
    const c = await (async () => { for (let k = 0; ; k++) { try { return await globalThis.__3dheat_engine.captureFrame(); } catch (e) { if (k >= 20) throw e; for (let f = 0; f < 5; f++) await new Promise((r) => requestAnimationFrame(r)); } } })();
    if (!c) return null;
    let n = 0;
    for (let i = 0; i < c.rgba.length; i += 4) if (Math.max(c.rgba[i], c.rgba[i + 1], c.rgba[i + 2]) > 40) n++;
    return { width: c.width, height: c.height, rgba: Array.from(c.rgba), lit: n / (c.width * c.height) };
  });
  if (cap) writeFileSync(join(out, `${backend}-rate.png`), png(cap.width, cap.height, Uint8Array.from(cap.rgba)));
  await page.screenshot({ path: join(out, `${backend}-rate-page.png`), timeout: 10_000 }).catch(() => {});
  return { sides, ...state, cap };
}

/** `--cloud`: the heat shown as a cloud, from the core's octree (see the head comment). */
async function cloudRun(page, backend) {
  const clicked = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((e) => e.textContent.trim() === 'Cloud');
    // The heat panel closed: the display set as its button sets it.
    if (b) b.click();
    else globalThis.__3dheat.useStore.getState().patchHeat({ display: 'volume' });
    return !!b;
  });
  // Polled from here a quarter second at a time: a page that dies leaves its last state in the log.
  const t0 = Date.now();
  let first = -1;
  let still = 0;
  let w = null;
  while (Date.now() - t0 < 600_000) {
    w = await page.evaluate(() => {
      const eng = globalThis.__3dheat_engine;
      const b = eng.heatBricks?.();
      return { src: !!b, ...(eng.live.worldHeat ?? {}), folding: !!eng.renderer.worldHeatFolding, info: b?.info ? { complete: b.info.complete, fraction: b.info.fraction, error: b.info.error, leaf: b.info.leafLevel } : null, missing: b?.missing ?? null };
    });
    if (process.argv.includes('--debug')) console.log(`  cloud ${Date.now() - t0} ms: ${JSON.stringify(w)}`);
    if (first < 0 && w.ready && (w.bricks ?? 0) > 0) first = Date.now() - t0;
    still = w.ready && w.settled && !w.folding ? still + 1 : 0;
    if (still > 8) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  const t = { firstMs: first, settledMs: Date.now() - t0 - 8 * 250, bricks: w?.bricks ?? 0, rows: w?.rows ?? 0, cells: w?.cells ?? 0 };
  await new Promise((r) => setTimeout(r, 2500));
  const cap = await page.evaluate(async () => {
    const c = await globalThis.__3dheat_engine.captureFrame();
    if (!c) return null;
    let n = 0;
    for (let i = 0; i < c.rgba.length; i += 4) if (Math.max(c.rgba[i], c.rgba[i + 1], c.rgba[i + 2]) > 40) n++;
    return { width: c.width, height: c.height, rgba: Array.from(c.rgba), lit: n / (c.width * c.height) };
  });
  if (cap) writeFileSync(join(out, `${backend}-cloud.png`), png(cap.width, cap.height, Uint8Array.from(cap.rgba)));
  await page.screenshot({ path: join(out, `${backend}-cloud-page.png`), timeout: 10_000 }).catch(() => {});
  return { ...t, clicked, cap };
}

/** `--column`: Difference, then the column chosen in "Split by" (see the head comment). */
async function columnRun(page, backend, name) {
  const t0 = Date.now();
  const clicked = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((e) => e.textContent.trim() === 'Difference');
    b?.click();
    return !!b;
  });
  if (!clicked) return { error: 'no Difference button' };
  const select = await page
    .waitForFunction(
      () => [...document.querySelectorAll('.field')].find((f) => f.querySelector('.label')?.textContent.trim() === 'Split by' && f.querySelector('select'))?.querySelector('select'),
      null,
      { timeout: 120_000 },
    )
    .catch(() => null);
  if (!select) return { error: 'no Split by in the tile split panel' };
  const options = await page.evaluate((s) => [...s.options].map((o) => o.value), select);
  if (!options.includes(name)) return { error: `no ${name} among ${JSON.stringify(options)}` };
  await select.asElement().selectOption(name);
  const picked = Date.now();
  if (process.argv.includes('--debug')) await page.evaluate(() => (globalThis.__probeDebug = true));
  const state = await page.evaluate(async (name) => {
    const eng = globalThis.__3dheat_engine;
    let at = -1;
    for (let i = 0; i < 6000; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      const src = eng.heatTiles();
      if (src?.info?.splitColumn === name && at < 0) at = performance.now();
      if (src?.info?.splitColumn === name && src.info.complete && i > 60 && !(eng.renderer.snap?.tilesPending ?? false) && src.weights) break;
    }
    // Exposed again for the difference (metered once its tiles are in), as a person sees it a moment later.
    for (let i = 0; i < 180; i++) await new Promise((r) => requestAnimationFrame(r));
    const src = eng.heatTiles();
    const H = globalThis.__3dheat;
    // `--debug`: the source's own reads of level 1 and their decoding.
    let debug = null;
    if (globalThis.__probeDebug && src) {
      try {
        const ids = [0n, 1n, 1n << 28n, (1n << 28n) | 1n].map((v) => (1n << 56n) | v);
        const b = await src.transport.read(src.info.key, ids, 8 << 20);
        const dec = await src.decode(b.tiles.map((t) => t.bytes), src.weights).catch((e) => String(e));
        debug = { tiles: b.tiles.map((t) => t.bytes.length), empty: b.empty.length, deferred: b.deferred.length, pending: b.pending.length, decoded: Array.isArray(dec) ? dec.map((d) => (d ? d.rows : null)) : dec, inFlight: src.inFlight, asked: src.asked?.size, metered: eng.heatTileMetered === src.meterId, pendingExpose: eng.autoExposePending, exposures: eng.exposuresMetered, tilesPending: eng.renderer.tilesPending ?? null, dataPending: eng.renderer.dataPending ?? null, dataset: !!eng.dataset, complete: src.info.complete, wanted: src.wanted?.length, cache: src.cache?.size, empties: src.empty?.size };
      } catch (e) {
        debug = String(e);
      }
    }
    return {
      debug,
      channels: src?.info?.channelNames,
      ranges: src?.info?.splitRanges,
      how: src?.info?.how,
      weights: src?.weights?.key ?? null,
      rule: H?.useStore?.getState?.().split,
      values: document.querySelector('[data-testid="tile-split-values"]')?.textContent ?? null,
      stats: { drawn: src?.stats?.drawnLevel, tiles: src?.stats?.tiles, legend: document.querySelector('.heat-legend, [data-testid="heat-legend"]')?.textContent ?? null },
      counting: document.querySelector('[data-testid="tile-split-counting"]')?.textContent ?? null,
    };
  }, name);
  const cap = await page.evaluate(async () => {
    const c = await (async () => { for (let k = 0; ; k++) { try { return await globalThis.__3dheat_engine.captureFrame(); } catch (e) { if (k >= 20) throw e; for (let f = 0; f < 5; f++) await new Promise((r) => requestAnimationFrame(r)); } } })();
    if (!c) return null;
    let n = 0;
    for (let i = 0; i < c.rgba.length; i += 4) if (Math.max(c.rgba[i], c.rgba[i + 1], c.rgba[i + 2]) > 40) n++;
    return { width: c.width, height: c.height, rgba: Array.from(c.rgba), lit: n / (c.width * c.height) };
  });
  if (cap) writeFileSync(join(out, `${backend}-column.png`), png(cap.width, cap.height, Uint8Array.from(cap.rgba)));
  await page.screenshot({ path: join(out, `${backend}-column-page.png`), timeout: 10_000 }).catch(() => {});
  return { ...state, ms: Date.now() - picked, clickMs: picked - t0, cap };
}

/** The timeline's Window clicked, then its end dragged (see the head comment). */
async function windowRun(page, secs, backend) {
  const lit = () =>
    page.evaluate(async () => {
      const c = await (async () => { for (let k = 0; ; k++) { try { return await globalThis.__3dheat_engine.captureFrame(); } catch (e) { if (k >= 20) throw e; for (let f = 0; f < 5; f++) await new Promise((r) => requestAnimationFrame(r)); } } })();
      if (!c) return null;
      // Lit a little: above the background by a small margin (a dim but present picture is not a hole).
      let n = 0;
      for (let i = 0; i < c.rgba.length; i += 4) if (Math.max(c.rgba[i], c.rgba[i + 1], c.rgba[i + 2]) > 40) n++;
      return n / (c.width * c.height);
    });
  const begin = await page.evaluate(async () => {
    const eng = globalThis.__3dheat_engine;
    // The whole square in view again (the orbit turned it): a stretch of time anywhere in it shows.
    const s0 = eng.heatTiles();
    const i0 = s0.info;
    const p0 = s0.placement;
    eng.frameAround(p0.sx * (i0.x0 + i0.size / 2), p0.ground, p0.sz * (i0.y0 + i0.size / 2), (Math.abs(p0.sx) * i0.size) / 2);
    for (let i = 0; i < 30; i++) await new Promise((r) => requestAnimationFrame(r));
    const btn = [...document.querySelectorAll('.tl-controls .seg button')][1];
    const slider = document.querySelector('.scrub input[type=range]');
    if (!btn || !slider) return { error: 'no time window on the timeline' };
    const key = () => eng.heatTiles()?.info?.key;
    const k0 = key();
    const t0 = performance.now();
    btn.click();
    let swapMs = 0;
    let wholeMs = 0;
    let blank = 0;
    for (let i = 0; i < 3000; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      const src = eng.heatTiles();
      if (src && src.stats.drawnLevel < 0) blank++;
      if (!swapMs && key() !== k0) swapMs = performance.now() - t0;
      if (swapMs && src?.info?.complete && !src.pending) {
        wholeMs = performance.now() - t0;
        break;
      }
    }
    return { swapMs, wholeMs, blank, clock: document.querySelector('.tl-controls .clock')?.textContent ?? '' };
  });
  if (begin.error) return begin;
  // Dragged: the end moved a little every frame, there and back over the span.
  const drag = async (seconds, shots) => {
    const pics = [];
    const run = page.evaluate(async (seconds) => {
      const eng = globalThis.__3dheat_engine;
      const slider = document.querySelector('.scrub input[type=range]');
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const lo = Number(slider.min);
      const hi = Number(slider.max);
      const dts = [];
      let blank = 0;
      let swaps = 0;
      let key = eng.heatTiles()?.info?.key;
      let last = performance.now();
      const t0 = last;
      while (performance.now() - t0 < seconds * 1000) {
        const f = ((performance.now() - t0) / (seconds * 1000)) * 2;
        set.call(slider, String(lo + (hi - lo) * (0.15 + 0.8 * (f < 1 ? f : 2 - f))));
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        dts.push(now - last);
        last = now;
        const src = eng.heatTiles();
        if (src && src.stats.drawnLevel < 0) blank++;
        if (src?.info?.key !== key) {
          swaps++;
          key = src?.info?.key;
        }
      }
      const s = dts.slice(10).sort((x, y) => x - y);
      const q = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
      return { n: s.length, p50: q(0.5), p99: q(0.99), max: s[s.length - 1], over25: s.filter((x) => x > 25).length, blank, swaps };
    }, seconds);
    for (let i = 0; i < shots; i++) {
      await sleep((seconds * 1000) / (shots + 1));
      pics.push(await lit());
    }
    return { ...(await run), lit: pics };
  };
  // `--profile`: where the page's main thread spends the first drag (self time by function).
  const prof = process.argv.includes('--profile') ? await page.context().newCDPSession(page) : null;
  if (prof) {
    await prof.send('Profiler.enable');
    await prof.send('Profiler.setSamplingInterval', { interval: 200 });
    await prof.send('Profiler.start');
  }
  const frames = await drag(Math.max(4, secs / 2), 0);
  if (prof) {
    const { profile } = await prof.send('Profiler.stop');
    const self = new Map();
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    const dt = profile.timeDeltas;
    profile.samples.forEach((id, i) => {
      const n = byId.get(id);
      const k = `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber}`;
      self.set(k, (self.get(k) ?? 0) + (dt[i] ?? 0) / 1000);
    });
    frames.profile = [...self.entries()].sort((x, y) => y[1] - x[1]).slice(0, 18).map(([k, ms]) => `${ms.toFixed(0)}ms ${k}`);
  }
  const shots = await drag(4, 8);
  // Settled where the drag left it.
  const settled = await page.evaluate(async () => {
    const eng = globalThis.__3dheat_engine;
    const t0 = performance.now();
    for (let i = 0; i < 3000; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      const src = eng.heatTiles();
      if (src?.info?.complete && !src.pending && i > 30 && !(eng.renderer.snap?.tilesPending ?? false)) break;
    }
    const src = eng.heatTiles();
    const i = src?.info;
    const debug = src && { key: i?.key, leaf: i?.leafLevel, est: i?.estimateLevels, complete: i?.complete, error: i?.error, size: i?.size, x0: i?.x0, cached: [...src.cache.keys()].length, empty: [...src.empty].length, wanted: src.wanted.length, asked: src.asked.size, inFlight: src.inFlight, stats: { ...src.stats } };
    return { ms: performance.now() - t0, how: i?.how, rows: i?.rowsCounted, clock: document.querySelector('.tl-controls .clock')?.textContent ?? '', debug };
  });
  const cap = await page.evaluate(async () => {
    const c = await (async () => { for (let k = 0; ; k++) { try { return await globalThis.__3dheat_engine.captureFrame(); } catch (e) { if (k >= 20) throw e; for (let f = 0; f < 5; f++) await new Promise((r) => requestAnimationFrame(r)); } } })();
    return c ? { width: c.width, height: c.height, rgba: Array.from(c.rgba) } : null;
  });
  settled.lit = await lit();
  await page.screenshot({ path: join(out, `${backend}-window-page.png`), timeout: 10_000 }).catch(() => {});
  return { begin, frames, shots: { ...shots, lit: shots.lit.map((v) => (v == null ? null : Math.round(v * 1000) / 10)) }, settled, cap };
}

const f1 = (v) => (v == null ? '-' : v.toFixed(1));
const results = [];
for (const b of backends) {
  const r = await run(b);
  results.push(r);
  console.log(`${b}: first tile ${r.firstMs} ms, pyramid ${r.doneMs} ms; status "${r.state.status}"; legend ${r.state.legend ? 'shown' : 'NONE'}; load card ${r.state.loadCard ? 'SHOWN' : 'gone'}`);
  if (process.argv.includes('--debug')) console.log(`  page tiles ${JSON.stringify(r.state.page)}`);
  console.log(`  tiles ${JSON.stringify(r.state.tiles)} snap ${JSON.stringify(r.state.snap)}; lit ${r.lit == null ? '-' : (r.lit * 100).toFixed(1) + '%'}`);
  const fr = r.frames;
  console.log(`  frames page p50/p99/max ${f1(fr.page?.p50)}/${f1(fr.page?.p99)}/${f1(fr.page?.max)} ms (${fr.page?.over25} over 25)` + (fr.present ? `; presents ${f1(fr.present.p50)}/${f1(fr.present.p99)}/${f1(fr.present.max)} (${fr.present.over25} over 25 of ${fr.present.n})` : ''));
  if (fr.spikes?.length) console.log(`  page frames over 25 ms (k = frame of the orbit): ${JSON.stringify(fr.spikes)}`);
  if (r.errors.length) console.log(`  page errors: ${r.errors.join(' | ')}`);
  if (r.viewportLog) console.log(`  viewport log: ${r.viewportLog}`);
  if (r.rate?.error) console.log(`  rate map: ${r.rate.error}`);
  else if (r.rate) console.log(`  rate map: "${r.rate.sides}", channels ${JSON.stringify(r.rate.channels)}, weights ${r.rate.weights}, lit ${f1((r.rate.cap?.lit ?? 0) * 100)} %`);
  const cr = r.column;
  if (cr?.error) console.log(`  column: ${cr.error}`);
  if (cr?.debug) console.log(`  column debug: ${JSON.stringify(cr.debug)}`);
  else if (cr) console.log(`  column: stats ${JSON.stringify(cr.stats)} values "${cr.values}" counting "${cr.counting}"`);
  if (cr && !cr.error) console.log(`  column: split ${JSON.stringify(cr.rule)} drawn in ${cr.ms} ms (${cr.how}), channels ${JSON.stringify(cr.channels)} ranges ${JSON.stringify(cr.ranges)}, weights ${cr.weights}, lit ${f1((cr.cap?.lit ?? 0) * 100)} %`);
  const cl = r.cloud;
  if (cl?.error) console.log(`  cloud: ${cl.error}`);
  else if (cl) console.log(`  cloud: first ${f1(cl.firstMs)} ms, settled ${f1(cl.settledMs)} ms, ${cl.bricks} bricks of ${cl.rows} rows, grid ${cl.cells} cells, lit ${f1((cl.cap?.lit ?? 0) * 100)} %`);
  const w = r.win;
  if (w?.error) console.log(`  window: ${w.error}`);
  else if (w) {
    console.log(`  window: drawn after ${f1(w.begin.swapMs)} ms, whole ${f1(w.begin.wholeMs)} ms, frames with no tile ${w.begin.blank}; "${w.begin.clock}"`);
    const d = w.frames;
    console.log(`  dragging: frames p50/p99/max ${f1(d.p50)}/${f1(d.p99)}/${f1(d.max)} ms (${d.over25} over 25 of ${d.n}), pyramids swapped in ${d.swaps}, frames with no tile ${d.blank}; lit while dragging ${JSON.stringify(w.shots.lit)} %`);
    if (d.profile) console.log('  drag profile (self):', d.profile.join(' | '));
    console.log(`  settled in ${f1(w.settled.ms)} ms (${w.settled.how}, ${w.settled.rows} rows, lit ${f1((w.settled.lit ?? 0) * 100)} %) "${w.settled.clock}"`);
    if (process.argv.includes('--debug')) console.log(`  settled source ${JSON.stringify(w.settled.debug)}`);
  }
}
const [a, b] = results;
if (a?.cap && b?.cap && a.cap.width === b.cap.width && a.cap.height === b.cap.height) {
  let sum = 0;
  let off = 0;
  for (let i = 0; i < a.cap.rgba.length; i += 4) {
    let d = 0;
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(a.cap.rgba[i + c] - b.cap.rgba[i + c]));
    sum += d;
    if (d > 8) off++;
  }
  const n = a.cap.rgba.length / 4;
  console.log(`pictures ${a.backend} vs ${b.backend}: mean ${(sum / n).toFixed(2)}/255, ${((off / n) * 100).toFixed(2)} % > 8/255 (written to ${out})`);
}
const [ra, rb] = [a?.rate?.cap, b?.rate?.cap];
if (ra && rb && ra.width === rb.width && ra.height === rb.height) {
  let sum = 0;
  let off = 0;
  for (let i = 0; i < ra.rgba.length; i += 4) {
    let d = 0;
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(ra.rgba[i + c] - rb.rgba[i + c]));
    sum += d;
    if (d > 8) off++;
  }
  const n = ra.rgba.length / 4;
  console.log(`rate map pictures ${a.backend} vs ${b.backend}: mean ${(sum / n).toFixed(2)}/255, ${((off / n) * 100).toFixed(2)} % > 8/255`);
}
const [ca, cb] = [a?.column?.cap, b?.column?.cap];
if (ca && cb && ca.width === cb.width && ca.height === cb.height) {
  let sum = 0;
  let off = 0;
  for (let i = 0; i < ca.rgba.length; i += 4) {
    let d = 0;
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(ca.rgba[i + c] - cb.rgba[i + c]));
    sum += d;
    if (d > 8) off++;
  }
  const n = ca.rgba.length / 4;
  console.log(`column split pictures ${a.backend} vs ${b.backend}: mean ${(sum / n).toFixed(2)}/255, ${((off / n) * 100).toFixed(2)} % > 8/255`);
}
const [wa, wb] = [a?.win?.cap, b?.win?.cap];
if (wa && wb && wa.width === wb.width && wa.height === wb.height) {
  let sum = 0;
  let off = 0;
  for (let i = 0; i < wa.rgba.length; i += 4) {
    let d = 0;
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(wa.rgba[i + c] - wb.rgba[i + c]));
    sum += d;
    if (d > 8) off++;
  }
  const n = wa.rgba.length / 4;
  writeFileSync(join(out, `${a.backend}-window.png`), png(wa.width, wa.height, Uint8Array.from(wa.rgba)));
  writeFileSync(join(out, `${b.backend}-window.png`), png(wb.width, wb.height, Uint8Array.from(wb.rgba)));
  console.log(`window pictures ${a.backend} vs ${b.backend}: mean ${(sum / n).toFixed(2)}/255, ${((off / n) * 100).toFixed(2)} % > 8/255`);
}
const [qa, qb] = [a?.cloud?.cap, b?.cloud?.cap];
if (qa && qb && qa.width === qb.width && qa.height === qb.height) {
  let sum = 0;
  let off = 0;
  for (let i = 0; i < qa.rgba.length; i += 4) {
    let d = 0;
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(qa.rgba[i + c] - qb.rgba[i + c]));
    sum += d;
    if (d > 8) off++;
  }
  const n = qa.rgba.length / 4;
  console.log(`cloud pictures ${a.backend} vs ${b.backend}: mean ${(sum / n).toFixed(2)}/255, ${((off / n) * 100).toFixed(2)} % > 8/255`);
}
