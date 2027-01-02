/**
 * The heat of near misses and the sides' own colours as a user meets them, in a browser and in the app
 * (docs/near-misses.md, docs/team-heat.md#sides-have-their-usual-colour), on one made-up match (a CSV of 24,000
 * samples, two sides with Red first in the list, 150 near misses at two spots, 12 kills):
 *
 *   browser      the dev server's page, which holds every row itself;
 *   app          the app, whose core holds the rows and the page a copy of them all;
 *   app, thinned the same with room for 6,000 rows in the page: the copy has every 5th sample or so, every event.
 *
 * In each: every near miss is there, "Heat from near misses" ticked on the Filter page draws exactly them at their
 * places, a real mouse click on the hotter spot opens the pick card with "Miss distance here" and that spot's median and
 * count, and in Team heat the red side's ground is red and the blue side's blue. All three must say the same.
 *
 *   node tools/smoke-near-miss-heat.mjs [--url=http://127.0.0.1:5296/] [--port=5296] [--exe=<3dheat-app.exe>] [--out=<dir>]
 *
 * Without `--exe` only the browser part runs; `--exe` alone with `--no-browser` only the app's. Starts its own dev
 * server unless `--url` is given. The app's window is hidden (`HEAT3D_HIDDEN_WINDOW`). Hold the GPU lock (agent rules).
 */
import { execFile, spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, guardedEnv, GUARD_ARGS } from './browser-guard.mjs';
import { ownAppEnv, RELAY_OFF } from './own-app-env.mjs';

const argv = process.argv.slice(2);
const opt = (name, def = null) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const OUT = resolve(opt('out', join(process.env.TEMP ?? '.', 'heat3d-near-miss-heat')));
const PORT = Number(opt('port', 5296));
const EXE = opt('exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};

// ---------------------------------------------------------------- the match

const SPOTS = [
  { x: 300, y: 100, misses: 120, from: 0.4 },
  { x: 220, y: -140, misses: 30, from: 1.1 },
];
/** Rows as text, and what must come out: near misses in all, and at the hotter spot their median distance. */
function match() {
  let seed = 11;
  const R = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const head = 'time,player,team,x,y,z,event,other,weapon,missKind,missRole,missDistance,burst,fromX,fromY,fromZ';
  const rows = [];
  const put = (t, who, team, x, y, more = 'position,,,,,,,,,') => rows.push([t, `${t.toFixed(2)},${who},${team},${x.toFixed(2)},${y.toFixed(2)},0,${more}`]);
  for (let u = 0; u < 8; u++) {
    const red = u < 4;
    for (let k = 0; k < 3000; k++) {
      const t = k * 0.1;
      // Red's first two stand where they are shot at; the others walk in their own half.
      const still = red ? SPOTS[u] : null;
      const x = still ? still.x : (red ? 260 : -260) + Math.cos(t / 9 + u) * 60;
      put(t, `${red ? 'red' : 'blue'}-${u}`, red ? 'Red' : 'Blue', x, still ? still.y : Math.sin(t / 7 + u) * 160);
    }
  }
  const at = [];
  SPOTS.forEach((s, u) => {
    for (let i = 0; i < s.misses; i++) {
      const d = s.from + R() * 0.5;
      if (u === 0) at.push(d);
      put(i * 2, `red-${u}`, 'Red', s.x, s.y, `nearmiss,blue-4,rifle,beside,target,${d.toFixed(3)},${u * 1000 + i},-260,0,1.5`);
    }
  });
  for (let i = 0; i < 12; i++) put(1 + i * 10, 'blue-5', 'Blue', -200, 40 + i, 'kill,red-3,rifle,,,,,,,');
  // Red's rows come first at every moment: its label is the first of the list.
  rows.sort((a, b) => a[0] - b[0]);
  at.sort((a, b) => a - b);
  return { text: [head, ...rows.map((r) => r[1])].join('\n') + '\n', rows: rows.length, misses: SPOTS[0].misses + SPOTS[1].misses, median: (at[59] + at[60]) / 2 };
}

// ---------------------------------------------------------------- what is looked at, the same in every window

/** RGB of the view at a CSS place of its canvas: the app draws it on its own viewport, under the page. */
async function pixelsOf(p, app, name) {
  let png;
  if (app) {
    png = await p.evaluate(async () => {
      const got = await globalThis.__TAURI_INTERNALS__.invoke('viewport_capture', { after: 0, shared: null });
      const [w, h] = new Uint32Array(got, 0, 2);
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(got, 8, w * h * 4), w, h), 0, 0);
      return c.toDataURL('image/png').split(',')[1];
    });
  } else png = (await p.locator('canvas').first().screenshot()).toString('base64');
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(png, 'base64'));
  return (at) =>
    p.evaluate(
      async ({ png, at }) => {
        const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
        const img = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const [w, h] = globalThis.__3dheat_engine.viewSize();
        const c = new OffscreenCanvas(img.width, img.height).getContext('2d');
        c.drawImage(img, 0, 0);
        const d = c.getImageData(Math.round((at.x * img.width) / w) - 2, Math.round((at.y * img.height) / h) - 2, 5, 5).data;
        const sum = [0, 0, 0];
        for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) sum[k] += d[i + k] / 25;
        return sum.map(Math.round);
      },
      { png, at },
    );
}

