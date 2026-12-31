/**
 * The video fallback (Stage 8) end to end on this machine.
 *
 *   node native/tools/probe-video.mjs --dir <rowceiling folder> [--rows 10] [--members 1,4]
 *        [--shared 10] [--seconds 10] [--exe <3dheat-app.exe>] [--port 7979] [--screens <folder>] [--trace]
 *
 * Starts the built app hosting a session beside its window (`--host`, loopback only: no
 * firewall prompt), switches its native viewport on and loads the row-ceiling tables as
 * `probe-native-viewport.mjs` does, then joins headless Chromium members (playwright) with
 * the password and puts each in video mode. The host orbits its camera with the timeline
 * playing; each member turns its own camera twice a second. Measured:
 *
 *   camera to picture  each member's camera send time to the expected display time of the
 *                      first frame drawn from it (requestVideoFrameCallback, the frame
 *                      matched by its RTP time to what the host announced on the channel):
 *                      glass to glass less the input device and the screen's scan-out
 *   encode / draw      the host's encode time per frame, and its draw + convert + read-back
 *   host frames        the viewport's present intervals (p50/p99/max) with no stream, then
 *                      with N streams, the same orbit (the no-frame-drops rule)
 *   bandwidth          received kbit/s per member (getStats), and what the host sent
 *
 * --shared N: a last run with N members following the host (one shared stream) beside the last
 * count's own views; they keep their cameras still.
 * --screens: the first member's page with the video, and with the session panel open, as PNG.
 * --codec h264|av1|h265: the members' browsers offer only that codec (the codecs the page
 *   would rank after H.264, tested on their own).
 * --channel msedge: the members in Edge instead of Playwright's Chromium (Edge decodes H.265).
 * --browser-args a,b: more switches for the members' browsers.
 * --member-gpu hw|webgl|soft: the members' pages with WebGPU, two to a browser (hw, the default);
 *   WebGL2 on the GPU, one page a browser (webgl: several headless browsers sharing WebGPU lost it
 *   and crashed); or all in software (soft: costs this PC's processor, which the host needs).
 * --trace: the viewport notes the governor's figures every 5 s (`HEAT3D_VIDEO_TRACE`), in the
 * result's `viewportLog`. The app runs with a WebView2 profile of its own per run (a second
 * start next to a profile still in use fails with 0x8007139F), removed after.
 *
 * Needs the real GPU: check nothing else uses it (a game) first; numbers taken during a game
 * are a smoke check only. Windows (WebView2's DevTools port).
 */

import { spawn } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from '../../tools/browser-guard.mjs';
import { ownAppEnv, RELAY_OFF } from '../../tools/own-app-env.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const target = process.env.CARGO_TARGET_DIR ?? resolve(import.meta.dirname, '..', 'target');
const exe = arg('exe', join(target, 'release', '3dheat-app.exe'));
const dir = arg('dir', null);
const rows = Number(arg('rows', 10)) * 1e6;
const memberCounts = String(arg('members', '1,4')).split(',').map(Number);
// Members who follow the host (one shared stream), in a last run beside the last count's own views.
const shared = Number(arg('shared', 0));
const plan = memberCounts.map((own) => ({ own, shared: 0 }));
if (shared > 0) plan.push({ own: memberCounts[memberCounts.length - 1] ?? 0, shared });
const secs = Number(arg('seconds', 10));
const PORT = Number(arg('port', 7979));
const CDP = Number(arg('cdp', 9337));
const screens = arg('screens', null);
const onlyCodec = arg('codec', null);
const channel = arg('channel', undefined);
// More switches for the members' browsers, comma-separated (e.g. --disable-accelerated-video-decode).
const extraArgs = String(arg('browser-args', '')).split(',').filter(Boolean);
// --member-gpu soft: the members' pages draw in software (no WebGPU, SwiftShader WebGL), one page a
// browser - as a weak device watching as video; several headless browsers sharing the GPU's WebGPU
// lost it ("external Instance reference no longer exists") and crashed.
const memberGpu = arg('member-gpu', 'hw');
const softMembers = memberGpu === 'soft';
const perBrowser = memberGpu === 'hw' ? 2 : 1;
const PER_FILE = 10_000_000;
const PW = 'probe video passphrase long';
const HOST_TOKEN = 'ab'.repeat(32);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!dir) throw new Error('--dir is required');

