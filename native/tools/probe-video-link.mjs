/**
 * The video link in a real browser, without the app: `video_bench` (a stand-in host drawing a
 * busy picture the member's camera moves, encoding and sending it as the app does) and a headless
 * Chromium member that measures camera-to-picture, frame gaps and freezes, the bitrate and the
 * host's adaptation. Each run starts the bench with its own impairment.
 *
 *   node native/tools/probe-video-link.mjs [--exe <video_bench.exe>] [--seconds 20]
 *        [--runs h264:udp:0:0,av1:udp:0:0,h264:udp:100:0.02,h264:tcp:100:0.02]
 *        [--rtx 1] [--browser-args a,b] [--channel msedge]
 *
 * A run is codec:transport:one-way delay ms:loss (0-1)[:rtx 0|1]: the delay holds each packet
 * that long in both directions (round trip twice it); loss drops UDP packets at that rate each
 * way, and on TCP holds a chunk a retransmission longer (see `video_bench.rs`).
 * Needs the real GPU's encoder; check that no game runs first (numbers taken during one are a
 * smoke check only). Results: JSON on stdout.
 */

import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const target = process.env.CARGO_TARGET_DIR ?? resolve(import.meta.dirname, '..', 'target');
const exe = arg('exe', join(target, 'release', 'examples', process.platform === 'win32' ? 'video_bench.exe' : 'video_bench'));
const secs = Number(arg('seconds', 20));
const runs = String(arg('runs', 'h264:udp:0:0,av1:udp:0:0')).split(',').map((r) => {
  const [codec, transport, delay, loss, rtx] = r.split(':');
  return { codec, transport, delay: Number(delay || 0), loss: Number(loss || 0), rtx: rtx === undefined ? arg('rtx', '1') : rtx };
});
const extraArgs = String(arg('browser-args', '')).split(',').filter(Boolean);
const channel = arg('channel', undefined);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let port = Number(arg('port', 7990));

const out = [];
const browser = await chromium.launch({ headless: true, channel, args: ['--autoplay-policy=no-user-gesture-required', '--renderer-process-limit=2', '--num-raster-threads=2', ...extraArgs] });
try {
  for (const run of runs) {
    port++;
    const bench = spawn(exe, ['--port', String(port), '--delay-ms', String(run.delay), '--loss', String(run.loss)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    bench.stdout.on('data', (d) => (log += d));
    bench.stderr.on('data', (d) => (log += d));
    try {
      for (let i = 0; i < 100 && !log.includes('listening'); i++) await sleep(100);
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      const page = await ctx.newPage();
      await page.goto(`http://127.0.0.1:${port}/?codec=${run.codec}&transport=${run.transport}&seconds=${secs}&rtx=${run.rtx}`);
      await page.waitForFunction(() => window.result, null, { timeout: (secs + 30) * 1000 });
      const r = await page.evaluate(() => window.result);
      out.push({ run, ...r });
      await ctx.close();
    } catch (e) {
      out.push({ run, error: String(e).slice(0, 300), log: log.slice(-800) });
    } finally {
      bench.kill();
      await sleep(300);
    }
  }
} finally {
  await browser.close();
}
console.log(JSON.stringify(out, null, 1));
