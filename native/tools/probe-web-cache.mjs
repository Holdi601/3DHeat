/**
 * Two builds of the viewer on one origin, in a real browser cache: what the app does when an older
 * and a newer copy run one after the other (the same window port, one web engine data folder).
 * Serves build A from a folder, loads it in a persistent headless Chromium profile, stops, serves
 * build B (other content, same file names, OLDER file dates) on the same port, loads again in the
 * same profile, then A again: each load must show its own build. Seen 2026-12-13: an installed app
 * showed another build's viewer from the cache.
 *
 *   cargo build -p heat3d-server --example window_web   (in native/)
 *   node native/tools/probe-web-cache.mjs [--exe <window_web.exe>] [--port 7980]
 *
 * Uses the app window's own server alone (`examples/window_web.rs`; the session server hands out the
 * viewer the same way, `heat3d_session::web`). Exit code 0 = pass. Hold the GPU lock (a browser runs).
 */

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from '../../tools/browser-guard.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const target = process.env.CARGO_TARGET_DIR ?? resolve(import.meta.dirname, '..', 'target');
const exe = arg('exe', join(target, 'debug', 'examples', process.platform === 'win32' ? 'window_web.exe' : 'window_web'));
const port = Number(arg('port', 7980));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const root = mkdtempSync(join(tmpdir(), 'heat3d-web-cache-'));
const build = (name, when) => {
  const dir = join(root, name);
  mkdirSync(join(dir, 'assets'), { recursive: true });
  // The same names in both builds (a page and a file that is not named by its hash), other content.
  writeFileSync(join(dir, 'index.html'), `<!doctype html><title>${name}</title><script src="/assets/app.js"></script>`);
  writeFileSync(join(dir, 'assets', 'app.js'), `document.title += ' js-${name}';`);
  for (const f of ['index.html', join('assets', 'app.js')]) utimesSync(join(dir, f), when, when);
  return dir;
};
const day = 86_400_000;
const a = build('build-a', new Date(Date.now() - 2 * day));
const b = build('build-b', new Date(Date.now() - 20 * day)); // older dates than A: dates must not decide

async function serve(dir) {
  // The extractors' test variables: nothing of the user's is read, nothing asked of GitHub.
  const env = { ...process.env, HEAT3D_EXTRACTORS_TEST_DATA: join(root, 'data'), HEAT3D_EXTRACTORS_TEST_GITHUB: 'http://127.0.0.1:9', HEAT3D_LEVELS: join(root, 'levels') };
  const p = spawn(exe, [dir, String(port)], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env });
  let log = '';
  p.stdout.on('data', (d) => (log += d));
  p.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/index.html`)).ok) return p;
    } catch {}
    if (p.exitCode !== null) break;
    await sleep(100);
  }
  p.kill();
  throw new Error(`the server did not start:\n${log}`);
}
async function stop(p) {
  p.kill();
  for (let i = 0; i < 50 && p.exitCode === null && p.signalCode === null; i++) await sleep(100);
}

const want = (name) => `${name} js-${name}`;
const results = [];
const ctx = await chromium.launchPersistentContext(join(root, 'profile'), { headless: true, args: ['--renderer-process-limit=2', '--num-raster-threads=2'] });
try {
  for (const [name, dir] of [['build-a', a], ['build-b', b], ['build-a', a]]) {
    const srv = await serve(dir);
    try {
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
      const title = await page.title();
      results.push({ served: name, shown: title, ok: title === want(name) });
    } finally {
      await stop(srv);
    }
  }
} finally {
  await ctx.close();
  rmSync(root, { recursive: true, force: true });
}
const pass = results.every((r) => r.ok);
console.log(JSON.stringify({ pass, results }, null, 1));
process.exit(pass ? 0 : 1);
