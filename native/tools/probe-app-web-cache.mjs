/**
 * The app itself, two copies of it on one data folder and one WebView2 folder (an installed app and
 * an update, or the user's app and a test build): each start must show its own copy's viewer, keep
 * the page's settings, and empty the web engine's disk cache exactly when the copy changed
 * (`app-tauri/src/web_cache.rs`). Seen 2026-12-13: an installed app showed another build's viewer.
 *
 *   node native/tools/probe-app-web-cache.mjs [--exe <3dheat-app.exe>] [--out <scratch folder>]
 *
 * Copies the exe into two folders, each with a small `dist` of its own beside it (served by the
 * window's loopback server), and starts them A, B, B, A with the window hidden (HEAT3D_HIDDEN_WINDOW,
 * no focus taken), their own data, WebView2 and config folders (nothing of the user's is touched), no
 * session hosted, no update check. A page on another local port that the engine may keep for days
 * (Last-Modified only) shows whether the cache was emptied: asked again after A -> B and B -> A,
 * not after B -> B. Windows only. Hold the GPU lock; check that no game runs. Exit code 0 = pass.
 */

import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const target = process.env.CARGO_TARGET_DIR ?? resolve(import.meta.dirname, '..', 'target');
const exe = arg('exe', join(target, 'debug', '3dheat-app.exe'));
const out = resolve(arg('out', join(target, 'probe-app-web-cache')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CDP = 9347;

rmSync(out, { recursive: true, force: true });
const copy = (name) => {
  const dir = join(out, name);
  mkdirSync(join(dir, 'dist', 'assets'), { recursive: true });
  copyFileSync(exe, join(dir, '3dheat-app.exe'));
  writeFileSync(join(dir, 'dist', 'index.html'), `<!doctype html><title>${name}</title><script src="/assets/app.js"></script>`);
  writeFileSync(join(dir, 'dist', 'assets', 'app.js'), `document.title += ' js-${name}';`);
  return dir;
};
const apps = { A: copy('copy-a'), B: copy('copy-b') };
const configDir = join(out, 'appdata', 'io.github.holdi601.heat3d');
mkdirSync(configDir, { recursive: true });
writeFileSync(join(configDir, 'hosting.json'), JSON.stringify({ autostart: false, networkAsked: false }));

// Something the engine keeps without asking (only a date, weeks old): asked again only after the cache was emptied.
let hits = 0;
const kept = createServer((req, res) => {
  hits++;
  res.writeHead(200, { 'content-type': 'text/javascript', 'last-modified': new Date(Date.now() - 60 * 86_400_000).toUTCString(), 'access-control-allow-origin': '*' });
  res.end('1');
});
await new Promise((r) => kept.listen(0, '127.0.0.1', r));
const keptUrl = `http://127.0.0.1:${kept.address().port}/kept.js`;

async function run(which) {
  const app = spawn(join(apps[which], '3dheat-app.exe'), [], {
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP}`,
      HEAT3D_HIDDEN_WINDOW: '1',
      HEAT3D_NO_UPDATE: '1',
      HEAT3D_DATA_DIR: join(out, 'data'),
      WEBVIEW2_USER_DATA_FOLDER: join(out, 'webview2'),
      APPDATA: join(out, 'appdata'),
      HEAT3D_EXTRACTORS_TEST_DATA: join(out, 'extractors'),
      HEAT3D_EXTRACTORS_TEST_GITHUB: 'http://127.0.0.1:9',
      HEAT3D_LEVELS: join(out, 'levels'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let log = '';
  app.stdout.on('data', (d) => (log += d));
  app.stderr.on('data', (d) => (log += d));
  let browser;
  try {
    for (let i = 0; i < 120 && !browser; i++) {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`).catch(() => undefined);
      if (!browser) await sleep(500);
    }
    if (!browser) throw new Error(`no WebView2 to connect to:\n${log}`);
    let page;
    for (let i = 0; i < 120 && !page; i++) {
      page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().startsWith('http://127.0.0.1'));
      if (!page) await sleep(250);
    }
    if (!page) throw new Error(`the window never loaded its viewer: ${browser.contexts().flatMap((c) => c.pages()).map((p) => p.url())}`);
    await page.waitForFunction(() => document.title.includes(' js-'), null, { timeout: 30_000 });
    const before = hits;
    const r = await page.evaluate(async (u) => {
      const setting = localStorage.getItem('probe-setting');
      localStorage.setItem('probe-setting', 'kept');
      await (await fetch(u)).text();
      return { title: document.title, setting };
    }, keptUrl);
    await sleep(8000); // the cache and local storage write their entries down (the app is ended, not closed)
    await browser.close().catch(() => {});
    return { ...r, asked: hits > before, log: log.split(/\r?\n/).filter((l) => l.includes('web cache')) };
  } finally {
    // Ended (a hidden window takes no close message); the cache's entries are on disk by now.
    try {
      execFileSync('taskkill', ['/F', '/T', '/PID', String(app.pid)], { stdio: 'ignore' });
    } catch {}
    for (let i = 0; i < 100 && app.exitCode === null && app.signalCode === null; i++) await sleep(100);
    await sleep(2000); // its WebView2 lets the folder go
  }
}

const marker = join(out, 'data', 'window-build.txt');
const steps = [];
try {
  for (const [which, emptied] of [['A', true], ['B', true], ['B', false], ['A', true]]) {
    const r = await run(which);
    const name = which === 'A' ? 'copy-a' : 'copy-b';
    const checks = {
      ownViewer: r.title === `${name} js-${name}`,
      settingsKept: steps.length === 0 ? r.setting === null : r.setting === 'kept',
      cache: r.asked === emptied,
      noted: existsSync(marker),
    };
    steps.push({ copy: which, ...r, emptiedExpected: emptied, marker: existsSync(marker) ? readFileSync(marker, 'utf8') : null, checks, ok: Object.values(checks).every(Boolean) });
  }
} finally {
  kept.close();
}
const pass = steps.every((s) => s.ok);
console.log(JSON.stringify({ pass, steps }, null, 1));
if (pass) rmSync(out, { recursive: true, force: true });
process.exit(pass ? 0 : 1);
