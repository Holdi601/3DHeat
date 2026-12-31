/**
 * Native viewport per window and resting under full-page views, in the built app.
 *
 *   node native/tools/probe-native-windows.mjs [--exe <3dheat-app.exe>] [--out <folder>] [--port 9483]
 *
 * Starts the release app (the page from `<target>\release\web`, as `probe-native-viewport.mjs`
 * runs it) with the native viewport on, builds a synthetic load in the page (units on circles,
 * two teams), and checks:
 *
 * - Hidden: the Library over the page tells the viewport to rest (`viewport_hide`): while the page
 *   keeps sending frames it draws and presents none (its frame count stands, the snapshot says
 *   `hidden`), a picture asked meanwhile is still answered, and once the Library closes the picture
 *   is the one from before.
 * - Windows: a second viewer window (`open_viewer`, as the Library opens items) gets a native
 *   viewport of its own and draws its own load; it follows a resize of its window; closing it lets
 *   its viewport go (the viewport log says so) while the first window draws on unchanged.
 *
 * Exits 1 when a check fails. Windows (WebView2's DevTools port). Uses the real GPU lightly:
 * timing numbers are not checked, so it may run beside a game.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from '../../tools/browser-guard.mjs';
import { ownAppEnv, RELAY_OFF } from '../../tools/own-app-env.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const target = process.env.CARGO_TARGET_DIR ?? resolve(import.meta.dirname, '..', 'target');
const exe = arg('exe', join(target, 'release', '3dheat-app.exe'));
const out = resolve(arg('out', join(process.env.TEMP ?? '.', 'heat3d-native-windows')));
const PORT = Number(arg('port', 9483));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(out, { recursive: true });

/** Mean per-channel difference (of 255), the share of pixels off by more than 8/255, the share lit. */
function compare(a, b) {
  if (!a || !b || a.width !== b.width || a.height !== b.height) return { mean: Infinity, off: 1, lit: 0 };
  let sum = 0;
  let off = 0;
  let lit = 0;
  const n = a.width * a.height;
  for (let i = 0; i < n; i++) {
    let m = 0;
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(a.rgba[i * 4 + c] - b.rgba[i * 4 + c]);
      sum += d;
      m = Math.max(m, d);
    }
    if (m > 8) off++;
    if (a.rgba[i * 4] + a.rgba[i * 4 + 1] + a.rgba[i * 4 + 2] > 120) lit++;
  }
  return { mean: sum / (n * 3), off: off / n, lit: lit / n };
}

/** The app's top-level windows (handle, title, size), by `user32` (no window is brought to the front). */
function windows(pid, act = '', handle = 0, w = 0, h = 0) {
  const ps = `
Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class W {
  public delegate bool Cb(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct R { public int L, T, Ri, B; }
  [DllImport("user32.dll")] public static extern bool EnumWindows(Cb cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
}
'@
if ('${act}' -eq 'size') { [W]::SetWindowPos([IntPtr]${handle}, [IntPtr]::Zero, 0, 0, ${w}, ${h}, 0x16) | Out-Null; exit }
if ('${act}' -eq 'close') { [W]::PostMessage([IntPtr]${handle}, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null; exit }
$list = New-Object System.Collections.ArrayList
[W]::EnumWindows({ param($h, $l) $p = 0; [W]::GetWindowThreadProcessId($h, [ref]$p) | Out-Null
  if ($p -eq ${pid} -and [W]::IsWindowVisible($h)) { $s = New-Object System.Text.StringBuilder 256; [W]::GetWindowText($h, $s, 256) | Out-Null
    $r = New-Object W+R; [W]::GetWindowRect($h, [ref]$r) | Out-Null
    if ($s.ToString() -like '3DHeat*') { [void]$list.Add(@{ h = [int64]$h; title = $s.ToString(); w = $r.Ri - $r.L; ht = $r.B - $r.T }) } }
  $true }, [IntPtr]::Zero) | Out-Null
$list | ConvertTo-Json -Compress`;
  const text = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8' }).trim();
  if (act) return null;
  if (!text) return [];
  const v = JSON.parse(text);
  return Array.isArray(v) ? v : [v];
}