function files(n) {
  const base = join(dir, `wide-${PER_FILE}-8.parquet`);
  if (!existsSync(base)) throw new Error(`no ${base}: run tools/probe-row-ceiling.mjs --dir ${dir} first`);
  const list = [];
  for (let i = 0; i < Math.ceil(n / PER_FILE); i++) {
    const p = i === 0 ? base : join(dir, `wide-${PER_FILE}-8-${i}.parquet`);
    if (!existsSync(p)) linkSync(base, p);
    list.push(p);
  }
  return list;
}

const stats = (a, skip = 0) => {
  const s = a.slice(skip).sort((x, y) => x - y);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
  return s.length ? { n: s.length, p50: +q(0.5).toFixed(2), p95: +q(0.95).toFixed(2), p99: +q(0.99).toFixed(2), max: +s[s.length - 1].toFixed(2), over25: s.filter((x) => x > 25).length } : null;
};

const state = join(process.env.TEMP ?? '.', `heat3d-probe-video-${process.pid}`);
mkdirSync(state, { recursive: true });
const app = spawn(exe, ['--host', '--plain-http', '--port', String(PORT), '--host-token', HOST_TOKEN, '--password-env', 'HEAT3D_PROBE_PW', '--no-waiting-room', '--max-per-addr', '64', '--max-clients', '64', '--state-dir', state, '--no-update-check'], {
  env: { ...ownAppEnv(state), HEAT3D_PROBE_PW: PW, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${CDP}`, WEBVIEW2_USER_DATA_FOLDER: join(state, `webview2-${CDP}`), HEAT3D_VIEWPORT_LOG: join(state, "viewport.log"), ...(process.argv.includes("--trace") ? { HEAT3D_VIDEO_TRACE: "1" } : {}) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
app.stdout.on('data', (d) => (log += d));
app.stderr.on('data', (d) => (log += d));
let host;
let members;
const result = { rows, runs: [] };
try {
  for (const until = Date.now() + 120_000; !host && Date.now() < until; ) {
    try {
      host = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`);
    } catch {
      await sleep(200);
    }
  }
  if (!host) throw new Error(`no DevTools port: ${log}`);
  let page;
  for (let i = 0; i < 300 && !page; i++) {
    page = host.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost|127\.0\.0\.1/.test(p.url()));
    if (!page) await sleep(100);
  }
  await page.waitForFunction(() => !!globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none', null, { timeout: 60_000 });
  await page.evaluate(() => localStorage.setItem('heat3d.nativeViewport', 'on'));
  await page.reload();
  await page.waitForFunction(() => !!globalThis.__heat3dNative && globalThis.__3dheat_engine?.live?.backend === 'native', null, { timeout: 60_000 });
  // The host is asked whether the others may see what it made of its own matches: always yes here.
  await page.evaluate(() => setInterval(() => document.querySelector('[data-testid="out-yes"]')?.click(), 500));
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
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: files(rows) });
  const extra = Array.from({ length: 8 }, (_, i) => `m${i}`);
  const mapping = {
    x: 'x', y: 'y', z: 'z', time: 'time', personId: 'player', teamId: 'team', extra: ['m0'], onDemand: extra.slice(1),
    extraNumeric: Object.fromEntries(extra.map((c) => [c, true])),
    axes: { up: 'z', flipX: false, flipY: false, flipZ: false, scale: 1 },
  };
  result.load = await page.evaluate(async (m) => {
    const eng = globalThis.__3dheat_engine;
    const t0 = performance.now();
    const r = await globalThis.__heat3dNative.loadFiles([...document.getElementById('__probe_files').files], 1, m, true);
    const until = performance.now() + 600_000;
    await new Promise((res) => setTimeout(res, 300));
    while (performance.now() < until && (eng.live.residentRows + eng.live.droppedRows < r.rows || eng.renderer.dataPending)) await new Promise((res) => setTimeout(res, 20));
    eng.camera.setOrientationDegrees(30, -40);
    eng.frameDataset(true);
    return { rows: r.rows, ms: Math.round(performance.now() - t0) };
  }, mapping);

  /** The host orbiting with the timeline playing for `s` seconds; the viewport's present intervals. */
  const hostOrbit = (s) =>
    page.evaluate(async (s) => {
      const useStore = await globalThis.__heat3dNative.store();
      const eng = globalThis.__3dheat_engine;
      useStore.getState().patchBudget({ adaptive: true, exact: true, targetFps: 60, heatScale: 1 });
      await globalThis.__heat3dNative.play(true);
      if (eng.renderer.times) await eng.renderer.times();
      const dts = [];
      let last = performance.now();
      const until = last + s * 1000;
      while (performance.now() < until) {
        eng.camera.setOrientationDegrees(eng.camera.yawDegrees + 0.3, eng.camera.pitchDegrees);
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        dts.push(now - last);
        last = now;
      }
      await globalThis.__heat3dNative.play(false);
      const native = eng.renderer.times ? await eng.renderer.times() : null;
      return { page: dts, present: native?.intervals ?? [] };
    }, s);

  const base = await hostOrbit(secs);
  result.baseline = { page: stats(base.page, 30), present: stats(base.present, 30) };

  /**
   * The host's own picture against a follower's video of it (the same camera), both cut to 192 px
   * wide: mean difference per channel (0-255) and the share of heat-coloured pixels in each; an own
   * view's share too. The host stands still for it (the orbit is over).
   */
  const SMALL = 192;
  const heatShare = (px) => {
    let n = 0;
    for (let i = 0; i < px.length; i += 4) {
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
      if (Math.max(r, g, b) - Math.min(r, g, b) > 60 && Math.max(r, g, b) > 90) n++;
    }
    return n / (px.length / 4);
  };
  const compare = async (follower, own) => {
    await sleep(2500);
    const host = await page.evaluate(async (w) => {
      const f = await globalThis.__3dheat_engine.renderer.captureFrame?.();
      if (!f) return null;
      const big = new OffscreenCanvas(f.width, f.height);
      big.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(f.rgba.buffer, f.rgba.byteOffset, f.rgba.length), f.width, f.height), 0, 0);
      const h = Math.round((w * f.height) / f.width);
      const c = new OffscreenCanvas(w, h);
      c.getContext('2d').drawImage(big, 0, 0, w, h);
      const px = Array.from(c.getContext('2d').getImageData(0, 0, w, h).data);
      const blob = await big.convertToBlob({ type: 'image/png' });
      const png = Array.from(new Uint8Array(await blob.arrayBuffer()));
      return { w, h, px, png, size: [f.width, f.height] };
    }, SMALL);
    const grab = (p, w) =>
      p.evaluate(async (w) => {
        const v = document.querySelector('video.session-video');
        if (!v || !v.videoWidth) return null;
        const h = Math.round((w * v.videoHeight) / v.videoWidth);
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        c.getContext('2d').drawImage(v, 0, 0, w, h);
        const px = Array.from(c.getContext('2d').getImageData(0, 0, w, h).data);
        const big = document.createElement('canvas');
        big.width = v.videoWidth;
        big.height = v.videoHeight;
        big.getContext('2d').drawImage(v, 0, 0);
        const png = Array.from(new Uint8Array(await (await new Promise((r) => big.toBlob(r, 'image/png'))).arrayBuffer()));
        return { w, h, px, png, size: [v.videoWidth, v.videoHeight] };
      }, w);
    const fol = await grab(follower, SMALL);
    const mine = await grab(own, SMALL);
    const out = { hostSize: host?.size, followerSize: fol?.size };
    if (screens) {
      mkdirSync(screens, { recursive: true });
      if (host) writeFileSync(join(screens, 'host-capture.png'), Buffer.from(host.png));
      if (fol) writeFileSync(join(screens, 'follower-frame.png'), Buffer.from(fol.png));
      if (mine) writeFileSync(join(screens, 'own-frame.png'), Buffer.from(mine.png));
    }
    if (host && fol && host.h === fol.h) {
      let d = 0;
      for (let i = 0; i < host.px.length; i += 4) for (let k = 0; k < 3; k++) d += Math.abs(host.px[i + k] - fol.px[i + k]);
      out.meanDiff = +(d / ((host.px.length / 4) * 3)).toFixed(2);
    } else out.meanDiff = null;
    out.heatShare = { host: host && +heatShare(host.px).toFixed(4), follower: fol && +heatShare(fol.px).toFixed(4), own: mine && +heatShare(mine.px).toFixed(4) };
    return out;
  };

  // Members in browsers of at most two pages each (each browser kept to two renderer processes:
  // more pages in one renderer crash it).
  // --member-gpu webgl: the GPU without WebGPU (WebGL2), one page a browser.
  const gpuArgs = softMembers ? ['--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-features=WebGPU'] : memberGpu === 'webgl' ? ['--disable-features=WebGPU'] : ['--enable-unsafe-webgpu'];
  const launch = () => chromium.launch({ headless: true, channel, args: ['--autoplay-policy=no-user-gesture-required', ...gpuArgs, '--renderer-process-limit=2', '--num-raster-threads=2', ...(onlyCodec === 'h265' ? ['--enable-features=WebRtcAllowH265Receive,PlatformHEVCDecoderSupport'] : []), ...extraArgs] });
  const browsers = [];
  members = { close: () => Promise.all(browsers.map((b) => b.close().catch(() => {}))) };
  // Slot 0: the host's own member page (with --shared); then one per two members.
  const browserAt = async (k) => (browsers[k] ??= await launch());
  const browser = await browserAt(0);
  if (shared > 0) {
    // The host in the session as a member with the host's role, for the followers to follow (the shared
    // stream draws the native viewport's camera whoever stands for the host here).
    const hp = await (await browser.newContext()).newPage();
    await hp.goto(`http://127.0.0.1:${PORT}/`);
    await hp.waitForFunction(() => !!globalThis.__heat3dSession, null, { timeout: 60_000 });
    await hp.evaluate(({ port, token }) => globalThis.__heat3dSession.client.join({ url: `http://127.0.0.1:${port}`, name: 'host', hostToken: token }), { port: PORT, token: HOST_TOKEN });
    await hp.waitForFunction(() => globalThis.__heat3dSession.store.getState().state === 'joined', null, { timeout: 30_000 }).catch(() => {});
    result.hostMember = await hp.evaluate(() => globalThis.__heat3dSession.store.getState().role);
  }
  for (const run of plan) {
    const n = run.own + run.shared;
    const contexts = [];
    const contextFor = async (i) => {
      const k = Math.floor(i / perBrowser);
      if (contexts[k]) return contexts[k];
      const ctx = await (await browserAt(k + (shared > 0 ? 1 : 0))).newContext({ viewport: { width: 1280, height: 720 } });
      contexts[k] = ctx;
      if (onlyCodec) await onlyThat(ctx);
      return ctx;
    };
    const onlyThat = (ctx) =>
      ctx.addInitScript((c) => {
        const get = RTCRtpReceiver.getCapabilities.bind(RTCRtpReceiver);
        RTCRtpReceiver.getCapabilities = (kind) => {
          const r = get(kind);
          if (kind === 'video' && r) r.codecs = r.codecs.filter((x) => x.mimeType.toLowerCase() === `video/${c}` || /rtx|red|ulpfec/i.test(x.mimeType));
          return r;
        };
      }, onlyCodec);
    const pages = [];
    for (let i = 0; i < n; i++) {
      const follower = i >= run.own;
      const p = await (await contextFor(i)).newPage();
      // A member page's last words, for a page that crashes.
      const said = [];
      p.on('console', (m) => said.push(`${m.type()}: ${m.text().slice(0, 200)}`) > 30 && said.shift());
      p.on('pageerror', (e) => said.push(`error: ${String(e).slice(0, 200)}`));
      p.on('crash', () => (result.crashes ??= []).push({ member: i, run: run.own + run.shared, said: said.slice(-12) }));
      await p.goto(`http://127.0.0.1:${PORT}/`);
      await p.waitForFunction(() => !!globalThis.__heat3dSession && !!globalThis.__heat3dVideo?.client.view(), null, { timeout: 60_000 });
      await p.evaluate(({ port, pw, i }) => globalThis.__heat3dSession.client.join({ url: `http://127.0.0.1:${port}`, name: `m${i}`, password: pw }), { port: PORT, pw: PW, i });
      await p.waitForFunction(() => globalThis.__heat3dSession.store.getState().state === 'joined', null, { timeout: 30_000 });
      await p.evaluate((follower) => {
        const s = globalThis.__heat3dSession.store;
        if (follower) {
          // Follows the host: the shared stream of the host's view.
          const h = s.getState().members.find((m) => m.role === 'host');
          if (h) s.setState({ followPeer: h.id, followSource: 'peer' });
        } else {
          // A view of its own: the session's camera sync (on by default) off.
          s.setState({ sync: { ...s.getState().sync, camera: false }, followPeer: null, followSource: null });
        }
        const e = globalThis.__heat3dVideo.client.view();
        e.camera.setOrientationDegrees(30, -40);
        void globalThis.__heat3dVideo.client.start(e);
      }, follower);
      await p.waitForFunction(() => ['on', 'failed'].includes(globalThis.__heat3dVideo.store.getState().state), null, { timeout: 30_000 });
      const st = await p.evaluate(() => globalThis.__heat3dVideo.store.getState());
      if (st.state !== 'on') {
        // The host's side: its backend and whether its viewport still answers.
        const hostSide = await page
          .evaluate(async () => ({ backend: globalThis.__3dheat_engine?.live?.backend, times: !!(await globalThis.__3dheat_engine?.renderer?.times?.()) }))
          .catch((e) => String(e));
        throw new Error(`member ${i}: ${st.reason} ${st.detail} host ${JSON.stringify(hostSide)}\n${log.slice(-2000)}`);
      }
      pages.push(p);
    }
    if (screens && run === plan[0]) {
      // What the first member sees: the host's picture in place of its own canvas, and the panel.
      mkdirSync(screens, { recursive: true });
      await sleep(2500);
      await pages[0].screenshot({ path: join(screens, 'member-video.png') });
      // Where the picture sits and whether it has frames: a screen without it says why.
      result.videoElement = await pages[0].evaluate(() => {
        const v = document.querySelector('video.session-video');
        if (!v) return null;
        const r = v.getBoundingClientRect();
        const c = v.previousElementSibling;
        return {
          rect: [r.x, r.y, r.width, r.height].map(Math.round),
          size: [v.videoWidth, v.videoHeight],
          paused: v.paused,
          readyState: v.readyState,
          display: getComputedStyle(v).display,
          visibility: getComputedStyle(v).visibility,
          parent: v.parentElement?.className ?? '',
          before: c ? `${c.tagName}.${c.className}` : '',
          topAtCentre: (() => {
            const e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return e ? `${e.tagName}.${e.className}` : '';
          })(),
        };
      });
      await pages[0].evaluate(() => globalThis.__heat3dSession.store.getState().setPanel(true));
      await sleep(1500);
      await pages[0].screenshot({ path: join(screens, 'member-panel.png') });
      await pages[0].evaluate(() => globalThis.__heat3dSession.store.getState().setPanel(false));
    }
    if (screens && run.shared > 0) {
      await sleep(2500);
      await pages[pages.length - 1].screenshot({ path: join(screens, 'follower-video.png') });
    }
    // Members turn their cameras twice a second while the host orbits.
    const turning = pages.map((p, i) =>
      p.evaluate(
        async ({ s, turn }) => {
          const e = globalThis.__heat3dVideo.client.view();
          const until = performance.now() + s * 1000;
          let k = 0;
          while (performance.now() < until) {
            if (turn) e.camera.setOrientationDegrees(30 + (k++ % 2 ? 25 : -25), -40);
            await new Promise((r) => setTimeout(r, 500));
          }
          // The browser's decoder for the stream (hardware or software, its name) and its own delay figures.
          let decoder = null;
          try {
            const st = await globalThis.__heat3dVideo.client.pc?.getStats();
            st?.forEach((r) => {
              if (r.type === 'inbound-rtp' && r.kind === 'video')
                decoder = { impl: r.decoderImplementation, powerEfficient: r.powerEfficientDecoder, decodeMs: r.framesDecoded ? +((r.totalDecodeTime / r.framesDecoded) * 1e3).toFixed(2) : null, jitterBufferMs: r.jitterBufferEmittedCount ? +((r.jitterBufferDelay / r.jitterBufferEmittedCount) * 1e3).toFixed(1) : null };
            });
          } catch {
            /* no statistics */
          }
          if (decoder) {
            const mc = await navigator.mediaCapabilities?.decodingInfo({ type: 'webrtc', video: { contentType: 'video/AV1', width: 1280, height: 720, framerate: 30, bitrate: 4_000_000 } }).catch(() => null);
            decoder.av1InHardware = !!mc?.supported && !!mc.powerEfficient;
          }
          return { ...globalThis.__heat3dVideo.client.measurements(), shared: globalThis.__heat3dVideo.store.getState().shared, decoder };
        },
        { s: secs + 2, turn: i < run.own },
      )
      // A member page that crashed is noted, not left to end the probe with the app still running.
      .catch((e) => ({ error: String(e).slice(0, 200), latencies: [], encodes: [], renders: [], stats: null })),
    );
    const orbit = await hostOrbit(secs);
    const got = await Promise.all(turning);
    if (run.shared > 0) result.compare = await compare(pages[pages.length - 1], pages[0]);
    result.runs.push({
      members: n,
      own: run.own,
      following: run.shared,
      present: stats(orbit.present, 30),
      page: stats(orbit.page, 30),
      cameraToPicture: stats(got.flatMap((g) => g.latencies)),
      perMember: got.map((g) => ({ shared: g.shared, error: g.error, decoder: g.decoder, ...g.stats, latency: stats(g.latencies) })),
      // The host's figures per frame, as it announced them on each member's channel.
      encodeMs: stats(got.flatMap((g) => g.encodes)),
      drawConvertReadbackMs: stats(got.flatMap((g) => g.renders)),
    });
    for (const p of pages) await p.evaluate(() => globalThis.__heat3dVideo.client.stop()).catch(() => {});
    await sleep(1500);
    for (const c of contexts) await c.close();
    await sleep(1500);
  }
} catch (e) {
  result.error = String(e?.stack ?? e);
} finally {
  await members?.close().catch(() => {});
  await host?.close().catch(() => {});
  app.kill();
}
result.log = log.slice(-1500);
try {
  result.viewportLog = readFileSync(join(state, 'viewport.log'), 'utf8').split('\n').filter(Boolean).slice(-40);
} catch {
  /* nothing noted */
}
// The app's state and its WebView2 profile (per run, so a second run never meets a folder still in use).
await sleep(2000);
try {
  rmSync(state, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
} catch {
  /* left for the system's temp cleanup */
}
console.log(JSON.stringify(result, null, 1));
