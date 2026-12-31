/**
 * The video fallback (Stage 8) on a real match: does a member's video show what the host's view
 * shows, and do the words and marks over it sit where the picture has them?
 *
 *   node native/tools/probe-video-overlays.mjs --match <converted match, path without extension>
 *        --levels <levels folder> [--level <game>/<map>.glb] [--tag <name>] [--exe <3dheat-app.exe>]
 *        [--vite-port 5274] [--screens <folder>]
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
 *             words, at the same place in the picture: the largest gap, as a share of the picture,
 *             by kind; and a member with a camera of its own (turned away from the host's) shows
 *             labels the host's screen does not;
 *   marks     session pins the host member sets and a pointer at points of the match, on the
 *             follower's page, against where the host's camera puts those points: received, drawn,
 *             the largest gap; and whether a viewer's own pin is refused (viewers may not mark).
 *
 * Needs the real GPU (no game running) and the match and levels folder on this machine; they stay
 * here (the screens are written only where --screens says).
 */

import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { chromium } from '../../tools/browser-guard.mjs';
import { ownAppEnv, RELAY_OFF } from '../../tools/own-app-env.mjs';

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
const tag = arg('tag', 'match');
// A map from the levels folder by its path there (`<game>/<map>.glb`): picked by hand when the
// match does not name it.
const levelPath = arg('level', null);
const PW = 'probe overlays passphrase long';
const HOST_TOKEN = 'ef'.repeat(32);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!match || !levels) throw new Error('--match and --levels are required');
// Every file of the match: the table and its sidecars (`<base>.*`).
const files = readdirSync(dirname(match)).filter((f) => f.startsWith(`${basename(match)}.`)).map((f) => join(dirname(match), f));