// ---------------------------------------------------------------- in the page

/** A synthetic load, drawn by the native viewport; `seed` makes each window's its own. */
async function setup(seed) {
  const useStore = await globalThis.__heat3dNative.store();
  const eng = globalThis.__3dheat_engine;
  const st = () => useStore.getState();
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  const P = 400;
  const S = 25;
  const DT = 5;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const unit = Array.from({ length: P }, () => ({ cx: (rnd() - 0.5) * 3000, cz: (rnd() - 0.5) * 3000, R: 80 + 400 * rnd(), ph: rnd() * 6.28 }));
  const n = P * S;
  const px = new Float32Array(n), py = new Float32Array(n), pz = new Float32Array(n), time = new Float32Array(n), yaw = new Float32Array(n);
  const personId = new Uint32Array(n), teamId = new Uint16Array(n);
  for (let k = 0, i = 0; k < S; k++)
    for (let p = 0; p < P; p++, i++) {
      const u = unit[p];
      const a = u.ph + (30 / u.R) * k * DT;
      px[i] = u.cx + u.R * Math.sin(a);
      py[i] = 10;
      pz[i] = u.cz - u.R * Math.cos(a);
      time[i] = k * DT;
      yaw[i] = a;
      personId[i] = p;
      teamId[i] = p % 2;
    }
  st().setDataset({
    id: `probe-windows-${seed}`, name: 'probe windows', count: n,
    px, py, pz, time, epochMs: null, lifetime: null, maxLifetimeGap: 0, personShared: null,
    yaw, pitch: new Float32Array(n), personId, teamId,
    personLabels: Array.from({ length: P }, (_, p) => `u${p}`), teamLabels: ['blue', 'red'],
    sessionId: null, sessionLabels: [], sessionRows: null, sessionStart: null, sessionEnd: null,
    personTeam: Uint16Array.from({ length: P }, (_, p) => p % 2), personSlot: null, teamSizes: Uint32Array.of(P / 2, P / 2),
    attrs: [{ name: 'kind', kind: 'category', data: new Uint32Array(n), min: 0, max: 0, categories: ['soldier'] }], warnings: [],
    bounds: { minX: -2000, minY: 0, minZ: -2000, maxX: 2000, maxY: 30, maxZ: 2000 },
    timeRange: [0, (S - 1) * DT], timeSorted: true,
  });
  st().patchBudget({ adaptive: false, exact: true, heatScale: 1 });
  st().patchTimeline({ mode: 'all', playing: false });
  st().setMode('heat-simple');
  for (let k = 0; k < 10; k++) await raf();
  eng.camera.setOrientationDegrees(30, -40);
  eng.frameDataset(true);
  for (let i = 0; i < 600; i++) {
    await raf();
    eng.invalidate(2);
    if (i > 60 && !eng.renderer?.uploadsPending && !eng.live.dataPending) break;
  }
  for (let i = 0; i < 90; i++) await raf();
  eng.lockExposure(true);
  for (let i = 0; i < 30; i++) await raf();
  return { backend: eng.live.backend, rows: eng.dataset?.count ?? 0 };
}

/** The picture the viewport draws now (its read-back). */
async function picture() {
  const eng = globalThis.__3dheat_engine;
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  eng.invalidate(2);
  for (let i = 0; i < 20; i++) await raf();
  const cap = await eng.captureFrame();
  return cap ? { width: cap.width, height: cap.height, rgba: Array.from(cap.rgba) } : null;
}

/** The viewport's counters, without a frame. */
async function snapshot() {
  return JSON.parse((await globalThis.__TAURI_INTERNALS__.invoke('viewport_snapshot')) || '{}');
}

/** The page sends frames for `ms` (the engine asked to draw every frame), as a playing view would. */
async function sendFrames(ms) {
  const eng = globalThis.__3dheat_engine;
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  const seq0 = eng.renderer?.sentSeq ?? 0;
  for (const end = performance.now() + ms; performance.now() < end; ) {
    eng.invalidate(2);
    await raf();
  }
  return (eng.renderer?.sentSeq ?? 0) - seq0;
}

