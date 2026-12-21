/**
 * Level switch probe (user 2026-12-20: "I want to change the map but it doesn't do it - 3DHeat is stuck on
 * Berlin"): loads data whose map has a level in the levels folder, lets the automatic level come, then picks
 * another map in Map and background and checks it is on screen and stays there (nothing puts the data's level
 * back); Unload the level and a pick again; then 3DHeat started again from the Match tab (the workspace put back,
 * its level with it, no level panel open) and a pick again, which must stand. Exits 1 on the first failure.
 *
 *   node tools/check-level-switch.mjs <dev server address> <data file>
 *   node tools/check-level-switch.mjs --app <3dheat-app.exe> <data file> --levels <levels folder> [--out DIR]
 *
 * The dev server needs the levels folder (HEAT3D_LEVELS) holding the data's map and others. The app is started
 * hidden (never takes the focus), with a data folder, WebView2 profile and session port of its own (`--out`), and
 * started again for the last step. Pictures go to the folder in HEAT3D_SHOTS (none when unset). Hold the GPU lock
 * (agent rules) while it runs.
 */
import { execFile, spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const argv = process.argv.slice(2);
const opt = (n) => {
  const i = argv.indexOf(`--${n}`);
  if (i < 0) return null;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};
const exe = opt('app');
const levels = opt('levels');
const out = resolve(opt('out') ?? join(process.env.TEMP ?? '.', 'heat3d-level-switch'));
const [url, data] = exe ? [null, argv[0]] : [argv[0], argv[1]];
if ((!exe && !url) || !data || (exe && !levels)) {
  console.log('usage: node tools/check-level-switch.mjs <dev server address> <data file>\n       node tools/check-level-switch.mjs --app <exe> <data file> --levels <folder> [--out DIR]');
  process.exit(2);
}
const dir = process.env.HEAT3D_SHOTS;
const shot = (p, name) => (dir ? p.screenshot({ path: `${dir}/${name}` }).catch(() => {}) : Promise.resolve());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = false;
const fail = (m) => {
  console.log('FAIL', m);
  failed = true;
};

// ------------------------------------------------------------------ the page: a browser, or the app (hidden)

let browser = null;
let app = null;

async function openApp() {
  mkdirSync(out, { recursive: true });
  const cdp = 9520 + Math.floor(Math.random() * 40);
  const proc = spawn(exe, [], {
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${cdp} --disable-features=CalculateNativeWinOcclusion --disable-renderer-backgrounding --disable-background-timer-throttling --renderer-process-limit=2 --num-raster-threads=2`,
      HEAT3D_HIDDEN_WINDOW: '1',
      HEAT3D_DATA_DIR: join(out, 'data'),
      WEBVIEW2_USER_DATA_FOLDER: join(out, 'webview2'),
      HEAT3D_LEVELS: levels,
      // Never the user's session port.
      HEAT3D_SESSION_PORT: '7961',
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  app = { proc };
  for (const until = Date.now() + 120000; !browser && Date.now() < until; ) {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`).catch(() => null);
    if (!browser) await sleep(300);
  }
  if (!browser) throw new Error('the app did not open its DevTools port');
  for (let i = 0; i < 600; i++) {
    const p = browser
      .contexts()
      .flatMap((c) => c.pages())
      .find((x) => /^http:\/\/127\.0\.0\.1:\d+\/(\?.*)?$/.test(x.url()));
    if (p) {
      await p.waitForFunction(() => !!globalThis.__heat3dSoak, null, { timeout: 120000 });
      return p;
    }
    await sleep(100);
  }
  throw new Error('no viewer page in the app');
}

function closeApp() {
  return new Promise((r) => {
    if (!app) return r();
    execFile('taskkill', ['/PID', String(app.proc.pid), '/T', '/F'], () => r());
    app = null;
    browser = null;
  }).then(() => sleep(2000));
}

async function open() {
  if (exe) return openApp();
  browser = await chromium.launch({ headless: true, args: ['--renderer-process-limit=2', '--num-raster-threads=2', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage();
  await p.goto(url, { waitUntil: 'load' });
  await p.waitForFunction(() => !!globalThis.__heat3dSoak, null, { timeout: 90000 });
  return p;
}

/** 3DHeat started again (the app closed and opened; the browser's page reloaded). */
async function restart(p) {
  if (!exe) {
    await p.reload({ waitUntil: 'load' });
    await p.waitForFunction(() => !!globalThis.__heat3dSoak, null, { timeout: 90000 });
    return p;
  }
  await closeApp();
  return openApp();
}

/** The data dropped on the view, as a user drops it, then Load. */
async function loadData(p) {
  await clearDialogs(p);
  const name = data.split(/[\\/]/).pop();
  await p.route(`**/__probe/${name}`, (r) => r.fulfill({ body: readFileSync(data), contentType: 'application/octet-stream' }));
  await p.evaluate(async (file) => {
    const blob = await (await fetch(`/__probe/${file}`)).blob();
    const dt = new DataTransfer();
    dt.items.add(new File([blob], file));
    document.querySelector('.stage').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, name);
  await p.unrouteAll({ behavior: 'ignoreErrors' });
  const go = p.locator('[data-testid=load-card-go]');
  await go.waitFor({ timeout: 60000 }).catch(() => {});
  if (await go.isVisible().catch(() => false)) await go.click();
}

/** A dialog over the view (the app's first start asks a question or two): said in the log, then closed. */
async function clearDialogs(p) {
  for (let i = 0; i < 3 && (await p.$('.dialog-scrim')); i++) {
    const text = await p.$eval('.dialog-scrim', (d) => d.innerText.replace(/\s+/g, ' ').slice(0, 160)).catch(() => '');
    console.log('dialog:', text);
    await p.keyboard.press('Escape');
    await sleep(500);
    if (await p.$('.dialog-scrim')) {
      const close = p.locator('.dialog-scrim button').filter({ hasText: /^(Close|Later|Not now|Skip|Cancel|No)/i }).first();
      if (await close.count()) await close.click().catch(() => {});
      await sleep(500);
    }
  }
}

// `__heat3dSoak` (src/soak/hook.ts): in the app, the dev server and a page opened with `?soak`.
const levelName = (p) => p.evaluate(() => globalThis.__heat3dSoak?.state().level ?? null).catch(() => null);
const stemOf = (n) => n.split('/').pop().replace(/\.(glb|gltf)$/i, '');

/** Map and background open, another map of the game picked, Load pressed; resolves to the path picked. */
async function pickOther(p, avoid) {
  await clearDialogs(p);
  if (!(await p.$('select[data-catalog-game]'))) {
    // The chip's "change" opens Map and background; else the panel by the dev server's module.
    const change = await p.$('[data-testid="auto-level"] button.link');
    if (change) await change.click();
    else
      await p.evaluate(async () => {
        const { reveal } = await import('/src/ui/shell/commands.ts').catch(() => ({}));
        if (reveal) await reveal({ path: ['heat.levelPanel.title'] });
      });
  }
  await p.waitForSelector('select[data-catalog-game]', { timeout: 30000 });
  const map = await p.$('select[data-catalog-map]');
  const opts = await map.$$eval('option', (o) => o.map((x) => x.value));
  const want = opts.find((v) => !avoid || !v.toLowerCase().includes(avoid.toLowerCase()));
  await map.selectOption(want);
  await p.click('button[data-catalog-load]');
  return want;
}

/** The level on screen becomes `stem`'s, then stays so for `holdMs`. */
async function stays(p, stem, what, holdMs = 12000) {
  const want = stem.toLowerCase();
  let name = null;
  for (const t0 = Date.now(); Date.now() - t0 < 90000; await sleep(500)) {
    name = await levelName(p);
    if (name && name.toLowerCase().includes(want)) break;
  }
  if (!name || !name.toLowerCase().includes(want)) return fail(`${what}: the level is ${name}, not ${stem}`);
  for (const t1 = Date.now(); Date.now() - t1 < holdMs; ) {
    await sleep(500);
    const now = await levelName(p);
    if (!now || !now.toLowerCase().includes(want)) return fail(`${what}: ${stem} was replaced by ${now}`);
  }
  console.log('ok', what, name);
}

try {
  let p = await open();
  p.on('pageerror', (e) => console.log('pageerror', e.message));
  await loadData(p);
  let auto = null;
  for (const t0 = Date.now(); Date.now() - t0 < 120000 && !auto; ) {
    auto = await levelName(p);
    if (!auto) await sleep(500);
  }
  if (!auto) {
    await shot(p, '0-no-auto.png');
    throw new Error(`no automatic level came (${JSON.stringify(await p.evaluate(() => globalThis.__heat3dSoak?.state()))})`);
  }
  console.log('auto level', auto);
  const autoStem = stemOf(auto);
  await shot(p, '1-auto.png');

  await stays(p, stemOf(await pickOther(p, autoStem)), 'another map picked');
  if (!(await p.$('[data-testid="level-mismatch"]'))) fail("no note that the map shown is not the data's");
  await shot(p, '2-picked.png');

  // Unload the level, then pick again.
  const unload = await p.$('[data-testid="unload-level"]');
  if (!unload) fail('no Unload the level button');
  else {
    await unload.click();
    await sleep(3000);
    const after = await levelName(p);
    if (after) fail(`after Unload the level, ${after} is on screen`);
    await stays(p, stemOf(await pickOther(p, autoStem)), 'picked after unloading');
  }

  // Started again on the Match tab (no level panel open there, as the user was): the workspace comes back with its
  // level, and a pick then stands (the level the restore asked for is never loaded over it).
  await clearDialogs(p);
  const matchTab = p.locator('[data-usage="ws:match"]');
  if (await matchTab.count()) await matchTab.first().click();
  else fail('no Match tab');
  await sleep(12000);
  p = await restart(p);
  p.on('pageerror', (e) => console.log('pageerror', e.message));
  const kept = await p.waitForFunction(() => globalThis.__heat3dSoak?.state().level ?? null, null, { timeout: 90000 }).then(
    (h) => h.jsonValue(),
    () => null,
  );
  console.log('level put back after the start', kept);
  await sleep(2000);
  await stays(p, stemOf(await pickOther(p, kept ? stemOf(kept) : autoStem)), 'picked after starting again', 20000);
  await shot(p, '3-after-restart.png');
} catch (e) {
  fail(e instanceof Error ? e.message : String(e));
} finally {
  if (exe) await closeApp();
  else await browser?.close();
}
process.exit(failed ? 1 : 0);
