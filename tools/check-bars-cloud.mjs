/**
 * Bars and cloud gate: they stand still, stay on their lattice, keep their size at every zoom and do not drop frames.
 *
 * A synthetic match (`probe-capacity.mjs --write cs2`, a million rows unless `--rows` says otherwise) is shown as bars, then as a cloud, and
 * every frame the renderer draws is read back (`captureFrame`: the native viewport's own picture in the app, the canvas
 * in a browser). Parts:
 *
 *   follow    the exposure follow on, as users have it: every frame of a still camera after another shape, another width
 *             and moves of the camera, bars and cloud - the scale may glide once, one way, and then nothing changes;
 *             spots from a short time window to the whole match - the scale has to follow the heat there is
 *   flicker   a still camera, playback paused: consecutive frames must be the same (pixels that change)
 *   lattice   bars from straight above (a parallel view): every line between two bars lies on the bar lattice, which
 *             is fixed in the world (squares `w` apart, hexagons `w` across their flats, both anchored at the origin) -
 *             the distance of each dark line's middle to the nearest lattice line, in pixels (p90)
 *   motion    the same while the view pans by fractions of a pixel and turns: the lattice error of every frame
 *   play      the same while the match plays (bars come and go, their edges stay on the lattice)
 *   zoom      bars 40, 20, 10 and 5 pixels wide (the outlines fade out on small bars): the edges between colours against
 *             the lattice in pixels, and the share of one world rectangle the bars cover, against the closest zoom
 *   size      the bar width set to five values, then a step with the `]` key: each drawn exactly as wide as asked, on
 *             its lattice, its time to show and the worst frame while it builds
 *   cloud     the cloud: flicker at rest, a pan by whole pixels (the picture shifted back must match), its brightness
 *             over one world rectangle from three zooms; its hot places in the ramp's hot colours, as the spots'
 *   perf      frame times (p99, max) while the camera orbits, bars and cloud, against plain sprites on the same path
 *
 * All parts but `follow` hold the exposure (`followExposure` off): they judge the geometry on one scale.
 *
 *   node tools/check-bars-cloud.mjs --target app --exe <3dheat-app.exe> [--hidden | --at x,y]
 *   node tools/check-bars-cloud.mjs --target webgl2|webgpu [--url http://127.0.0.1:5273/ | --serve] [--software]
 *     --serve          starts its own dev server (port 5288) instead of --url (CI: `native.yml`)
 *     --rows <millions>  rows of the synthetic match (default 1; CI 0.2)
 *     --quick          fewer frames a part and an 800 x 450 picture (CI's software rendering)
 *     --dir <folder>   where the synthetic match is written (default: .bars-data beside the results)
 *     --out <folder>   results (bars-cloud.json, and with --shots the first frame of each part as PNG)
 *     --parts a,b      only these parts
 *     --style hexagons|columns   the bars' shape for the lattice parts (default both)
 *     --break exposure the scale made to waver by 2 % a few times a second: `follow` must fail (proof that it sees it)
 *     --shots          write pictures
 *
 * Exit 0: every part passed; 1: a part failed (printed with its numbers); 2: the run could not judge (nothing drawn,
 * no picture read back, the app did not start). Frame times are measured on a GPU only (`--software` skips them, and the size part does not judge its frames there).
 *
 * Synthetic data only. The app's run belongs in the release gate beside `check-figure-flicker.mjs`.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { ownAppEnv, RELAY_OFF } from './own-app-env.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const has = (name) => process.argv.includes(`--${name}`);
const TARGET = arg('target', 'app');
const OUT = resolve(arg('out', 'bars-cloud-results'));
const DIR = resolve(arg('dir', join(OUT, '..', '.bars-data')));
const PARTS = String(arg('parts', 'follow,flicker,lattice,motion,play,zoom,size,cloud,perf')).split(',');
const STYLES = arg('style', 'both') === 'both' ? ['columns', 'hexagons'] : [arg('style', 'hexagons')];
const SHOTS = has('shots');
const HIDDEN = has('hidden');
const SOFTWARE = has('software');
const [AT_X, AT_Y] = String(arg('at', '0,0')).split(',').map((v) => Math.round(Number(v) || 0));
/** `--quick`: CI's software rendering on a few cores - fewer frames a part, a smaller picture, and `--rows` lighter. */
const QUICK = has('quick');
const W = QUICK ? 800 : 1280;
const H = QUICK ? 450 : 720;
/** Rows of the synthetic match, millions. */
const MROWS = Number(arg('rows', '1'));
const PORT = Number(arg('port', 9344));
let URL = arg('url', 'http://127.0.0.1:5273/');
const EXE = arg('exe', null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The thresholds a part must keep. */
export const LIMITS = {
  /**
   * The exposure follow on, as users have it, a still camera (ms after the last change). The bars are metered over
   * the whole grid, so a camera move alone never moves their scale; another shape or width, and the cloud, may glide
   * once, one way, and then every frame is the same. Software renders a few frames a second and gets longer.
   */
  followMoveMs: 500,
  followSettleMs: 2500,
  followSettleSoftwareMs: 12000,
  /** Pixels that change between two frames of a still camera, at most. */
  flickerPixels: 0,
  /**
   * The lattice error's 90th percentile, pixels: the middle of each dark line between two bars (the faces' outlines
   * and the gap, two or three pixels together, its middle to a fraction of a pixel) against the nearest lattice line.
   * The 90th, as the corners where three hexagons meet - a twentieth of the line pixels - read as a blob, not a line.
   */
  lattice: 1.0,
  /** The zoom part, where the outlines fade: the edges between colours against the lattice, pixels, and the bars' cover against the closest zoom. */
  zoomP95: 1.6,
  zoomCover: 0.04,
  /** A width drawn against the width asked, relative. */
  sizeError: 0.005,
  /** The cloud: changed pixels at rest; mean and 99th percentile difference after a whole-pixel pan (0..255); brightness over three zooms, relative. */
  cloudFlicker: 0,
  cloudPanMean: 0.02,
  cloudPanP99: 0.5,
  cloudZoom: 0.12,
  /** The cloud's pixels in the ramp's hot colours (yellow), a share of the spots' in the same view. */
  cloudHot: 0.4,
  /**
   * Frame times on a GPU, ms, against the same view with plain sprites (a browser's own pacing misses a vsync now and
   * then whatever is drawn): the bars and the cloud may add this much to its p99 and max.
   */
  frameP99: 20,
  frameMax: 50,
  frameOverBase: 4,
  /** The worst frame while a new bar width builds, ms. */
  sizeFrameMax: 50,
};

// ---- the match

const file = join(DIR, `cap-cs2-${Math.round(MROWS * 1e6)}.parquet`);
const MAPPING = { x: 'x', y: 'y', z: 'z', time: 'time', personId: 'player', teamId: 'team', extra: [], onDemand: [] };

// ---- the renderer (as check-figure-flicker.mjs)

async function openApp() {
  if (!EXE) throw new Error('--exe is required with --target app');
  const data = join(DIR, 'app-data');
  rmSync(data, { recursive: true, force: true });
  const app = spawn(EXE, [], {
    env: {
      ...ownAppEnv(data),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${PORT}`,
      HEAT3D_HIDDEN_WINDOW: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  app.stdout.on('data', (d) => (log += d));
  app.stderr.on('data', (d) => (log += d));
  const { chromium } = await import('./browser-guard.mjs');
  let browser = null;
  for (const until = Date.now() + 120_000; !browser && Date.now() < until; ) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
    } catch {
      await sleep(200);
    }
  }
  if (!browser) throw new Error(`no DevTools port: ${log.slice(-2000)}`);
  let page = null;
  for (let i = 0; i < 300 && !page; i++) {
    page = browser
      .contexts()
      .flatMap((c) => c.pages())
      .find((p) => /tauri\.localhost|127\.0\.0\.1/.test(p.url()));
    if (!page) await sleep(100);
  }
  await page.waitForFunction(() => !!globalThis.__heat3dNative && !!globalThis.__3dheat_engine, null, { timeout: 90_000 });
  if (!HIDDEN) show(app.pid);
  return { page, close: async () => (await browser.close().catch(() => {}), app.kill(), await sleep(2000)), log: () => log };
}

/** The app's window shown where `--at` says, without taking the focus (`SWP_NOACTIVATE`, `SW_SHOWNOACTIVATE`). */
function show(pid) {
  execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Add-Type -Name W -Namespace S -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f); public delegate bool E(IntPtr h, IntPtr l); [DllImport("user32.dll")] public static extern bool EnumWindows(E e, IntPtr l); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint c);'
[S.W]::EnumWindows({ param($h, $l) $p = 0; [void][S.W]::GetWindowThreadProcessId($h, [ref]$p); if ($p -eq ${pid} -and [S.W]::GetWindow($h, 4) -eq [IntPtr]::Zero) { [void][S.W]::SetWindowPos($h, [IntPtr]::Zero, ${AT_X}, ${AT_Y}, ${W}, ${H}, 0x0014); [void][S.W]::ShowWindow($h, 4) }; $true }, [IntPtr]::Zero) | Out-Null`,
    ],
    { windowsHide: true },
  );
}

async function openBrowser() {
  const { chromium } = await import('./browser-guard.mjs');
  const args =
    TARGET === 'webgpu'
      ? ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', ...(SOFTWARE ? ['--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan', '--disable-vulkan-surface'] : ['--enable-gpu', '--use-angle=d3d11'])]
      : SOFTWARE
        ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
        : ['--ignore-gpu-blocklist', '--enable-gpu'];
  const browser = await chromium.launch({ channel: 'chromium', args: [...args, '--renderer-process-limit=2', '--num-raster-threads=2'] });
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.routeWebSocket(/./, () => {});
  await page.goto(`${URL}${URL.includes('?') ? '&' : '?'}backend=${TARGET}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine) && Boolean(globalThis.__3dheat), null, { timeout: 120_000 });
  return { page, close: () => browser.close().catch(() => {}), log: () => '' };
}

async function load(page) {
  await page.evaluate(() => {
    const i = document.createElement('input');
    i.type = 'file';
    i.id = '__bars_file';
    i.style.display = 'none';
    document.body.appendChild(i);
  });
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#__bars_file' });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [file] });
  await cdp.detach().catch(() => {});
  return page.evaluate(async (m) => {
    const files = [...document.getElementById('__bars_file').files];
    if (globalThis.__heat3dNative) await globalThis.__heat3dNative.loadFiles(files, 1, m, true);
    else {
      const { loader } = await import('/src/data/loader.ts');
      const { emptyColumnMapping } = await import('/src/state/types.ts');
      const st = globalThis.__3dheat.useStore.getState();
      const size = await loader.measure(files);
      st.setDataset(await loader.ingest(files, { ...emptyColumnMapping(), ...m }, [], 'bars-cloud', 1, size.rows, undefined, { ram: st.budgets.ram }));
    }
    const eng = globalThis.__3dheat_engine;
    for (const until = performance.now() + 120_000; performance.now() < until && (eng.renderer.dataPending || eng.live.residentRows === 0); )
      await new Promise((r) => setTimeout(r, 50));
    return { rows: eng.live.residentRows, backend: eng.live.backend, gpu: eng.live.gpuName };
  }, MAPPING);
}

// ---- in the page

/**
 * The page's side: the scene set up, then a function a part. Everything that reads pictures runs here and sends
 * numbers back (and a few pictures with --shots).
 */
async function setup(quick) {
  const eng = globalThis.__3dheat_engine;
  const useStore = globalThis.__heat3dNative ? await globalThis.__heat3dNative.store() : globalThis.__3dheat.useStore;
  const st = () => useStore.getState();
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  const cam = eng.camera;
  const d0 = st().dataset;
  const b = d0.bounds;
  const centre = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2];
  const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
  if (st().showGrid) st().toggle('showGrid');
  if (st().showAxes) st().toggle('showAxes');
  st().setMode('heat-simple');
  st().patchTimeline({ playing: false, mode: 'all' });
  // The exposure does not follow the view (a glide when the camera comes to rest is a choice of the user's, not a
  // flicker; HeatSettings.followExposure): every part judges the geometry on one scale.
  st().patchHeat({ followExposure: false });
  const T = {};
  T.quick = quick;
  T.st = st;
  T.raf = raf;
  T.span = span;
  T.centre = centre;
  T.frame = async () => {
    await raf();
    return eng.captureFrame();
  };
  T.settle = async (n = 6) => {
    for (let i = 0; i < n; i++) await raf();
  };
  /** Until the world heat of `kind` is shown with nothing left to build, and a meter of the exposure due has landed. */
  T.ready = async (kind, width) => {
    const until = performance.now() + 90_000;
    for (;;) {
      const w = eng.live.worldHeat;
      const ok = w && w.kind === kind && w.ready && w.rows === 0 && (width === undefined || (w.barWidth !== undefined && Math.abs(w.barWidth - width) <= width * 1e-6));
      if (ok && !(eng.autoExposePending > 0) && !eng.followMetering) break;
      if (performance.now() > until) return false;
      await raf();
    }
    await T.settle(20);
    return true;
  };
  /** Straight down onto `c`, a parallel view `height` world units tall, turned `yaw` degrees. */
  T.top = (c, height, yaw = 0) => {
    if (cam.projection !== 'orthographic') cam.setProjection('orthographic');
    cam.setOrientationDegrees(yaw, -90);
    cam.position.set(c[0], b.maxY + span, c[2]);
    cam.orthoHeight = height;
    cam.moved = true;
  };
  /** A parallel view at an angle onto `c`, `height` world units tall: a pan moves its picture by exactly as much. */
  T.tilted = (c, height, yaw, pitch) => {
    if (cam.projection !== 'orthographic') cam.setProjection('orthographic');
    cam.setOrientationDegrees(yaw, pitch);
    const f = cam.forward(cam.position.clone());
    cam.position.set(c[0] - f.x * span * 2, c[1] - f.y * span * 2, c[2] - f.z * span * 2);
    cam.orthoHeight = height;
    cam.moved = true;
  };
  /** From the side, looking down at the middle. */
  T.oblique = (yaw = 30, pitch = -40, dist = span * 0.9) => {
    if (cam.projection !== 'perspective') cam.setProjection('perspective');
    cam.setOrientationDegrees(yaw, pitch);
    const f = cam.forward(cam.position.clone());
    cam.position.set(centre[0] - f.x * dist, centre[1] - f.y * dist, centre[2] - f.z * dist);
    cam.moved = true;
  };
  /** A captured pixel's place in the world (the parallel view's ray at the pixel's centre), x and z. */
  T.at = (f, px, py) => {
    const canvas = eng.canvas ?? document.querySelector('canvas');
    const r = canvas.getBoundingClientRect();
    const ray = eng.rayAt(((px + 0.5) * r.width) / f.width, ((py + 0.5) * r.height) / f.height);
    if (!ray) return null;
    // Where the ray meets the data's middle height (the view is a thousandth of a radian off vertical).
    const t = Math.abs(ray.dir.y) > 1e-6 ? (centre[1] - ray.origin.y) / ray.dir.y : 0;
    return [ray.origin.x + ray.dir.x * t, ray.origin.z + ray.dir.z * t];
  };
  /** World units a captured pixel is across in the parallel view. */
  T.perPx = (f) => cam.orthoHeight / f.height;
  /** The distance of a world point to the nearest edge of the bar lattice, world units. */
  T.toLattice = (x, z, w, hex) => {
    if (!hex) {
      const dx = Math.abs(x - Math.round(x / w) * w);
      const dz = Math.abs(z - Math.round(z / w) * w);
      return Math.min(dx, dz);
    }
    // Pointy-topped hexagons w across their flats, odd rows half a hexagon right, rows w sqrt(3)/2 apart.
    const R = w / Math.sqrt(3);
    const q = ((Math.sqrt(3) / 3) * x - z / 3) / R;
    const r = ((2 / 3) * z) / R;
    const s = -q - r;
    let rq = Math.round(q);
    let rr = Math.round(r);
    const rs = Math.round(s);
    const dq = Math.abs(rq - q);
    const dr = Math.abs(rr - r);
    const ds = Math.abs(rs - s);
    if (dq > dr && dq > ds) rq = -rr - rs;
    else if (dr > ds) rr = -rq - rs;
    const col = rq + (rr - (rr & 1)) / 2;
    const cx = w * (col + 0.5 * (rr & 1));
    const cz = ((Math.sqrt(3) / 2) * w) * rr;
    const ux = x - cx;
    const uz = z - cz;
    let m = 0;
    for (const a of [0, Math.PI / 3, (2 * Math.PI) / 3]) m = Math.max(m, Math.abs(ux * Math.cos(a) + uz * Math.sin(a)));
    return Math.max(0, w / 2 - m);
  };
  /** The picture's background (no level, no grid: one colour round the bars), read where there is no data. */
  T.bg = [0, 0, 0];
  T.background = async () => {
    T.top([centre[0] + 40 * span, centre[1], centre[2] + 40 * span], span * 0.1);
    await T.settle(6);
    const f = await T.frame();
    const i = ((f.height >> 1) * f.width + (f.width >> 1)) * 4;
    T.bg = [f.rgba[i], f.rgba[i + 1], f.rgba[i + 2]];
    // The picture's own height: the view beside the panels is smaller than the window.
    T.height = f.height;
  };
  T.isBar = (f, i) => {
    const a = f.rgba;
    return Math.abs(a[i] - T.bg[0]) + Math.abs(a[i + 1] - T.bg[1]) + Math.abs(a[i + 2] - T.bg[2]) > 30;
  };
  /**
   * The dark lines between bars in a parallel view - each face's outline and the gap between faces - found along
   * rows and columns as a run of up to four pixels darker than both sides, and each run's middle's distance to the
   * lattice in pixels. Where a line runs, two bars meet: drawn off the lattice, the line is off it by as much.
   */
  T.lines = (f, w, hex, step = 2) => {
    const perPx = T.perPx(f);
    const a = f.rgba;
    const W = f.width;
    const lum = (x, y) => {
      const i = (y * W + x) * 4;
      return a[i] * 0.3 + a[i + 1] * 0.59 + a[i + 2] * 0.11;
    };
    const bar = (x, y) => T.isBar(f, (y * W + x) * 4);
    const errs = [];
    const scan = (len, other, at, put) => {
      for (let o = 4; o < other - 4; o += step) {
        for (let k = 3; k < len - 8; k++) {
          const before = at(k - 1, o);
          const l = at(k, o);
          if (!(l < before - 8)) continue;
          let e = k;
          while (e + 1 < len - 3 && e - k < 3 && at(e + 1, o) < before - 8) e++;
          const after = at(e + 1, o);
          if (!(after > at(e, o) + 8)) continue;
          if (!put(k - 1, o, true) || !put(e + 1, o, true)) continue;
          // The line's middle to a fraction of a pixel: the pixels' centres from k - 1 to e + 1, each weighted by how much
          // darker it is than the straight line from the level before the run to the level after it.
          let sw = 0;
          let sm = 0;
          for (let j = k - 1; j <= e + 1; j++) {
            const d = Math.max(0, before + ((after - before) * (j - k + 1)) / (e - k + 2) - at(j, o));
            sw += d;
            sm += d * (j + 0.5);
          }
          const m = sm / Math.max(1e-9, sw);
          const p = put(m - 0.5, o, false);
          if (p) errs.push(T.toLattice(p[0], p[1], w, hex) / perPx);
          k = e;
        }
      }
    };
    scan(W, f.height, (x, y) => lum(x, y), (x, y, test) => (test ? bar(x, y) : T.at(f, x, y)));
    scan(f.height, W, (y, x) => lum(x, y), (y, x, test) => (test ? bar(x, y) : T.at(f, x, y)));
    errs.sort((p, q) => p - q);
    const pct = (k) => (errs.length ? errs[Math.min(errs.length - 1, Math.floor(k * errs.length))] : NaN);
    return { n: errs.length, p50: pct(0.5), p90: pct(0.9), p95: pct(0.95), max: errs.length ? errs[errs.length - 1] : NaN };
  };
  /**
   * The edge pixels of a parallel view of bars - where the bars meet the ground or a bar of another colour - and
   * each one's distance to the lattice, in pixels. `rect`: only pixels whose world place is inside.
   */
  T.lattice = (f, w, hex, step = 2) => {
    const perPx = T.perPx(f);
    const a = f.rgba;
    const lum = (i) => a[i] * 0.3 + a[i + 1] * 0.59 + a[i + 2] * 0.11;
    const errs = [];
    let bars = 0;
    for (let y = 4; y < f.height - 4; y += step) {
      for (let x = 4; x < f.width - 4; x += step) {
        const i = (y * f.width + x) * 4;
        const bar = T.isBar(f, i);
        if (bar) bars++;
        let edge = false;
        for (const [ox, oy] of [
          [1, 0],
          [0, 1],
        ]) {
          const j = ((y + oy) * f.width + x + ox) * 4;
          if (T.isBar(f, j) !== bar || (bar && Math.abs(lum(i) - lum(j)) > 28)) edge = true;
        }
        if (!edge) continue;
        // The edge lies between this pixel and its neighbour: their middle's distance to the lattice.
        const p = T.at(f, x + 0.5, y + 0.5);
        if (p) errs.push(T.toLattice(p[0], p[1], w, hex) / perPx);
      }
    }
    errs.sort((p, q) => p - q);
    const pct = (k) => (errs.length ? errs[Math.min(errs.length - 1, Math.floor(k * errs.length))] : NaN);
    return { n: errs.length, p50: pct(0.5), p95: pct(0.95), max: errs.length ? errs[errs.length - 1] : NaN, cover: bars / Math.max(1, ((f.height - 8) / step) * ((f.width - 8) / step)) };
  };
  /** Bars the share of a world rectangle covers. */
  T.cover = (f, rect) => {
    let n = 0;
    let on = 0;
    for (let y = 0; y < f.height; y += 2) {
      for (let x = 0; x < f.width; x += 2) {
        const p = T.at(f, x, y);
        if (!p || p[0] < rect[0] || p[0] > rect[2] || p[1] < rect[1] || p[1] > rect[3]) continue;
        n++;
        if (T.isBar(f, (y * f.width + x) * 4)) on++;
      }
    }
    return n ? on / n : NaN;
  };
  /** Pixels that differ (any channel by more than 2) between two pictures of one size. */
  T.changed = (p, q) => {
    if (!p || !q || p.width !== q.width || p.height !== q.height) return -1;
    let n = 0;
    for (let i = 0; i < p.rgba.length; i += 4) if (Math.abs(p.rgba[i] - q.rgba[i]) > 2 || Math.abs(p.rgba[i + 1] - q.rgba[i + 1]) > 2 || Math.abs(p.rgba[i + 2] - q.rgba[i + 2]) > 2) n++;
    return n;
  };
  /** Frame times (ms) over `n` frames while `each(k)` moves the camera. */
  T.times = async (n, each) => {
    const t = [];
    let last = performance.now();
    for (let k = 0; k < n; k++) {
      each?.(k);
      await raf();
      const now = performance.now();
      t.push(now - last);
      last = now;
    }
    t.sort((p, q) => p - q);
    return { p50: t[t.length >> 1], p99: t[Math.min(t.length - 1, Math.floor(0.99 * t.length))], max: t[t.length - 1] };
  };
  T.bars = (style, extra = {}) => st().patchHeat({ display: 'bars', barStyle: style, barGlow: 0, ...extra });
  T.width = () => {
    const h = st().heat;
    return h.barSize > 0 ? h.barSize : h.radius;
  };
  T.pics = {};
  T.keep = (name, f) => {
    if (f && !T.pics[name]) T.pics[name] = { width: f.width, height: f.height, rgba: Uint8Array.from(f.rgba) };
  };
  globalThis.__barsCheck = T;
  await T.background();
  return { span, backend: eng.live.backend, bg: T.bg };
}

/** One part in the page; returns its numbers. */
async function part([name, styles]) {
  const T = globalThis.__barsCheck;
  const st = T.st;
  const out = {};
  const c = T.centre;
  if (name === 'follow') {
    // The scale as drawn, and the pixels that change from one frame to the next, from the moment of a change on.
    const eng = globalThis.__3dheat_engine;
    // `--quick` ends a watch early: nothing left to meter, glide or build, and ten frames in a row the same since.
    const atRest = () => !(eng.autoExposePending > 0) && !eng.followMetering && eng.followDue === null && !(eng.follower.pending > 0) && !eng.follower.glide && !(eng.worldMeterAt > 0) && !eng.worldBusy;
    const watch = async (ms) => {
      const t0 = performance.now();
      const rows = [];
      let prev = await T.frame();
      let same = 0;
      while (performance.now() - t0 < ms && !(T.quick && rows.length > 14 && same >= 10)) {
        const f = await T.frame();
        rows.push([Math.round(performance.now() - t0), T.changed(prev, f), eng.shownSaturation]);
        same = atRest() && rows[rows.length - 1][1] === 0 ? same + 1 : 0;
        prev = f;
      }
      const moved = rows.filter((r) => r[1] !== 0);
      const sat = rows.map((r) => r[2]);
      let up = 0;
      let down = 0;
      for (let i = 1; i < sat.length; i++) {
        if (sat[i] > sat[i - 1] * (1 + 1e-9)) up++;
        else if (sat[i] < sat[i - 1] * (1 - 1e-9)) down++;
      }
      return { ms: Math.round(performance.now() - t0), frames: rows.length, lastChange: moved.length ? moved[moved.length - 1][0] : 0, worst: Math.max(0, ...rows.map((r) => r[1])), bad: rows.some((r) => r[1] < 0), from: sat[0], to: sat[sat.length - 1], up, down, rows: rows.filter((r) => r[1] !== 0).slice(0, 200) };
    };
    const ms = T.quick ? 15000 : 6000;
    st().patchHeat({ followExposure: true, exposureLocked: false });
    try {
      for (const style of styles) {
        T.bars(style, { barGlow: 0.9 });
        T.oblique();
        out[`${style} shape`] = { kind: 'change', ...(await watch(ms)) };
        if (!(await T.ready('bars'))) return { error: 'bars never ready' };
        for (const [i, v] of (T.quick ? [[60, -30, 0.5]] : [[60, -30, 0.5], [200, -55, 1.1]]).entries()) {
          T.oblique(v[0], v[1], T.span * v[2]);
          out[`${style} move ${i + 1}`] = { kind: 'move', ...(await watch(ms)) };
        }
        const w = T.width();
        for (const k of T.quick ? [2] : [0.25, 2]) {
          st().patchHeat({ barSize: w * k });
          out[`${style} width x${k}`] = { kind: 'change', ...(await watch(ms)) };
          if (T.quick) continue;
          T.oblique(30 + 10 * k, -40, T.span * 0.8);
          out[`${style} move after x${k}`] = { kind: 'move', ...(await watch(ms)) };
        }
        st().patchHeat({ barSize: w });
        await T.ready('bars');
      }
      st().patchHeat({ display: 'volume' });
      if (!(await T.ready('volume'))) return { error: 'cloud never ready' };
      for (const [i, v] of (T.quick ? [[60, -30, 0.35]] : [[30, -40, 0.9], [60, -30, 0.35], [200, -55, 1.1]]).entries()) {
        T.oblique(v[0], v[1], T.span * v[2]);
        out[`cloud move ${i + 1}`] = { kind: 'change', ...(await watch(ms)) };
      }
      // Spots of ten seconds, then of the whole match, the camera still: many times the rows, so the scale has to follow
      // (on the ten seconds' scale a dense battle was one white blob, War Thunder 2026-12-21).
      const [t0, t1] = st().dataset.timeRange;
      st().patchHeat({ display: 'sprites' });
      st().patchTimeline({ mode: 'play', window: 'fixed', windowSeconds: (t1 - t0) / 40, playing: false });
      st().seek((t0 + t1) / 2);
      T.oblique();
      await watch(ms);
      st().patchTimeline({ mode: 'all' });
      out['spots, window to whole match'] = { kind: 'grow', ...(await watch(ms)) };
    } finally {
      st().patchHeat({ followExposure: false });
    }
    return out;
  }
  if (name === 'flicker') {
    for (const style of styles) {
      st().patchHeat({ display: 'bars', barStyle: style });
      if (!(await T.ready('bars'))) return { error: 'bars never ready' };
      T.oblique();
      await T.settle(30);
      let prev = await T.frame();
      T.keep(`flicker-${style}`, prev);
      let worst = 0;
      let total = 0;
      for (let k = 0; k < (T.quick ? 12 : 40); k++) {
        const f = await T.frame();
        const n = T.changed(prev, f);
        worst = Math.max(worst, n);
        total += Math.max(0, n);
        prev = f;
      }
      out[style] = { worst, total };
    }
    return out;
  }
  // The parallel view: bars about `px` pixels wide.
  const topAt = async (w, px, yaw = 0, at = c) => {
    T.top(at, (w / px) * T.height, yaw);
    await T.settle(8);
    return T.frame();
  };
  if (name === 'lattice') {
    for (const style of styles) {
      T.bars(style);
      if (!(await T.ready('bars'))) return { error: 'bars never ready' };
      const w = globalThis.__3dheat_engine.live.worldHeat?.barWidth ?? T.width();
      const f = await topAt(w, 24);
      T.keep(`lattice-${style}`, f);
      out[style] = { w, ...T.lines(f, w, style === 'hexagons') };
    }
    return out;
  }
  if (name === 'motion') {
    for (const style of styles) {
      T.bars(style);
      if (!(await T.ready('bars'))) return { error: 'bars never ready' };
      const w = globalThis.__3dheat_engine.live.worldHeat?.barWidth ?? T.width();
      const frames = [];
      const each = [];
      const turns = T.quick ? 8 : 24;
      for (let k = 0; k < turns; k++) {
        // A third of a pixel and a little turn a frame: edges that slid with the camera would leave the lattice.
        const shift = (k * 0.37 * w) / turns;
        const f = await topAt(w, 24, (k * 36) / turns, [c[0] + shift, c[1], c[2] - shift * 0.6]);
        const l = T.lines(f, w, style === 'hexagons', 3);
        frames.push(l.p90);
        each.push([Math.round((k * 360) / turns) / 10, Math.round(l.p90 * 100) / 100]);
        if (k === 12) T.keep(`motion-${style}`, f);
      }
      frames.sort((p, q) => p - q);
      out[style] = { w, worst: frames[frames.length - 1], median: frames[frames.length >> 1], each };
    }
    return out;
  }
  if (name === 'play') {
    const style = styles[0];
    T.bars(style);
    st().patchTimeline({ mode: 'play', window: 'fixed', playing: false });
    const d = st().dataset;
    st().seek(d.timeRange[0] + 0.4 * (d.timeRange[1] - d.timeRange[0]));
    if (!(await T.ready('bars'))) return { error: 'bars never ready' };
    const w = globalThis.__3dheat_engine.live.worldHeat?.barWidth ?? T.width();
    T.top(c, (w / 24) * T.height);
    st().patchTimeline({ playing: true, speed: 4 });
    const q = [];
    for (let k = 0; k < (T.quick ? 12 : 40); k++) {
      const f = await T.frame();
      const l = T.lines(f, w, style === 'hexagons', 3);
      if (l.n > 50) q.push(l.p90);
      if (k === 20) T.keep('play', f);
    }
    st().patchTimeline({ playing: false, mode: 'all', window: 'cumulative' });
    q.sort((a, b) => a - b);
    out[style] = { w, frames: q.length, worst: q[q.length - 1], median: q[q.length >> 1] };
    return out;
  }
  if (name === 'zoom') {
    for (const style of styles) {
      T.bars(style);
      if (!(await T.ready('bars'))) return { error: 'bars never ready' };
      const w = globalThis.__3dheat_engine.live.worldHeat?.barWidth ?? T.width();
      // One world rectangle, 30 bars square round the middle, seen at four zooms.
      const rect = [c[0] - 15 * w, c[2] - 15 * w, c[0] + 15 * w, c[2] + 15 * w];
      const rows = [];
      for (const px of [40, 20, 10, 5]) {
        const f = await topAt(w, px);
        // Bars 10 pixels wide and more have their outlines: the lines' middles. Smaller ones, where the outlines
        // fade, the edges between colours (half a pixel off the line at best).
        const lines = px >= 10;
        const l = lines ? T.lines(f, w, style === 'hexagons') : T.lattice(f, w, style === 'hexagons', px >= 10 ? 2 : 1);
        rows.push({ px, lines, err: lines ? l.p90 : l.p95, cover: T.cover(f, rect) });
        T.keep(`zoom-${style}-${px}`, f);
      }
      const c0 = rows[0].cover;
      out[style] = { w, rows, worstCover: Math.max(...rows.map((r) => Math.abs(r.cover - c0))) };
    }
    return out;
  }
  if (name === 'size') {
    const style = styles[0];
    T.bars(style);
    if (!(await T.ready('bars'))) return { error: 'bars never ready' };
    const w0 = T.width();
    const rows = [];
    for (const k of [1, 0.6, 1.5, 0.8, 2.3]) {
      const w = w0 * k;
      const t0 = performance.now();
      let worst = 0;
      let last = t0;
      let alive = true;
      const watch = (async () => {
        while (alive) {
          await T.raf();
          const now = performance.now();
          worst = Math.max(worst, now - last);
          last = now;
        }
      })();
      st().patchHeat({ barSize: w });
      await T.settle(3);
      const ok = await T.ready('bars', undefined);
      alive = false;
      await watch;
      const ms = performance.now() - t0;
      const drawn = globalThis.__3dheat_engine.live.worldHeat?.barWidth ?? NaN;
      const f = await topAt(drawn, 24);
      const l = T.lines(f, drawn, style === 'hexagons', 3);
      rows.push({ asked: w, drawn, error: Math.abs(drawn - w) / w, ready: ok, ms: Math.round(ms), worstFrame: Math.round(worst * 10) / 10, err: l.p90 });
    }
    out[style] = { rows, worstError: Math.max(...rows.map((r) => r.error)), worstFrame: Math.max(...rows.map((r) => r.worstFrame)), worstErr: Math.max(...rows.map((r) => r.err)) };
    return out;
  }
  if (name === 'cloud') {
    st().patchHeat({ display: 'volume' });
    if (!(await T.ready('volume'))) return { error: 'cloud never ready' };
    T.oblique();
    await T.settle(30);
    let prev = await T.frame();
    T.keep('cloud', prev);
    let worst = 0;
    for (let k = 0; k < (T.quick ? 8 : 30); k++) {
      const f = await T.frame();
      worst = Math.max(worst, T.changed(prev, f));
      prev = f;
    }
    out.flicker = worst;
    // Its hot places show the ramp's hot colours, as the spots do in the same view, each on its own metered scale: seen
    // through the faint heat round them they were red, and the whole cloud with them (2026-12-21).
    const hot = async (display) => {
      st().patchHeat({ display });
      if (display === 'volume') await T.ready('volume');
      await T.settle(12);
      await globalThis.__3dheat_engine.autoExpose();
      await T.settle(6);
      const f = await T.frame();
      let n = 0;
      for (let i = 0; i < f.rgba.length; i += 4) if (f.rgba[i] > 200 && f.rgba[i + 1] > 140 && f.rgba[i] - f.rgba[i + 2] > 90) n++;
      return n;
    };
    T.oblique(30, -35, T.span * 0.5);
    out.hot = { sprites: await hot('sprites'), volume: await hot('volume') };
    // A pan by whole pixels in a parallel view at an angle, rays running through the cloud's depth: the picture moves
    // by exactly that much. A sampling fixed to the screen and not to the world reads each spot at other depths.
    const h = T.span * 0.6;
    T.tilted(c, h, 30, -35);
    await T.settle(20);
    const f0 = await T.frame();
    const scale0 = globalThis.__3dheat_engine.live.heatScale;
    const per = T.perPx(f0);
    const right = globalThis.__3dheat_engine.camera.right(globalThis.__3dheat_engine.camera.position.clone());
    const pans = [];
    for (const n of [3, 8, 17]) {
      const p = globalThis.__3dheat_engine.camera.position;
      T.tilted([c[0] + right.x * n * per, c[1] + right.y * n * per, c[2] + right.z * n * per], h, 30, -35);
      await T.settle(8);
      const f = await T.frame();
      const diffs = [];
      for (let y = 40; y < f.height - 40; y += 2) {
        for (let x = 40; x < f.width - 40 - n; x += 2) {
          const i = (y * f.width + x) * 4;
          const j = (y * f.width + x + n) * 4;
          diffs.push((Math.abs(f.rgba[i] - f0.rgba[j]) + Math.abs(f.rgba[i + 1] - f0.rgba[j + 1]) + Math.abs(f.rgba[i + 2] - f0.rgba[j + 2])) / 3);
        }
      }
      diffs.sort((p, q) => p - q);
      pans.push({ n, mean: diffs.reduce((s, v) => s + v, 0) / diffs.length, p99: diffs[Math.floor(0.99 * diffs.length)], scale: globalThis.__3dheat_engine.live.heatScale, scale0 });
      void p;
    }
    out.pan = pans;
    // Brightness over one world rectangle from three zooms.
    const rect = [c[0] - T.span * 0.1, c[2] - T.span * 0.1, c[0] + T.span * 0.1, c[2] + T.span * 0.1];
    const zooms = [];
    for (const k of [1, 2, 4]) {
      T.top(c, (T.span * 0.25) * k, 0);
      await T.settle(10);
      const f = await T.frame();
      let n = 0;
      let s = 0;
      for (let y = 0; y < f.height; y += 2) {
        for (let x = 0; x < f.width; x += 2) {
          const p = T.at(f, x, y);
          if (!p || p[0] < rect[0] || p[0] > rect[2] || p[1] < rect[1] || p[1] > rect[3]) continue;
          const i = (y * f.width + x) * 4;
          s += f.rgba[i] * 0.3 + f.rgba[i + 1] * 0.59 + f.rgba[i + 2] * 0.11;
          n++;
        }
      }
      zooms.push({ k, mean: n ? s / n : NaN });
      T.keep(`cloud-zoom-${k}`, f);
    }
    out.zoom = zooms;
    return out;
  }
  if (name === 'perf') {
    for (const display of ['sprites', 'bars', 'volume']) {
      st().patchHeat({ display, barStyle: 'hexagons', barGlow: 0.9 });
      if (display !== 'sprites' && !(await T.ready(display))) return { error: `${display} never ready` };
      T.oblique();
      await T.settle(30);
      out[display] = await T.times(300, (k) => T.oblique(30 + k * 0.6, -40 + 10 * Math.sin(k / 40), T.span * (0.9 - 0.3 * Math.sin(k / 60))));
    }
    return out;
  }
  return { error: `no part ${name}` };
}

/** Judges a part's numbers: [ok, judged, the line printed]. */
export function judge(name, r) {
  if (!r || r.error) return [false, false, `${name}: ${r?.error ?? 'nothing'}`];
  const L = LIMITS;
  const fmt = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : String(v));
  if (name === 'follow') {
    const settle = SOFTWARE ? L.followSettleSoftwareMs : L.followSettleMs;
    const rows = Object.entries(r).map(([k, v]) => {
      const limit = v.kind === 'move' && !SOFTWARE ? L.followMoveMs : settle;
      const still = v.lastChange <= limit && !v.bad;
      const oneWay = v.up === 0 || v.down === 0;
      const held = v.kind !== 'move' || (v.up === 0 && v.down === 0);
      const grew = v.kind !== 'grow' || v.to > 3 * v.from;
      const ok = still && oneWay && held && grew;
      return { ok, line: `${ok ? '' : '!! '}${k}: last change ${v.lastChange} of ${v.ms} ms (worst ${v.worst} px, ${v.frames} frames), scale ${fmt(v.from)} -> ${fmt(v.to)} (${v.up} up, ${v.down} down)` };
    });
    return [rows.every((x) => x.ok), Object.values(r).every((v) => v.frames >= 5), `follow (exposure follow on, still camera):\n         ${rows.map((x) => x.line).join('\n         ')}\n         (limits: still after ${settle} ms, one way; 40 times the rows move the spots' scale 3 times or more; after a move of the camera alone bars keep their scale${SOFTWARE ? '' : ` and stand after ${L.followMoveMs} ms`})`];
  }
  if (name === 'flicker') {
    const bad = Object.entries(r).filter(([, v]) => v.worst > L.flickerPixels);
    return [bad.length === 0, true, `flicker: ${Object.entries(r).map(([s, v]) => `${s} worst ${v.worst} px changed`).join(', ')} (limit ${L.flickerPixels})`];
  }
  if (name === 'lattice') {
    const judged = Object.values(r).every((v) => v.n > 200);
    const bad = Object.values(r).filter((v) => !(v.p90 <= L.lattice));
    return [bad.length === 0, judged, `lattice: ${Object.entries(r).map(([s, v]) => `${s} w ${fmt(v.w)}: p90 ${fmt(v.p90)} px, p50 ${fmt(v.p50)} px, p95 ${fmt(v.p95)} px, ${v.n} line px`).join('; ')} (limit p90 ${L.lattice})`];
  }
  if (name === 'motion') {
    const bad = Object.values(r).filter((v) => !(v.worst <= L.lattice));
    return [bad.length === 0, true, `motion: ${Object.entries(r).map(([s, v]) => `${s} worst frame p90 ${fmt(v.worst)} px (median ${fmt(v.median)})`).join('; ')} (limit ${L.lattice})`];
  }
  if (name === 'play') {
    const v = Object.values(r)[0];
    const judged = v.frames >= 10;
    return [v.worst <= L.lattice, judged, `play: worst frame p90 ${fmt(v.worst)} px over ${v.frames} frames (limit ${L.lattice})`];
  }
  if (name === 'zoom') {
    const over = (v) => Math.max(...v.rows.map((x) => x.err / (x.lines ? L.lattice : L.zoomP95)));
    const bad = Object.values(r).filter((v) => !(over(v) <= 1) || !(v.worstCover <= L.zoomCover));
    return [
      bad.length === 0,
      true,
      `zoom: ${Object.entries(r)
        .map(([s, v]) => `${s} ${v.rows.map((x) => `${x.px}px: err ${fmt(x.err)} px, cover ${fmt(x.cover, 3)}`).join(' | ')}`)
        .join('; ')} (limits p90 ${L.lattice} px on lines from 10 px, p95 ${L.zoomP95} px on edges, cover +-${L.zoomCover})`,
    ];
  }
  if (name === 'size') {
    const v = Object.entries(r).find(([key]) => key !== 'key')[1];
    const timed = !SOFTWARE;
    const k = r.key ?? { error: 'no key step' };
    // A press steps to the next value of the 1-1.25-1.5-2 series: up by a fifth to a half, drawn as asked.
    const keyOk = !k.error && k.ready && k.asked > k.before * 1.05 && k.asked <= k.before * 1.55 && Math.abs(k.drawn - k.asked) <= k.asked * L.sizeError;
    const ok = keyOk && v.worstError <= L.sizeError && v.worstErr <= L.lattice && v.rows.every((x) => x.ready) && (!timed || v.worstFrame <= L.sizeFrameMax);
    return [
      ok,
      true,
      `size: ${v.rows.map((x) => `asked ${fmt(x.asked)} drawn ${fmt(x.drawn)} (${fmt(100 * x.error, 1)} %) in ${x.ms} ms, worst frame ${x.worstFrame} ms, p90 ${fmt(x.err)} px`).join(' | ')}` +
        ` | key ] ${k.error ? k.error : `${fmt(k.before)} -> asked ${fmt(k.asked)} drawn ${fmt(k.drawn)}`}` +
        ` (limits ${100 * L.sizeError} %, p90 ${L.lattice} px${timed ? `, frame ${L.sizeFrameMax} ms` : ', frames not judged in software'})`,
    ];
  }
  if (name === 'cloud') {
    const z = r.zoom.map((x) => x.mean);
    const zr = Math.max(...z) / Math.max(1e-9, Math.min(...z)) - 1;
    const pm = Math.max(...r.pan.map((p) => p.mean));
    const pp = Math.max(...r.pan.map((p) => p.p99));
    const ok = r.flicker <= L.cloudFlicker && pm <= L.cloudPanMean && pp <= L.cloudPanP99 && zr <= L.cloudZoom && r.hot.volume >= L.cloudHot * r.hot.sprites;
    return [ok, r.hot.sprites > 50, `cloud: ${r.hot.volume} px in the hot colours, spots ${r.hot.sprites} (limit ${L.cloudHot} of them); flicker ${r.flicker} px; pan mean ${fmt(pm, 3)} p99 ${fmt(pp)} /255; zoom brightness ${z.map((v) => fmt(v, 1)).join(' / ')} (${fmt(100 * zr, 1)} %) (limits ${L.cloudFlicker} px, ${L.cloudPanMean}, ${L.cloudPanP99}, ${100 * L.cloudZoom} %)`];
  }
  if (name === 'perf') {
    const line = `perf: ${Object.entries(r).map(([k, v]) => `${k} p50 ${fmt(v.p50, 1)} p99 ${fmt(v.p99, 1)} max ${fmt(v.max, 1)} ms`).join('; ')}`;
    if (SOFTWARE) return [true, true, `${line} (software: not judged)`];
    // Against the sprites' run where the browser's pacing alone misses the limits.
    const base = r.sprites;
    const p99 = Math.max(L.frameP99, base.p99 + L.frameOverBase);
    const max = Math.max(L.frameMax, base.max + L.frameOverBase);
    const ok = [r.bars, r.volume].every((v) => v.p99 <= p99 && v.max <= max);
    return [ok, true, `${line} (limits p99 ${fmt(p99, 1)}, max ${fmt(max, 1)} ms)`];
  }
  return [false, false, `${name}: unknown`];
}

function png(path, f) {
  const row = f.width * 4 + 1;
  const raw = Buffer.alloc(row * f.height);
  for (let y = 0; y < f.height; y++) Buffer.from(Uint8Array.from(f.rgba.slice(y * f.width * 4, (y + 1) * f.width * 4))).copy(raw, y * row + 1);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(f.width, 0);
  ihdr.writeUInt32BE(f.height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  writeFileSync(path, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

/** One press of `]` with the view focused, as a user steps the width: the next value of the series, drawn as asked. */
async function keyStep(page) {
  const before = await page.evaluate(() => {
    const e = globalThis.__3dheat_engine;
    (e.canvas ?? document.querySelector('canvas'))?.focus();
    return globalThis.__barsCheck.width();
  });
  await page.keyboard.press(']');
  return page.evaluate(async (b) => {
    const T = globalThis.__barsCheck;
    await T.settle(3);
    const ok = await T.ready('bars');
    return { before: b, asked: T.width(), drawn: globalThis.__3dheat_engine.live.worldHeat?.barWidth ?? NaN, ready: ok };
  }, before);
}

// ---- the run

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  mkdirSync(OUT, { recursive: true });
  mkdirSync(DIR, { recursive: true });
  if (!existsSync(file)) execFileSync(process.execPath, [join(import.meta.dirname, 'probe-capacity.mjs'), '--dir', DIR, '--write', 'cs2', '--rows', String(MROWS)], { stdio: 'inherit' });
  let server = null;
  if (has('serve') && TARGET !== 'app') {
    const port = 5288;
    URL = `http://127.0.0.1:${port}/`;
    server = spawn(process.execPath, [join(import.meta.dirname, '..', 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
      cwd: join(import.meta.dirname, '..'),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    server.stdout.on('data', (b) => (log += b));
    server.stderr.on('data', (b) => (log += b));
    process.on('exit', () => server.exitCode === null && server.kill());
    for (const until = Date.now() + 90_000; ; ) {
      try {
        if ((await fetch(URL)).ok) break;
      } catch {}
      if (Date.now() > until || server.exitCode !== null) {
        console.log(`dev server on ${port} did not start:\n${log}`);
        process.exit(2);
      }
      await sleep(300);
    }
  }
  let failed = 0;
  let unjudged = 0;
  const results = {};
  let r = null;
  try {
    r = TARGET === 'app' ? await openApp() : await openBrowser();
    const loaded = await load(r.page);
    const s = await r.page.evaluate(setup, QUICK);
    if (arg('break', '') === 'exposure')
      await r.page.evaluate(() => {
        const f = globalThis.__3dheat_engine.follower;
        const value = f.value.bind(f);
        const st = globalThis.__barsCheck.st;
        f.value = (now) => (value(now) ?? st().heat.saturation) * (1 + 0.02 * Math.sin(now / 60));
      });
    console.log(`${TARGET} (${loaded.backend}, ${loaded.gpu}), ${loaded.rows} rows, data ${Math.round(s.span)} units across`);
    for (const name of PARTS) {
      // Software rendering: frame times say nothing about a GPU, and an orbit of a million rows can outlast the renderer.
      if (name === 'perf' && SOFTWARE) {
        console.log('  ok   perf: software rendering, frame times not measured');
        continue;
      }
      const res = await r.page.evaluate(part, [name, STYLES]).catch((e) => ({ error: String(e?.message ?? e).slice(0, 400) }));
      if (name === 'size' && !res.error) res.key = await keyStep(r.page).catch((e) => ({ error: String(e?.message ?? e).slice(0, 400) }));
      results[name] = res;
      const [ok, judged, line] = judge(name, res);
      if (!judged) unjudged++;
      else if (!ok) failed++;
      console.log(`  ${!judged ? '??  ' : ok ? 'ok  ' : 'FAIL'} ${line}`);
    }
    if (SHOTS) {
      const names = await r.page.evaluate(() => Object.keys(globalThis.__barsCheck?.pics ?? {}));
      for (const n of names) {
        const f = await r.page.evaluate((k) => {
          const p = globalThis.__barsCheck.pics[k];
          if (!p) return null;
          let bin = '';
          for (let i = 0; i < p.rgba.length; i += 0x8000) bin += String.fromCharCode(...p.rgba.subarray(i, i + 0x8000));
          return { width: p.width, height: p.height, b64: btoa(bin) };
        }, n);
        if (f) png(join(OUT, `${TARGET}-${n}.png`), { width: f.width, height: f.height, rgba: Buffer.from(f.b64, 'base64') });
      }
    }
  } catch (e) {
    unjudged++;
    console.log(`  ??   ${String(e?.message ?? e).slice(0, 600)}`);
  } finally {
    await r?.close();
    server?.kill();
  }
  writeFileSync(join(OUT, `bars-cloud-${TARGET}.json`), JSON.stringify(results, null, 1));
  console.log(failed ? `FAIL: ${failed} part(s)` : unjudged ? `NOT JUDGED: ${unjudged} part(s)` : 'ok: bars and cloud hold still, on their lattice, at every zoom');
  process.exit(failed ? 1 : unjudged ? 2 : 0);
}
