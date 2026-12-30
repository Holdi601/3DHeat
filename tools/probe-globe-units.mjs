/**
 * A recording on the World map, as a first-time user meets it:
 *
 *   node tools/probe-globe-units.mjs [dist] [outDir]
 *
 * Serves the built viewer (`npx vite build --outDir <dist>`, default
 * H:/temp/globe-next/dist) by itself, makes up a Tacview recording over the
 * Alps (aircraft, a helicopter, tanks, people, 120 units), drops it on the
 * World map, presses Load, and checks (exit 1 on a failure):
 *   - the map comes back by itself, over the recording, with its units drawn;
 *   - figures and trails can be seen (pixels that change with the switch);
 *   - what drives stands on the ground of the globe, aircraft at their height;
 *   - playing moves the units, at the speed chosen; the frames stay smooth;
 *   - following a unit keeps it in the middle of the view, still to a pixel,
 *     also from 40 m (no shaking close to the ground);
 *   - dragging the map lets go, and the view looks at the ground again;
 *   - back on Match the clock stands where the globe left it.
 * Pictures go to outDir. Ground tiles come from the public servers.
 *
 * Needs the graphics card, with nothing else on it.
 */
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { freemem } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';

const dist = process.argv[2] ?? 'H:/temp/globe-next/dist';
const out = process.argv[3] ?? 'H:/temp/globe-next/shots';
const NEED_FREE_GB = Number(process.env.SMOKE_NEED_FREE_GB ?? 12);
const BROWSER_LIMIT_GB = Number(process.env.SMOKE_BROWSER_LIMIT_GB ?? 8);
const LIMITS = { workP99: 14, workMax: 45, gapP99: 40 };
mkdirSync(out, { recursive: true });
if (!existsSync(join(dist, 'index.html'))) throw new Error(`no built viewer in ${dist}`);
if (freemem() < NEED_FREE_GB * 2 ** 30) {
  console.log(`skipped: ${(freemem() / 2 ** 30).toFixed(1)} GB free, ${NEED_FREE_GB} GB needed`);
  process.exit(2);
}

const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

/** Two minutes at two samples a second, over the Alps south of Interlaken. */
function recording() {
  const LON = 7.9;
  const LAT = 46.6;
  const kx = 111_320 * Math.cos((LAT * Math.PI) / 180);
  const lines = ['FileType=text/acmi/tacview', 'FileVersion=2.2', '0,ReferenceTime=2027-01-01T10:00:00Z', `0,ReferenceLongitude=${LON}`, `0,ReferenceLatitude=${LAT}`, '0,Title=Made up over the Alps'];
  const units = [];
  const jets = ['F-16C', 'MiG-29S', 'F-15C', 'Su-27'];
  for (let i = 0; i < 60; i++) units.push({ id: `a${(i + 16).toString(16)}`, name: jets[i % 4], type: 'Air+FixedWing', pilot: `Pilot ${i + 1}`, side: i % 2, r: 3000 + i * 260, w: 190 / (3000 + i * 260), h: 4600 + (i % 12) * 220, p: i * 0.7 });
  units.push({ id: 'b01', name: 'AH-64D', type: 'Air+Rotorcraft', pilot: 'Heli', side: 0, r: 900, w: 45 / 900, h: 3000, p: 0 });
  for (let i = 0; i < 40; i++) units.push({ id: `c${(i + 16).toString(16)}`, name: i % 2 ? 'T-72B' : 'M-1 Abrams', type: 'Ground+Heavy+Armor+Vehicle+Tank', pilot: `Tank ${i + 1}`, side: i % 2, r: 400 + i * 30, w: 8 / (400 + i * 30), h: 1200, p: i * 0.2 });
  for (let i = 0; i < 19; i++) units.push({ id: `d${(i + 16).toString(16)}`, name: 'Infantry', type: 'Ground+Light+Human+Infantry', pilot: `Soldier ${i + 1}`, side: i % 2, r: 60 + i * 6, w: 1.4 / (60 + i * 6), h: 1200, p: i });
  for (let k = 0; k <= 240; k++) {
    const t = k / 2;
    lines.push(`#${t}`);
    for (const u of units) {
      const a = u.p + u.w * t;
      const lon = (Math.cos(a) * u.r) / kx;
      const lat = (Math.sin(a) * u.r) / 111_320;
      // Turning left: heading along the tangent.
      const yaw = (((-a * 180) / Math.PI) % 360 + 360) % 360;
      const roll = u.type.startsWith('Air+Fixed') ? -Math.min(60, (Math.atan((190 * u.w) / 9.8) * 180) / Math.PI) : 0;
      const pose = u.type.startsWith('Air') ? `|${roll.toFixed(1)}|0|${yaw.toFixed(2)}` : `|0|0|${yaw.toFixed(2)}`;
      lines.push(`${u.id},T=${lon.toFixed(7)}|${lat.toFixed(7)}|${u.h}${pose}${k ? '' : `,Type=${u.type},Name=${u.name},Pilot=${u.pilot},Coalition=${u.side ? 'Enemies' : 'Allies'},Color=${u.side ? 'Red' : 'Blue'}`}`);
    }
  }
  return lines.join('\n');
}
const file = join(out, 'made-up-alps.acmi');
writeFileSync(file, recording());

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = createServer((q, r) => {
  const p = join(dist, normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname)).replace(/^[\\/]+/, ''));
  const f = existsSync(p) && statSync(p).isDirectory() ? join(p, 'index.html') : p;
  if (!f.startsWith(normalize(dist)) || !existsSync(f)) {
    r.writeHead(404).end();
    return;
  }
  // Cross-origin isolated as the real hosts are; the tiles come with open cross-origin headers.
  r.writeHead(200, { 'content-type': MIME[extname(f)] ?? 'application/octet-stream', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'credentialless' });
  createReadStream(f).pipe(r);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;