// ---------------------------------------------------------------- the run

const vlog = join(out, 'viewport-windows.log');
rmSync(vlog, { force: true });
const app = spawn(exe, [], {
  env: {
    ...ownAppEnv(out),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${PORT}`,
    WEBVIEW2_USER_DATA_FOLDER: join(out, `webview2-${PORT}`),
    HEAT3D_VIEWPORT_LOG: vlog,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
app.stdout.on('data', (d) => (log += d));
app.stderr.on('data', (d) => (log += d));
let browser;
let failed = false;
const gate = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failed = true;
};
const pages = () => browser.contexts().flatMap((c) => c.pages()).filter((p) => /tauri\.localhost|127\.0\.0\.1/.test(p.url()));
try {
  for (const until = Date.now() + 120_000; !browser && Date.now() < until; ) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
    } catch {
      await sleep(200);
    }
  }
  if (!browser) throw new Error(`no DevTools port: ${log}`);
  let main;
  for (let i = 0; i < 300 && !main; i++) {
    main = pages()[0];
    if (!main) await sleep(100);
  }
  const errors = [];
  main.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await main.waitForFunction(() => !!globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none', null, { timeout: 60_000 });
  await main.evaluate(() => localStorage.setItem('heat3d.nativeViewport', 'on'));
  await main.reload();
  await main.waitForFunction(() => !!globalThis.__heat3dNative && globalThis.__3dheat_engine?.live?.backend === 'native', null, { timeout: 60_000 });
  const s0 = await main.evaluate(setup, 11);
  gate(s0.backend === 'native' && s0.rows > 0, `main window: ${s0.rows} rows on ${s0.backend}`);
  const a = await main.evaluate(picture);

  // ------------------------------------------------ hidden under the Library
  const f0 = await main.evaluate(snapshot);
  await main.click('.lib-open-btn');
  await main.waitForSelector('.lib-root-view');
  await sleep(300);
  const h0 = await main.evaluate(snapshot);
  const sent = await main.evaluate(sendFrames, 2000);
  const h1 = await main.evaluate(snapshot);
  gate(h1.hidden === true, `the snapshot says hidden under the Library (${h1.hidden})`);
  gate(sent > 30 && h1.frames - h0.frames <= 1, `no frames drawn while hidden: ${h1.frames - h0.frames} drawn of ${sent} packets the page sent in 2 s (before the Library: ${f0.frames})`);
  const hiddenPic = await main.evaluate(picture);
  const h2 = await main.evaluate(snapshot);
  const dh = compare(a, hiddenPic);
  gate(hiddenPic && dh.lit > 0.001 && dh.mean <= 1.5, `a picture asked while hidden is answered (drawn offscreen; ${h2.frames - h1.frames} frame, mean ${dh.mean.toFixed(3)}/255)`);
  await main.keyboard.press('Escape');
  await main.waitForSelector('.lib-root-view', { state: 'detached', timeout: 5000 }).catch(() => {});
  const closedLib = !(await main.$('.lib-root-view'));
  if (!closedLib) await main.evaluate(() => document.querySelector('.lib-root-view .lib-close, .lib-root-view [aria-label*="lose"]')?.click());
  await main.waitForSelector('.lib-root-view', { state: 'detached', timeout: 5000 });
  const sentAfter = await main.evaluate(sendFrames, 1000);
  const u1 = await main.evaluate(snapshot);
  gate(u1.hidden === false && u1.frames - h2.frames >= Math.min(30, sentAfter / 2), `drawing again once the Library closed (${u1.frames - h2.frames} frames for ${sentAfter} packets)`);
  const b = await main.evaluate(picture);
  const dab = compare(a, b);
  gate(dab.mean <= 1.5 && dab.off <= 0.02 && dab.lit > 0.001, `the picture after is the one before (mean ${dab.mean.toFixed(3)}/255, ${(dab.off * 100).toFixed(2)} % off by > 8/255, ${(dab.lit * 100).toFixed(1)} % lit)`);

  // ------------------------------------------------ a second viewer window
  const before = windows(app.pid);
  const opened = await main.evaluate(() => globalThis.__TAURI_INTERNALS__.invoke('open_viewer', { query: '?libraryOpen=999999' }).then(() => 'ok', (e) => String(e)));
  gate(opened === 'ok', `open_viewer is allowed from the viewer window (${opened})`);
  let second;
  for (let i = 0; i < 300 && !second; i++) {
    second = pages().find((p) => p !== main && /libraryOpen=/.test(p.url()));
    if (!second) await sleep(100);
  }
  gate(!!second, 'the second viewer window loaded');
  const errors2 = [];
  second.on('console', (m) => m.type() === 'error' && errors2.push(m.text()));
  await second.waitForFunction(() => !!globalThis.__heat3dNative && globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none', null, { timeout: 60_000 });
  const be2 = await second.evaluate(() => globalThis.__3dheat_engine.live.backend);
  gate(be2 === 'native', `the second window has a native viewport of its own (${be2})`);
  const s2 = await second.evaluate(setup, 99);
  const p2 = await second.evaluate(picture);
  const d2 = compare(a, p2);
  gate(s2.rows > 0 && p2 && d2.lit > 0.001, `it draws its own load (${(d2.lit * 100).toFixed(1)} % lit, ${(d2.off * 100).toFixed(1)} % different from the first window's)`);
  const am = await main.evaluate(picture);
  const dm = compare(a, am);
  gate(dm.mean <= 1.5 && dm.off <= 0.02, `the first window still shows its own picture (mean ${dm.mean.toFixed(3)}/255)`);

  const all = windows(app.pid);
  const win2 = all.find((w) => !before.some((o) => o.h === w.h));
  gate(!!win2, `the second window found (${all.length} windows)`);
  if (win2) {
    windows(app.pid, 'size', win2.h, 1100, 760);
    await sleep(800);
    const sized = await second.evaluate(async () => {
      const eng = globalThis.__3dheat_engine;
      const raf = () => new Promise((r) => requestAnimationFrame(r));
      eng.invalidate(2);
      for (let i = 0; i < 20; i++) await raf();
      return { canvas: [eng.canvas.width, eng.canvas.height], inner: [innerWidth, innerHeight] };
    });
    const p3 = await second.evaluate(picture);
    gate(p3 && p3.width === sized.canvas[0] && p3.height === sized.canvas[1] && sized.inner[0] < 1100, `it follows its window's resize (${JSON.stringify(sized)}, picture ${p3?.width}x${p3?.height})`);
    gate(compare(p3, p3).lit > 0.001, 'and still draws after it');
    const fBefore = (await main.evaluate(snapshot)).frames;
    windows(app.pid, 'close', win2.h);
    for (let i = 0; i < 50 && windows(app.pid).some((w) => w.h === win2.h); i++) await sleep(100);
    await sleep(500);
    const vl = (() => {
      try {
        return readFileSync(vlog, 'utf8');
      } catch {
        return '';
      }
    })();
    gate(/window viewer-\d+ closed, its viewport let go/.test(vl), `closing it lets its viewport go (${(vl.match(/window viewer-\d+ closed.*/) ?? ['no line'])[0]})`);
    await main.evaluate(sendFrames, 500);
    const fAfter = (await main.evaluate(snapshot)).frames;
    const ac = await main.evaluate(picture);
    const dc = compare(a, ac);
    gate(fAfter > fBefore && dc.mean <= 1.5 && dc.off <= 0.02, `the first window draws on unchanged (${fAfter - fBefore} frames, mean ${dc.mean.toFixed(3)}/255)`);
  }
  const bad = [...errors, ...errors2].filter((e) => !/library|Library|999999|not found|404/.test(e));
  gate(bad.length === 0, `no errors in the pages${bad.length ? `: ${bad.slice(0, 3).join(' | ')}` : ''}`);
  await browser.close();
} catch (e) {
  console.error(e);
  failed = true;
} finally {
  app.kill();
}
console.log(failed ? 'FAILED' : 'passed');
process.exit(failed ? 1 : 0);