/** Where a place of the data is in the view, CSS px of the canvas. */
const project = (p, s) => p.evaluate((q) => {
  const e = globalThis.__3dheat_engine;
  const b = e.dataset.bounds;
  // The file's (x, y) lie on the ground; which of the view's axes they became is the load's own business.
  const row = e.dataset;
  let best = 0, d = Infinity;
  for (let i = 0; i < row.count; i++) {
    if (row.personLabels[row.personId[i]] !== q.who) continue;
    const k = Math.abs(row.time[i] - q.t);
    if (k < d) (d = k), (best = i);
  }
  const at = { x: row.px[best], y: row.py[best], z: row.pz[best] };
  const s = e.project(at.x, at.y, at.z);
  return { x: s.x, y: s.y, at, mid: { x: (b.minX + b.maxX) / 2, y: b.minY, z: (b.minZ + b.maxZ) / 2 } };
}, s);

/** Loads the match (`load` runs in the page) and waits until the view shows it with its events. */
async function shown(p, want, load, arg) {
  await p.evaluate(() => (globalThis.__before = globalThis.__3dheat_engine.dataset));
  await p.evaluate(load, arg);
  const there = (rows) => {
    const d = globalThis.__3dheat_engine.dataset;
    return !!d && d !== globalThis.__before && (d.native?.rows ?? d.count) === rows && d.attrs.some((a) => a.name === 'event' && a.categories);
  };
  await p.waitForFunction(there, want.rows, { timeout: 120_000 }).catch(async () => {
    const has = await p.evaluate(() => ((d) => (d ? `${d.count} rows, core ${d.native?.rows}, columns ${d.attrs.map((a) => a.name)}` : 'nothing'))(globalThis.__3dheat_engine.dataset));
    throw new Error(`the match of ${want.rows} rows was not shown: ${has}`);
  });
}