const root = resolve(import.meta.dirname, '..', '..');
const vite = spawn(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), '--port', String(VITE), '--strictPort', '--host', '127.0.0.1'], { cwd: root, env: { ...process.env, HEAT3D_LEVELS: levels }, stdio: ['ignore', 'pipe', 'pipe'] });
const state = join(process.env.TEMP ?? '.', `heat3d-probe-overlays-${process.pid}`);
mkdirSync(state, { recursive: true });
const app = spawn(exe, ['--host', '--plain-http', '--port', String(PORT), '--host-token', HOST_TOKEN, '--password-env', 'HEAT3D_PROBE_PW', '--no-waiting-room', '--state-dir', state, '--no-update-check'], {
  env: { ...ownAppEnv(state), HEAT3D_PROBE_PW: PW, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${CDP}`, WEBVIEW2_USER_DATA_FOLDER: join(state, 'webview2') },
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
    // A level's file can be hundreds of megabytes: fetched from the dev server by the page itself, not
    // carried through the DevTools connection.
    if (u.pathname.endsWith('/file')) return r.continue({ url: `http://127.0.0.1:${VITE}${u.pathname}${u.search}` });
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
  // The host is asked whether the others may see what it made of its own matches: always yes here.
  await page.evaluate(() => setInterval(() => document.querySelector('[data-testid="out-yes"]')?.click(), 500));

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
  // The match's summary (objectives, zones, rounds) on its own, as the loader asks for it.
  const summary = files.find((f) => f.endsWith('.match.json'));
  if (summary) {
    await sleep(5000);
    await cdp.send('DOM.setFileInputFiles', { nodeId, files: [summary] });
    await page.evaluate(() => {
      const dt = new DataTransfer();
      for (const f of document.getElementById('__probe_files').files) dt.items.add(f);
      const at = document.querySelector('.stage') ?? document.body;
      at.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      at.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    await sleep(3000);
    await page.locator('button.primary', { hasText: /^Load$/ }).first().click({ timeout: 5_000 }).catch(() => {});
  }
  if (levelPath) {
    // The map by hand, from its game's folder picked in Map and background (a big map is read from the
    // disk by the page, not sent through the DevTools connection), then its map, Load.
    await sleep(5000);
    await page.locator('text=Map and background').first().click();
    await sleep(1500);
    const pick = await cdp.send('DOM.querySelector', { nodeId: (await cdp.send('DOM.getDocument', { depth: -1 })).root.nodeId, selector: 'input[type=file][webkitdirectory]' });
    await cdp.send('DOM.setFileInputFiles', { nodeId: pick.nodeId, files: [join(levels, levelPath.split('/')[0])] });
    await page.waitForFunction(() => (document.querySelector('[data-catalog-map]')?.options.length ?? 0) > 0, null, { timeout: 60_000 });
    await page.selectOption('[data-catalog-game]', levelPath.split('/')[0]).catch(() => {});
    await sleep(500);
    const value = await page.evaluate((want) => [...document.querySelector('[data-catalog-map]').options].map((o) => o.value).find((v) => v.endsWith(want.split('/').pop())), levelPath);
    if (!value) throw new Error(`no ${levelPath} in the levels folder`);
    await page.selectOption('[data-catalog-map]', value);
    await page.locator('[data-catalog-load]').click({ timeout: 10_000 });
  }
  // (A predicate that awaits returns a promise, always true: the store is fetched once, then looked at.)
  await page.evaluate(async () => (globalThis.__probeStore = await globalThis.__heat3dNative.store()));
  // A map when there is one for the match (the objectives come from the match's summary either way).
  await page.waitForFunction(() => !!globalThis.__probeStore.getState().level, null, { timeout: levelPath ? 180_000 : 60_000, polling: 500 }).catch(() => {});
  await sleep(3000);
  // The replay, the units' ranges on, at a moment with players about; the camera framing the match.
  result.setup = await page.evaluate(async () => {
    const s = (await globalThis.__heat3dNative.store()).getState();
    const r = (await globalThis.__heat3dNative.replayStore()).getState();
    s.setMode('team');
    r.setRanges({ on: true, weapons: true, units: 'all', maxUnits: 6 });
    // The units' names over them (a figure overlay labels only when asked); the tactical words:
    // every pair of foes in range with its distance, the locks with theirs.
    (await globalThis.__heat3dNative.replayStore()).setState({ labels: true, overlayLabels: true });
    r.setAids({ engagements: 'all', engageBy: 'range', engagementRange: 3000, locks: 'all', lockLabels: true });
    const d = s.dataset;
    const t = d?.timeRange ? d.timeRange[0] + (d.timeRange[1] - d.timeRange[0]) * 0.3 : 0;
    s.patchTimeline({ mode: 'play', playing: false });
    globalThis.__3dheat_engine.seek?.(t);
    globalThis.__3dheat_engine.frameDataset(true);
    return { rows: d?.count, level: s.level?.name ?? null, objectives: globalThis.__3dheat_engine.objectiveDraw?.labels?.length ?? 0, playhead: t };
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
      writeFileSync(join(screens, `${tag}-${name}-host.png`), Buffer.from(shot.png));
      writeFileSync(join(screens, `${tag}-${name}-follower.png`), Buffer.from(fol.png));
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
      out.push({ t: l.t, k: l.k, u: s ? s.x / W : -1, v: s ? s.y / H : -1 });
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
  // On the host's screen only (the follower's picture is the host's view).
  const inView = hostLabels.filter((h) => h.u >= 0 && h.u <= 1 && h.v >= 0 && h.v <= 1);
  const byKind = {};
  for (const h of inView) {
    const kind = h.k.split(' ')[0];
    const e = (byKind[kind] ??= { host: 0, matched: 0, worstGap: 0 });
    e.host++;
    // The nearest of the same words and kind (several labels may say the same).
    let g = null;
    for (const x of folLabels) if (x.t === h.t && x.k === h.k && (!g || Math.hypot(x.u - h.u, x.v - h.v) < Math.hypot(g.u - h.u, g.v - h.v))) g = x;
    if (!g) continue;
    e.matched++;
    e.worstGap = +Math.max(e.worstGap, Math.hypot(g.u - h.u, g.v - h.v)).toFixed(4);
  }
  result.labels = { sent: hostLabels.length, inView: inView.length, follower: folLabels.length, byKind };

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
  // The pins set by the host member (a viewer, as the follower joined, may not set marks: the session
  // takes its pins back, and the probe counted 0 drawn), through the session to the follower.
  const pinIds = await hostMember.evaluate(
    (points) => points.map((q, i) => globalThis.__heat3dSession.marks.getState().addPin(q.p, `probe ${i}`, 'probe', globalThis.__heat3dSession.browserKey?.() ?? 'probe-key')),
    points,
  );
  // The follower's own pin, as a viewer: kept or taken back by the session.
  const viewerPin = await f.evaluate(() => globalThis.__heat3dSession.marks.getState().addPin({ x: 0, y: 0, z: 0 }, 'viewer pin', 'follower', 'viewer-key'));
  await sleep(1500);
  const marks = await f.evaluate(async ({ points, viewerPin }) => {
    const doc = globalThis.__heat3dSession.marks.getState().doc;
    const ownKept = doc.pins.some((p) => p.id === viewerPin);
    const received = doc.pins.filter((p) => /^probe \d+$/.test(p.text)).length;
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
    return { at, pointer, received, ownKept };
  }, { points, viewerPin });
  await hostMember.evaluate((ids) => ids.forEach((id) => globalThis.__heat3dSession.marks.getState().remove(id)), pinIds);
  let mw = 0;
  points.forEach((q, i) => {
    const a = marks.at[i];
    if (a) mw = Math.max(mw, Math.hypot(a.u - q.u, a.v - q.v));
  });
  // received: the host's pins in the follower's marks; drawn: those over its video; viewerPinKept: a viewer's own pin (false: the session refused it).
  result.marks = { points: points.length, received: marks.received, drawn: marks.at.filter(Boolean).length, worstGap: +mw.toFixed(4), viewerPinKept: marks.ownKept };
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

  // ---- a member with a camera of its own, turned half round from the host's: labels the host's screen has not
  const own = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  await own.goto(`http://127.0.0.1:${PORT}/`);
  await own.waitForFunction(() => !!globalThis.__heat3dSession && !!globalThis.__heat3dVideo?.client.view(), null, { timeout: 60_000 });
  await own.evaluate(({ port, pw }) => globalThis.__heat3dSession.client.join({ url: `http://127.0.0.1:${port}`, name: 'own', password: pw }), { port: PORT, pw: PW });
  await own.waitForFunction(() => globalThis.__heat3dSession.store.getState().state === 'joined', null, { timeout: 30_000 });
  // Its camera on the whole match (the host's framing), the host's moved in close on a corner of it:
  // the member's labels the host's screen no longer has.
  const pose = await page.evaluate(() => {
    const e = globalThis.__3dheat_engine;
    const p = e.cameraPose();
    const b = e.dataset?.bounds;
    const c = b ? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, z: (b.minZ + b.maxZ) / 2 } : { x: 0, y: 0, z: 0 };
    const near = { x: c.x + (p.position.x - c.x) * 0.15, y: c.y + (p.position.y - c.y) * 0.15, z: c.z + (p.position.z - c.z) * 0.15 };
    const fwd = { x: (b ? b.minX : c.x) - near.x, y: c.y - near.y, z: (b ? b.minZ : c.z) - near.z };
    e.setCameraPose(near, fwd);
    return { position: p.position, forward: p.forward };
  });
  await sleep(2000);
  const hostNow = await page.evaluate(() => {
    const e = globalThis.__3dheat_engine;
    const W = e.canvas.clientWidth;
    const H = e.canvas.clientHeight;
    return (globalThis.__heat3dVideoLabels?.collect() ?? [])
      .filter((l) => {
        if (!l.t || l.q || l.s) return false;
        const s = e.project(l.p[0], l.p[1], l.p[2]);
        return s && s.x >= 0 && s.y >= 0 && s.x <= W && s.y <= H;
      })
      .map((l) => l.t);
  });
  await own.evaluate((pose) => {
    const s = globalThis.__heat3dSession.store;
    s.setState({ sync: { ...s.getState().sync, camera: false }, followPeer: null, followSource: null });
    const e = globalThis.__heat3dVideo.client.view();
    e.setCameraPose(pose.position, pose.forward);
    void globalThis.__heat3dVideo.client.start(e);
  }, pose);
  await own.waitForFunction(() => ['on', 'failed'].includes(globalThis.__heat3dVideo.store.getState().state), null, { timeout: 30_000 });
  await sleep(4000);
  const ownLabels = await own.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('.video-labels div > div')) if (el.style.display !== 'none' && el.textContent) out.push(el.textContent);
    return out;
  });
  const hostOn = new Set(hostNow);
  result.ownView = { state: await own.evaluate(() => globalThis.__heat3dVideo.store.getState().state), shown: ownLabels.length, notOnHostScreen: ownLabels.filter((t) => !hostOn.has(t)).length };
  if (screens) await own.screenshot({ path: join(screens, `${tag}-own-page.png`) });

  if (screens) {
    mkdirSync(screens, { recursive: true });
    await f.screenshot({ path: join(screens, `${tag}-follower-page.png`) });
  }
  // The link as the host sees it (FEC share and bytes, members whose UDP is blocked) and the
  // follower's (the way it takes: slowPath = TCP).
  const hs = await hostMember.evaluate((port) =>
    fetch(`http://127.0.0.1:${port}/__heat3d/video/stats`, { method: 'POST', headers: { Authorization: `Bearer ${globalThis.__heat3dSession.client.token()}` } })
      .then((r) => r.json())
      .catch((e) => ({ error: String(e) })),
  PORT);
  result.link = {
    udpBlocked: hs.udpBlocked ?? hs.error,
    streams: (hs.streams ?? []).map((s) => ({ shared: s.shared, sentKbps: s.stats?.sentKbps, fecKbps: s.stats?.fecKbps, fecRate: s.stats?.fecRate, estimateKbps: s.stats?.estimateKbps })),
    follower: await f.evaluate(() => {
      const s = globalThis.__heat3dVideo.store.getState().stats;
      return s && { codec: s.codec, fps: s.fps, kbps: s.kbps, slowPath: s.slowPath };
    }),
  };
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
