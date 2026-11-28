/**
 * The video fallback (Stage 8) on a real match: does a member's video show what the host's view
 * shows, and do the words and marks over it sit where the picture has them?
 *
 *   node native/tools/probe-video-overlays.mjs --match <converted match, path without extension>
 *        --levels <levels folder> [--exe <3dheat-app.exe>] [--vite-port 5274] [--screens <folder>]
 *
 * Starts the dev server for the levels folder's index (the app's page has no catalogue route:
 * its requests are answered from the dev server), the built app hosting a session, its native
 * viewport on; drops the match's files on the page and loads them; the map comes from the levels
 * folder by itself, with its layout (spawns, sites). The replay with the units' ranges on, the
 * camera framing the match. Then a member following the host (the shared stream) and checks:
 *
 *   picture   the host's own capture against the follower's video frame: mean difference a
 *             channel, and the overlay colours (spawn marks' white, the ranges' and zones'
 *             strokes) present in both;
 *   labels    every host label (objectives, replay, tactical) found on the follower's page by its
 *             words, at the same place in the picture: the largest gap, as a share of the picture;
 *   marks     a session pin and a pointer at points of the match, on the follower's page, against
 *             where the host's camera puts those points: the largest gap.
 *
 * Needs the real GPU (no game running) and the match and levels folder on this machine; they stay
 * here (the screens are written only where --screens says).
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const target = process.env.CARGO_TARGET_DIR ?? resolve(import.meta.dirname, '..', 'target');
const exe = arg('exe', join(target, 'release', '3dheat-app.exe'));
const match = arg('match', null);
const levels = arg('levels', null);
const VITE = Number(arg('vite-port', 5274));
const PORT = Number(arg('port', 7983));
const CDP = Number(arg('cdp', 9343));
const screens = arg('screens', null);
const PW = 'probe overlays passphrase long';
const HOST_TOKEN = 'ef'.repeat(32);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!match || !levels) throw new Error('--match and --levels are required');
const files = ['.parquet', '.events.parquet', '.match.json', '.props.parquet', '.strings.parquet'].map((s) => match + s).filter(existsSync);

const root = resolve(import.meta.dirname, '..', '..');
const vite = spawn(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), '--port', String(VITE), '--strictPort', '--host', '127.0.0.1'], { cwd: root, env: { ...process.env, HEAT3D_LEVELS: levels }, stdio: ['ignore', 'pipe', 'pipe'] });
const state = join(process.env.TEMP ?? '.', `heat3d-probe-overlays-${process.pid}`);
mkdirSync(state, { recursive: true });
const app = spawn(exe, ['--host', '--plain-http', '--port', String(PORT), '--host-token', HOST_TOKEN, '--password-env', 'HEAT3D_PROBE_PW', '--no-waiting-room', '--state-dir', state, '--no-update-check'], {
  env: { ...process.env, HEAT3D_PROBE_PW: PW, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP}`, WEBVIEW2_USER_DATA_FOLDER: join(state, 'webview2') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
app.stdout.on('data', (d) => (log += d));
app.stderr.on('data', (d) => (log += d));

const result = { files: files.length };
let host;
let browser;
try {
  for (const until = Date.now() + 60_000; ; ) {
    try {
      if ((await fetch(`http://127.0.0.1:${VITE}/__heat3d/catalog`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > until) throw new Error('the dev server did not start');
    await sleep(500);
  }
  for (const until = Date.now() + 120_000; !host && Date.now() < until; ) {
    try {
      host = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`);
    } catch {
      await sleep(300);
    }
  }
  if (!host) throw new Error(`no DevTools port: ${log}`);
  let page;
  for (let i = 0; i < 300 && !page; i++) {
    page = host.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost|127\.0\.0\.1/.test(p.url()));
    if (!page) await sleep(100);
  }
  await page.route(/__heat3d\/catalog/, async (r) => {
    const u = new URL(r.request().url());
    try {
      const res = await fetch(`http://127.0.0.1:${VITE}${u.pathname}${u.search}`);
      await r.fulfill({ status: res.status, body: Buffer.from(await res.arrayBuffer()), headers: { 'content-type': res.headers.get('content-type') ?? 'application/octet-stream' } });
    } catch (e) {
      await r.fulfill({ status: 502, body: String(e) });
    }
  });
  await page.waitForFunction(() => !!globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none', null, { timeout: 60_000 });
  await page.evaluate(() => localStorage.setItem('heat3d.nativeViewport', 'on'));
  await page.reload();
  await page.waitForFunction(() => !!globalThis.__heat3dNative && globalThis.__3dheat_engine?.live?.backend === 'native', null, { timeout: 60_000 });

  // ---- the match, dropped on the page and loaded; the map comes by itself
  await page.evaluate(() => {
    const i = document.createElement('input');
    i.type = 'file';
    i.multiple = true;
    i.id = '__probe_files';
    i.style.display = 'none';
    document.body.appendChild(i);
  });
  const cdp = await page.context().newCDPSession(page);
  const { root: doc } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: doc.nodeId, selector: '#__probe_files' });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files });
  await page.evaluate(() => {
    const dt = new DataTransfer();
    for (const f of document.getElementById('__probe_files').files) dt.items.add(f);
    const at = document.querySelector('.stage') ?? document.body;
    at.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
    at.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await sleep(3000);
  await page.locator('button.primary', { hasText: /^Load$/ }).first().click({ timeout: 15_000 });
  await page.waitForFunction(async () => !!(await globalThis.__heat3dNative.store()).getState().level, null, { timeout: 120_000, polling: 500 });
  await sleep(3000);
  // The replay, the units' ranges on, at a moment with players about; the camera framing the match.
  result.setup = await page.evaluate(async () => {
    const s = (await globalThis.__heat3dNative.store()).getState();
    const r = (await globalThis.__heat3dNative.replayStore()).getState();
    s.setMode('team');
    r.setRanges({ on: true, weapons: true, units: 'all', maxUnits: 6 });
    // The units' names over them (a figure overlay labels only when asked).
    (await globalThis.__heat3dNative.replayStore()).setState({ labels: true, overlayLabels: true });
    const d = s.dataset;
    const t = d?.timeRange ? d.timeRange[0] + (d.timeRange[1] - d.timeRange[0]) * 0.3 : 0;
    s.patchTimeline({ mode: 'play', playing: false });
    globalThis.__3dheat_engine.seek?.(t);
    globalThis.__3dheat_engine.frameDataset(true);
    return { rows: d?.count, level: s.level?.name, playhead: t };
  });
  await sleep(4000);

  // ---- the follower: joins, follows the host (the shared stream)
  browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const hostMember = await (await browser.newContext()).newPage();
  await hostMember.goto(`http://127.0.0.1:${PORT}/`);
  await hostMember.waitForFunction(() => !!globalThis.__heat3dSession, null, { timeout: 60_000 });
  await hostMember.evaluate(({ port, token }) => globalThis.__heat3dSession.client.join({ url: `http://127.0.0.1:${port}`, name: 'host', hostToken: token }), { port: PORT, token: HOST_TOKEN });
  await hostMember.waitForFunction(() => globalThis.__heat3dSession.store.getState().state === 'joined', null, { timeout: 30_000 });
  const f = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  await f.goto(`http://127.0.0.1:${PORT}/`);
  await f.waitForFunction(() => !!globalThis.__heat3dSession && !!globalThis.__heat3dVideo?.client.view(), null, { timeout: 60_000 });
  await f.evaluate(({ port, pw }) => globalThis.__heat3dSession.client.join({ url: `http://127.0.0.1:${port}`, name: 'follower', password: pw }), { port: PORT, pw: PW });
  await f.waitForFunction(() => globalThis.__heat3dSession.store.getState().state === 'joined', null, { timeout: 30_000 });
  await f.evaluate(() => {
    const s = globalThis.__heat3dSession.store;
    const h = s.getState().members.find((m) => m.role === 'host');
    if (h) s.setState({ followPeer: h.id, followSource: 'peer' });
    void globalThis.__heat3dVideo.client.start(globalThis.__heat3dVideo.client.view());
  });
  await f.waitForFunction(() => ['on', 'failed'].includes(globalThis.__heat3dVideo.store.getState().state), null, { timeout: 30_000 });
  const vs = await f.evaluate(() => globalThis.__heat3dVideo.store.getState());
  if (vs.state !== 'on') throw new Error(`video: ${vs.reason} ${vs.detail}`);
  result.shared = vs.shared;
  await sleep(5000);

  // ---- the picture: the host's capture against the follower's frame
  const SMALL = 256;
  const count = (px, test) => {
    let n = 0;
    for (let i = 0; i < px.length; i += 4) if (test(px[i], px[i + 1], px[i + 2])) n++;
    return n;
  };
  const white = (r, g, b) => r > 215 && g > 215 && b > 215;
  const cool = (r, g, b) => b > 140 && b > r + 50;
  const warm = (r, g, b) => r > 150 && g < 120 && b < 90;
  const pictures = async (name) => {
    const shot = await page.evaluate(async (w) => {
      const c = await globalThis.__3dheat_engine.renderer.captureFrame();
      const big = new OffscreenCanvas(c.width, c.height);
      big.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(c.rgba.buffer, c.rgba.byteOffset, c.rgba.length), c.width, c.height), 0, 0);
      const h = Math.round((w * c.height) / c.width);
      const s = new OffscreenCanvas(w, h);
      s.getContext('2d').drawImage(big, 0, 0, w, h);
      const png = Array.from(new Uint8Array(await (await big.convertToBlob({ type: 'image/png' })).arrayBuffer()));
      return { w, h, px: Array.from(s.getContext('2d').getImageData(0, 0, w, h).data), png, size: [c.width, c.height] };
    }, SMALL);
    const fol = await f.evaluate(async (w) => {
      const v = document.querySelector('video.session-video');
      const h = Math.round((w * v.videoHeight) / v.videoWidth);
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      c.getContext('2d').drawImage(v, 0, 0, w, h);
      const big = document.createElement('canvas');
      big.width = v.videoWidth;
      big.height = v.videoHeight;
      big.getContext('2d').drawImage(v, 0, 0);
      const png = Array.from(new Uint8Array(await (await new Promise((r) => big.toBlob(r, 'image/png'))).arrayBuffer()));
      return { w, h, px: Array.from(c.getContext('2d').getImageData(0, 0, w, h).data), png, size: [v.videoWidth, v.videoHeight] };
    }, SMALL);
    const out = { hostSize: shot.size, followerSize: fol.size };
    if (shot.h === fol.h) {
      let d = 0;
      for (let i = 0; i < shot.px.length; i += 4) for (let k = 0; k < 3; k++) d += Math.abs(shot.px[i + k] - fol.px[i + k]);
      out.meanDiff = +(d / ((shot.px.length / 4) * 3)).toFixed(2);
    }
    out.white = { host: count(shot.px, white), follower: count(fol.px, white) };
    out.blue = { host: count(shot.px, cool), follower: count(fol.px, cool) };
    out.warm = { host: count(shot.px, warm), follower: count(fol.px, warm) };
    if (screens) {
      mkdirSync(screens, { recursive: true });
      writeFileSync(join(screens, `${name}-host.png`), Buffer.from(shot.png));
      writeFileSync(join(screens, `${name}-follower.png`), Buffer.from(fol.png));
    }
    return out;
  };
  result.picture = await pictures('replay');

  // ---- the labels: the host's, found on the follower's page by their words
  // Each label's point in the picture: the host's from what its page sends (its camera), the
  // follower's where its page put it over the video.
  const hostLabels = await page.evaluate(() => {
    const e = globalThis.__3dheat_engine;
    const W = e.canvas.clientWidth;
    const H = e.canvas.clientHeight;
    const out = [];
    for (const l of globalThis.__heat3dVideoLabels?.collect() ?? []) {
      if (!l.t || l.q) continue;
      const s = e.project(l.p[0], l.p[1], l.p[2]);
      if (s && s.x > 0 && s.y > 0 && s.x < W && s.y < H) out.push({ t: l.t, k: l.k, u: s.x / W, v: s.y / H });
    }
    return out;
  });
  const folLabels = await f.evaluate(() => {
    const v = document.querySelector('video.session-video');
    const c = globalThis.__heat3dVideo.client.view().canvas;
    const W = c.clientWidth;
    const H = c.clientHeight;
    const k = Math.min(W / v.videoWidth, H / v.videoHeight);
    const bw = v.videoWidth * k;
    const bh = v.videoHeight * k;
    const out = [];
    for (const el of document.querySelectorAll('.video-labels div > div')) {
      if (el.style.display === 'none' || !el.textContent || !el.dataset.at) continue;
      const [x, y] = el.dataset.at.split(',').map(Number);
      out.push({ t: el.textContent, k: el.className, u: (x - (W - bw) / 2) / bw, v: (y - (H - bh) / 2) / bh });
    }
    return out;
  });
  let worst = 0;
  let found = 0;
  for (const h of hostLabels) {
    const g = folLabels.find((x) => x.t === h.t && x.k === h.k);
    if (!g) continue;
    found++;
    worst = Math.max(worst, Math.hypot(g.u - h.u, g.v - h.v));
  }
  result.labels = { host: hostLabels.length, follower: folLabels.length, matched: found, worstGap: +worst.toFixed(4), kinds: [...new Set(hostLabels.map((l) => l.k.split(' ')[0]))] };

  // ---- marks and the pointer, on the follower's page, at points of the match
  const points = await page.evaluate(() => {
    const d = globalThis.__3dheat_engine.dataset ?? null;
    const e = globalThis.__3dheat_engine;
    const W = e.canvas.clientWidth;
    const H = e.canvas.clientHeight;
    const out = [];
    const n = d?.count ?? 0;
    for (const f of [0.15, 0.4, 0.65, 0.9]) {
      const i = Math.floor(n * f);
      const p = { x: d.px[i], y: d.py[i], z: d.pz[i] };
      const s = e.project(p.x, p.y, p.z);
      if (s && s.x > 0 && s.y > 0 && s.x < W && s.y < H) out.push({ p, u: s.x / W, v: s.y / H });
    }
    return out;
  });
  const marks = await f.evaluate(async (points) => {
    const m = globalThis.__heat3dSession.marks.getState();
    const ids = points.map((q, i) => m.addPin(q.p, `probe ${i}`, 'probe', 'probe-key'));
    await new Promise((r) => setTimeout(r, 1500));
    const v = document.querySelector('video.session-video');
    const c = globalThis.__heat3dVideo.client.view().canvas;
    const W = c.clientWidth;
    const H = c.clientHeight;
    const k = Math.min(W / v.videoWidth, H / v.videoHeight);
    const bw = v.videoWidth * k;
    const bh = v.videoHeight * k;
    const at = [];
    for (const g of document.querySelectorAll('svg.session-marks g')) {
      const t = g.lastChild?.textContent ?? '';
      const mm = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(g.getAttribute('transform') ?? '');
      const i = Number(/probe (\d+)/.exec(t)?.[1]);
      if (mm && Number.isFinite(i)) at[i] = { u: (+mm[1] - (W - bw) / 2) / bw, v: (+mm[2] - (H - bh) / 2) / bh };
    }
    // The pointer: the host member's, at the first point.
    const s = globalThis.__heat3dSession;
    const h = s.store.getState().members.find((x) => x.role === 'host');
    let pointer = null;
    if (h && points[0]) {
      const pr = s.presence.get(h.id) ?? { pose: { position: { x: 0, y: 100, z: 0 }, forward: { x: 0, y: -1, z: 0 }, fov: 50, aspect: 1.6, ortho: false, orthoHeight: 0 }, tab: '', mode: '', at: performance.now() };
      s.presence.set(h.id, { ...pr, cursor: points[0].p, at: performance.now(), cursorMoved: performance.now() });
      await new Promise((r) => setTimeout(r, 800));
      const tip = document.querySelector('svg.session-presence circle.peer-tip');
      const cx = tip ? Number(tip.getAttribute('cx')) : NaN;
      const cy = tip ? Number(tip.getAttribute('cy')) : NaN;
      if (Number.isFinite(cx)) pointer = { u: (cx - (W - bw) / 2) / bw, v: (cy - (H - bh) / 2) / bh };
    }
    ids.forEach((id) => m.remove(id));
    return { at, pointer };
  }, points);
  let mw = 0;
  points.forEach((q, i) => {
    const a = marks.at[i];
    if (a) mw = Math.max(mw, Math.hypot(a.u - q.u, a.v - q.v));
  });
  result.marks = { points: points.length, drawn: marks.at.filter(Boolean).length, worstGap: +mw.toFixed(4) };
  if (marks.pointer && points[0]) result.pointer = { gap: +Math.hypot(marks.pointer.u - points[0].u, marks.pointer.v - points[0].v).toFixed(4) };
  else result.pointer = null;

  // ---- the whole map in the heat view: the spawn marks and the sites' outlines
  await page.evaluate(async () => {
    const s = (await globalThis.__heat3dNative.store()).getState();
    s.setMode('heat-simple');
    s.patchTimeline({ mode: 'all' });
    globalThis.__3dheat_engine.frameDataset(true);
  });
  await sleep(5000);
  result.map = await pictures('map');

  if (screens) {
    mkdirSync(screens, { recursive: true });
    await f.screenshot({ path: join(screens, 'overlays-follower-page.png') });
  }
} catch (e) {
  result.error = String(e?.stack ?? e);
  result.log = log.slice(-1500);
} finally {
  await browser?.close().catch(() => {});
  await host?.close().catch(() => {});
  app.kill();
  vite.kill();
}
await sleep(2000);
try {
  rmSync(state, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
} catch {
  /* left for the system's temp cleanup */
}
console.log(JSON.stringify(result, null, 1));