async function walk(name, p, app, want) {
  const file = name.replace(/\W+/g, '-');
  const store = (fn, arg) => p.evaluate(`(async () => { const st = ${app ? 'await globalThis.__heat3dNative.store()' : 'globalThis.__3dheat.useStore'}; return (${fn})(st, ${JSON.stringify(arg ?? null)}); })()`);
  const got = await p.evaluate(() => {
    const e = globalThis.__3dheat_engine;
    const d = e.dataset;
    const ev = d.attrs.find((a) => a.name === 'event');
    const near = ev.categories.findIndex((c) => /near_?miss/i.test(c));
    let misses = 0;
    for (let i = 0; i < d.count; i++) if (ev.data[i] === near) misses++;
    return { rows: d.count, misses, step: d.native?.pageStep ?? 1, core: d.native?.rows ?? 0, teams: d.teamLabels };
  });
  check(`${name}: every near miss is in the page's rows`, got.misses === want.misses, `${got.misses} of ${want.misses}; ${got.rows} rows in the page, every ${got.step}. sample, ${got.core} in the core, teams ${got.teams}`);

  // From above, both halves of the field in view.
  await p.evaluate(() => {
    const b = globalThis.__3dheat_engine.dataset.bounds;
    const c = { x: (b.minX + b.maxX) / 2, y: b.minY, z: (b.minZ + b.maxZ) / 2 };
    globalThis.__3dheat_engine.placeCamera({ x: c.x, y: c.y + 700, z: c.z + 30 }, c);
  });

  // ---- the sides' colours in Team heat.
  await store("(s) => { s.getState().setMode('team'); s.getState().patchTimeline({ mode: 'all' }); }");
  await sleep(4000);
  // One who walks: a line of samples, not the single spot of one who stands.
  const red = await project(p, { who: 'red-2', t: 100 });
  const blue = await project(p, { who: 'blue-5', t: 100 });
  const pixel = await pixelsOf(p, app, `${file}-team`);
  const [r, b] = [await pixel(red), await pixel(blue)];
  check(`${name}: Red is red, though first in the list`, r[0] > r[2] + 25, `rgb ${r}`);
  check(`${name}: Blue is blue`, b[2] > b[0] + 25, `rgb ${b}`);

  // ---- the near misses, switched on as a user does.
  await store("(s) => s.getState().setMode('heat')");
  await p.locator('.dock-strip').getByRole('button', { name: 'Filter' }).first().click({ timeout: 10_000 }).catch(async (e) => {
    // What stands there instead, for whoever reads the log.
    const there = await p.evaluate(() => [...document.querySelectorAll('.dock-strip button, dialog, [role=dialog]')].map((x) => `${x.tagName}:${(x.getAttribute('aria-label') ?? x.textContent ?? '').slice(0, 60)}`)).catch(() => []);
    console.log(`     no Filter button to click: ${there.join(' | ')}`);
    await p.screenshot({ path: join(OUT, `${file}-no-filter.png`) }).catch(() => {});
    throw e;
  });
  const section = p.getByRole('button', { name: 'Narrowly missed', exact: true }).filter({ visible: true }).first();
  await section.waitFor({ timeout: 20_000 }).catch(async (e) => {
    await p.screenshot({ path: join(OUT, `${file}-no-section.png`) });
    throw e;
  });
  const box = p.getByText('Heat from near misses', { exact: true }).first();
  if (!(await box.isVisible())) await section.click();
  await box.click();
  await sleep(4000);
  const drawn = await p.evaluate(() => {
    const d = globalThis.__3dheat_engine.heatRows;
    const w = d?.attrs.find((a) => a.name.startsWith('\u0000nearmiss.weight'));
    if (!w) return null;
    let sum = 0, rows = 0;
    for (let i = 0; i < d.count; i++) if (w.data[i] > 0) (sum += w.data[i]), rows++;
    return { rows, sum: Math.round(sum * 1000) / 1000 };
  });
  check(`${name}: the heat is the near misses alone`, drawn?.rows === want.misses, JSON.stringify(drawn));
  const said = await p.getByTestId('caption-count').innerText({ timeout: 10_000 }).catch(() => 'no count');
  check(`${name}: the row above the view counts the misses drawn`, new RegExp(`^(about )?${want.misses} `).test(said.replace(/\s+/g, ' ').trim()), said.replace(/\s+/g, ' '));
  const spot = await project(p, { who: 'red-0', t: 100 });
  const pixels = await pixelsOf(p, app, `${file}-misses`);
  const [hot, off] = [await pixels(spot), await pixels(await project(p, { who: 'blue-5', t: 100 }))];
  check(`${name}: heat at the spot, none where nobody was missed`, Math.max(...hot.map((v, i) => Math.abs(v - off[i]))) > 40, `rgb ${hot} against ${off}`);

  // ---- a click on the spot.
  const at = await p.locator('canvas').first().boundingBox();
  await p.mouse.move(at.x + spot.x + 1, at.y + spot.y + 1);
  // The first click on the view only gives it the keyboard.
  await p.mouse.click(at.x + spot.x + 1, at.y + spot.y + 1);
  await sleep(800);
  await p.mouse.click(at.x + spot.x + 1, at.y + spot.y + 1);
  const line = p.locator('[data-testid=pick-sum-miss]');
  const text = await line.innerText({ timeout: 20_000 }).catch(() => 'no such line on the card');
  await p.screenshot({ path: join(OUT, `${file}-click.png`) });
  const nums = text.match(/median ([\d.]+) m, mean ([\d.]+) m \((\d+) miss/);
  check(`${name}: a click says how wide the shots went there`, nums && Math.abs(nums[1] - want.median) < 0.011 && Number(nums[3]) === SPOTS[0].misses, `${text.replace(/\s+/g, ' ')} (${want.median.toFixed(2)} m, ${SPOTS[0].misses} expected)`);
  await box.click();
  return `${got.misses}|${JSON.stringify(drawn)}|${text}`;
}

// ---------------------------------------------------------------- the windows

let server = null;
let app = null;
async function browserPart(m) {
  let base = opt('url');
  if (!base) {
    base = `http://127.0.0.1:${PORT}/`;
    if (await fetch(base).then(() => true, () => false)) throw new Error(`port ${PORT} is somebody else's server`);
    server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: resolve(import.meta.dirname, '..'), env: guardedEnv(join(OUT, 'env')), stdio: 'ignore', windowsHide: true });
    for (let i = 0; i < 240 && !(await fetch(base).then((r) => r.ok, () => false)); i++) await sleep(500);
  }
  const browser = await chromium.launch({ args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', ...GUARD_ARGS] });
  try {
    const p = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await p.route('**/__nearmiss/match.csv', (r) => r.fulfill({ body: m.text, contentType: 'text/csv' }));
    await p.goto(`${base}?backend=webgl2&layout=docks`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
    await p.waitForFunction(() => !!globalThis.__3dheat_engine && !!globalThis.__3dheat, null, { timeout: 180_000 });
    await shown(p, m, () => void globalThis.__3dheat.loadUrls(['/__nearmiss/match.csv']));
    await p.getByRole('button', { name: 'OK', exact: true }).click({ timeout: 2000 }).catch(() => {});
    return await walk('browser', p, false, m);
  } finally {
    await browser.close().catch(() => {});
  }
}

const ps = (command) => new Promise((r) => execFile('powershell', ['-NoProfile', '-Command', command], { windowsHide: true }, () => r()));
async function stopApp() {
  if (!app) return;
  await app.browser?.close().catch(() => {});
  await new Promise((r) => execFile('taskkill', ['/PID', String(app.proc.pid), '/T', '/F'], { windowsHide: true }, () => r()));
  await ps(`Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -like '*${OUT.replace(/'/g, "''")}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`);
  app = null;
}

async function appPart(m) {
  const home = join(OUT, 'app', 'home');
  for (const x of ['Roaming', 'Local']) mkdirSync(join(home, 'AppData', x), { recursive: true });
  const cdp = 9560 + Math.floor(Math.random() * 40);
  const env = {
    ...ownAppEnv(join(OUT, 'app')),
    // Windows gives the app its settings folder by the profile, whatever APPDATA says.
    USERPROFILE: home,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${cdp} --disable-features=CalculateNativeWinOcclusion --disable-renderer-backgrounding --disable-background-timer-throttling --renderer-process-limit=2 --num-raster-threads=2`,
    HEAT3D_HIDDEN_WINDOW: '1',
    HEAT3D_LEVELS: join(OUT, 'env', 'levels'),
    HEAT3D_MODEL_PACK: join(OUT, 'env', 'none'),
    HEAT3D_FIGURE_PACK: join(OUT, 'env', 'none'),
  };
  mkdirSync(join(OUT, 'env', 'levels'), { recursive: true });
  app = { proc: spawn(resolve(EXE), [], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }), log: '' };
  for (const s of [app.proc.stdout, app.proc.stderr]) s.on('data', (d) => app && (app.log += d));
  for (const until = Date.now() + 120_000; !app.browser && Date.now() < until; ) app.browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`).catch(() => sleep(300));
  if (!app.browser) throw new Error(`the app's DevTools port did not open: ${app.log.slice(-1500)}`);
  let p = null;
  for (const until = Date.now() + 120_000; !p && Date.now() < until; await sleep(300)) {
    const c = app.browser.contexts().flatMap((x) => x.pages()).find((x) => /^http:\/\/(127\.0\.0\.1:\d+|tauri\.localhost)\/(\?.*)?$/.test(x.url()));
    if (c && (await c.waitForFunction(() => !!globalThis.__3dheat_engine && !!globalThis.__heat3dNative, null, { timeout: 5000 }).then(() => true, () => false))) p = c;
  }
  if (!p) throw new Error('no viewer page in the app');
  await sleep(2000);
  await p.keyboard.press('Escape');
  await p.getByRole('button', { name: 'OK', exact: true }).click({ timeout: 2000 }).catch(() => {});
  const said = [];
  for (const [name, pageRows] of [['app', null], ['app, thinned', 6000]]) {
    await shown(p, m, async ({ text, pageRows }) => {
      if (pageRows) localStorage.setItem('heat3d.nativePageRows', String(pageRows));
      else localStorage.removeItem('heat3d.nativePageRows');
      await globalThis.__heat3dNative.loadFiles([new File([text], 'match.csv', { type: 'text/csv' })]);
    }, { text: m.text, pageRows });
    await sleep(2000);
    said.push(await walk(name, p, true, m));
    const step = await p.evaluate(() => globalThis.__3dheat_engine.dataset.native?.pageStep ?? 0);
    check(`${name}: held by the core${pageRows ? ', the page a part of it' : ''}`, pageRows ? step > 1 : step === 1, `every ${step}. sample`);
  }
  return said;
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const m = match();
const said = [];
try {
  if (!argv.includes('--no-browser')) said.push(await browserPart(m));
  if (EXE) said.push(...(await appPart(m)));
  if (said.length > 1) check('the same near misses, heat and words everywhere', said.every((s) => s === said[0]), [...new Set(said)].join('  <>  ').replace(/\s+/g, ' '));
} catch (e) {
  check('the run finished', false, String(e?.stack ?? e));
} finally {
  await stopApp();
  server?.kill();
}
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed; pictures in ${OUT}`);
process.exit(failed ? 1 : 0);