const MARK = `--probe-globe-units-${process.pid}`;
const browserBytes = () => {
  if (process.platform !== 'win32') return 0;
  try {
    return Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${MARK}*' } | Measure-Object -Property PrivatePageCount -Sum).Sum`], { encoding: 'utf8', windowsHide: true }).trim()) || 0;
  } catch {
    return 0;
  }
};
const browser = await chromium.launch({
  headless: true,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', MARK],
});
let peak = 0;
const watchdog = setInterval(() => {
  const b = browserBytes();
  peak = Math.max(peak, b);
  if (b > BROWSER_LIMIT_GB * 2 ** 30) {
    check(false, `the browser held ${(b / 2 ** 30).toFixed(1)} GB (limit ${BROWSER_LIMIT_GB})`);
    void browser.close();
  }
}, 5000);

const pct = (a, p) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : NaN;
};
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource|ERR_/.test(m.text()) && errors.push(m.text()));
  const shot = (name) => page.screenshot({ path: join(out, `${name}.png`) });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-usage="ws:globe"]', { timeout: 60_000 });
  for (let i = 0; i < 12; i++) {
    if (await page.locator('.dialog-scrim').count()) await page.evaluate(() => document.querySelector('.dialog-scrim .dialog-head button')?.click());
    await page.waitForTimeout(250);
  }
  await page.click('[data-usage="ws:globe"]');
  await page.waitForFunction(() => !!globalThis.__globeCamera, null, { timeout: 30_000 });

  // Dropped on the globe, loaded, and back by itself.
  await page.evaluate(() => {
    const i = document.createElement('input');
    Object.assign(i, { type: 'file', id: 'probe-files' });
    i.style.display = 'none';
    document.body.append(i);
  });
  await page.setInputFiles('#probe-files', file);
  await page.evaluate(() => {
    const dt = new DataTransfer();
    for (const f of document.querySelector('#probe-files').files) dt.items.add(f);
    for (const type of ['dragover', 'drop']) document.querySelector('.stage').dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  const go = page.getByTestId('load-card-go');
  await go.waitFor({ timeout: 60_000 }).catch(() => undefined);
  if (await go.count()) await go.click();
  const back = await page.waitForFunction(() => (globalThis.__globeCamera?.units().units ?? 0) > 0, null, { timeout: 90_000 }).then(() => true, () => false);
  await shot('1-back');
  check(back, 'the World map comes back by itself with the recording');
  const settle = async (ms) => {
    const t0 = Date.now();
    await page.waitForTimeout(600);
    while (Date.now() - t0 < ms) {
      if (await page.evaluate(() => globalThis.__globeCamera.idle())) return true;
      await page.waitForTimeout(300);
    }
    return false;
  };
  await settle(45_000);
  const cam = () => page.evaluate(() => globalThis.__globeCamera.get());
  const c0 = await cam();
  check(Math.abs(c0.lat - 46.6) < 0.2 && Math.abs(c0.lon - 7.9) < 0.3 && c0.range < 200_000, `the view is over it (${c0.lat.toFixed(2)}, ${c0.lon.toFixed(2)}, ${Math.round(c0.range)} m)`);
  const s0 = await page.evaluate(() => globalThis.__globeCamera.units());
  check(s0.units === 120 && s0.figures > 110, `every unit is there (${JSON.stringify(s0)})`);
  await shot('2-over');

  // Playing: the clock runs, trails grow.
  await page.click('[data-usage="globe:unitsPlay"]');
  await page.waitForTimeout(6000);
  const s1 = await page.evaluate(() => globalThis.__globeCamera.units());
  check(s1.clock - s0.clock > 4 && s1.clock - s0.clock < 8, `it plays at the speed chosen (${(s1.clock - s0.clock).toFixed(1)} s in 6 s)`);
  check(s1.trailPoints > 500 && s1.tips > 100, `the trails are there (${s1.trailPoints} points, ${s1.tips} up to their units)`);

  // Frames while playing and turning.
  const play = await page.evaluate(async () => {
    const g = globalThis.__globeCamera;
    const log = globalThis.__globeFrames;
    g.set({ lat: 46.6, lon: 7.9, range: 9000, tilt: 1.1 });
    await new Promise((r) => setTimeout(r, 4000));
    log.work.length = 0;
    log.gap.length = 0;
    await new Promise((res) => {
      let i = 0;
      const step = () => {
        g.set({ heading: (i / 600) * Math.PI * 2 });
        if (++i < 600) requestAnimationFrame(step);
        else res();
      };
      requestAnimationFrame(step);
    });
    return { work: [...log.work], gap: log.gap.slice(1) };
  });
  const r = { frames: play.work.length, workP50: pct(play.work, 50), workP99: pct(play.work, 99), workMax: Math.max(...play.work), gapP50: pct(play.gap, 50), gapP99: pct(play.gap, 99), gapMax: Math.max(...play.gap) };
  console.log('playing and turning, 120 units', JSON.stringify(r));
  writeFileSync(join(out, 'frames.json'), JSON.stringify({ ...r, limits: LIMITS }, null, 2));
  check(r.workP99 < LIMITS.workP99 && r.workMax < LIMITS.workMax, `the work of a frame: p99 ${r.workP99.toFixed(1)} ms, most ${r.workMax.toFixed(1)} ms`);
  check(r.gapP99 < LIMITS.gapP99, `time between frames: p99 ${r.gapP99.toFixed(1)} ms`);
  await page.click('[data-usage="globe:unitsPlay"]');
  await settle(30_000);
  await shot('3-turned');

  // The figures and trails are seen: pixels that go with the switch.
  const seen = async () => (await page.screenshot({ clip: { x: 500, y: 150, width: 700, height: 550 } })).toString('base64');
  const differ = (a, b) =>
    page.evaluate(
      async ([x, y]) => {
        const px = async (s) => {
          const i = await createImageBitmap(await (await fetch(`data:image/png;base64,${s}`)).blob());
          const c = new OffscreenCanvas(i.width, i.height).getContext('2d');
          c.drawImage(i, 0, 0);
          return c.getImageData(0, 0, i.width, i.height).data;
        };
        const [p, q] = [await px(x), await px(y)];
        let n = 0;
        for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) > 40) n++;
        return n;
      },
      [a, b],
    );
  const on = await seen();
  await page.click('[data-usage="globe:units"]');
  await page.waitForTimeout(800);
  const off = await seen();
  await page.click('[data-usage="globe:units"]');
  await page.waitForTimeout(800);
  const px = await differ(on, off);
  check(px > 2500, `figures and trails can be seen (${px} pixels)`);

  // Close to the ground: a tank on the terrain, picked by a click, followed.
  const who = async (label) => page.evaluate((l) => globalThis.__globeCamera.unitNamed(l), label);
  for (const [label, range, ground] of [['Tank 1', 60, true], ['Soldier 3', 40, true], ['Pilot 1', 120, false]]) {
    const id = await who(label);
    const at = await page.evaluate((i) => globalThis.__globeCamera.unitAt(i), id);
    if (!at) {
      check(false, `${label} is there`);
      continue;
    }
    await page.evaluate(([la, lo, rg]) => globalThis.__globeCamera.set({ lat: la, lon: lo, range: rg, tilt: 1.1, heading: 0.6 }), [at[0], at[1], 400]);
    await settle(30_000);
    await page.evaluate((i) => globalThis.__globeCamera.followUnit(i), id);
    await page.waitForTimeout(1600);
    await page.evaluate((rg) => globalThis.__globeCamera.zoomTo(rg), range);
    await settle(20_000);
    const h = await page.evaluate((i) => globalThis.__globeCamera.unitOverGround(i), id);
    if (ground) check(Math.abs(h) < 0.5, `${label} stands on the ground (${h?.toFixed(2)} m)`);
    else check(h > 1000, `${label} flies at its height (${Math.round(h)} m over the ground)`);
    await shot(`4-${label.replace(' ', '-').toLowerCase()}`);
    await page.click('[data-usage="globe:unitsPlay"]');
    const path = await page.evaluate(async (i) => {
      const p = [];
      for (let k = 0; k < 180; k++) {
        await new Promise((q) => requestAnimationFrame(q));
        p.push(globalThis.__globeCamera.unitOnScreen(i));
      }
      return p.filter(Boolean);
    }, id);
    await page.click('[data-usage="globe:unitsPlay"]');
    const steps = path.slice(1).map((q, k) => Math.hypot(q.x - path[k].x, q.y - path[k].y));
    const off = path.map((q) => Math.hypot(q.x - 0.5, q.y - 0.5));
    check(path.length > 150 && Math.max(...off) < 0.04, `${label} stays in the middle (${(Math.max(...off) * 900).toFixed(1)} px off at most)`);
    check(pct(steps, 99) * 900 < 1.5, `${label} does not shake (${(pct(steps, 99) * 900).toFixed(2)} px from frame to frame, p99)`);
  }

  // A drag lets go, and the view comes back to the ground.
  await page.mouse.move(800, 480);
  await page.mouse.down();
  await page.mouse.move(870, 520, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(800);
  const c1 = await cam();
  check(await page.evaluate(() => !globalThis.__globeCamera.following()), 'dragging the map lets go of the unit');
  check(c1.height < 4500, `and the view looks at the ground (${Math.round(c1.height)} m)`);
  await settle(20_000);
  await shot('5-let-go');

  // The other tabs go on from here.
  const clock = (await page.evaluate(() => globalThis.__globeCamera.units())).clock;
  await page.click('[data-usage="ws:match"]');
  await page.waitForTimeout(3000);
  const main = await page.evaluate(() => (globalThis.__3dheat ? globalThis.__3dheat.useStore.getState().timeline.playhead : null));
  if (main !== null) check(Math.abs(main - clock) < 0.5, `Match goes on where the globe was (${main.toFixed(1)} s, ${clock.toFixed(1)} s)`);
  await shot('6-match');
  check(!errors.length, `no errors on the page${errors.length ? `: ${[...new Set(errors)].slice(0, 5).join(' | ').slice(0, 900)}` : ''}`);
} catch (e) {
  check(false, `the probe ran to its end: ${e instanceof Error ? e.message.slice(0, 600) : e}`);
} finally {
  clearInterval(watchdog);
  await browser.close().catch(() => undefined);
  server.close();
}
console.log(`browser memory at most ${(peak / 2 ** 30).toFixed(1)} GB; pictures in ${out}`);
console.log(failures.length ? `${failures.length} failed` : 'all passed');
process.exit(failures.length ? 1 : 0);
