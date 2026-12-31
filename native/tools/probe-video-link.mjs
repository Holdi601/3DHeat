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
 * A run is codec:transport:one-way delay ms:loss (0-1)[:rtx 0|1[:fec off|auto|rate[xcopies][:jitter ms[:block]]]]:
 * the delay holds each packet that long in both directions (round trip twice it), jitter adds 0
 * to that much more; loss drops UDP packets at that rate each way, and on TCP holds a chunk a
 * retransmission longer (see `video_bench.rs`). fec: off (not offered), auto (by the link), or a
 * fixed rate (0-1, FEC packets per media packet), `x2` sending each FEC packet twice. transport: udp, tcp, pubudp (public UDP + TCP), both (LAN UDP + TCP); block drops
 * all UDP (a firewall), so `both` must fall back to TCP; dropfirst (in block's place) drops each
 * frame's second packet to the browser, a loss FEC always repairs; dropfec drops the first packet
 * after each frame's last (an FEC packet when FEC is on), which only RTX or a second copy repairs;
 * reorder lets the jitter pass packets past each other (several paths); fecgone3000 drops an FEC packet
 * with all its copies every 3 s (only its resend repairs it).
 * --timeline 1 adds the receiver's counters every 250 ms; --watch 0 turns the page's key frame ask
 * off (a picture standing still is then left to the browser's own PLI, after 3 s).
 * `HEAT3D_VIDEO_OFF=keyfec,keyhold,twcc,fecresend,rtxcap` turns the host's newer repairs off to compare.
 * Needs the real GPU's encoder; check that no game runs first (numbers taken during one are a
 * smoke check only). Results: JSON on stdout.
 */

import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { chromium } from '../../tools/browser-guard.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const target = process.env.CARGO_TARGET_DIR ?? resolve(import.meta.dirname, '..', 'target');
const exe = arg('exe', join(target, 'release', 'examples', process.platform === 'win32' ? 'video_bench.exe' : 'video_bench'));
const secs = Number(arg('seconds', 20));
const runs = String(arg('runs', 'h264:udp:0:0,av1:udp:0:0')).split(',').map((r) => {
  const [codec, transport, delay, loss, rtx, fec, jitter, block] = r.split(':');
  return { codec, transport, delay: Number(delay || 0), loss: Number(loss || 0), rtx: rtx === undefined || rtx === '' ? arg('rtx', '1') : rtx, fec: fec || arg('fec', 'auto'), jitter: Number(jitter || 0), block: block === 'block', dropFirst: block === 'dropfirst', dropFec: block === 'dropfec', reorder: block === 'reorder', fecGone: /^fecgone(\d+)$/.exec(block ?? '')?.[1] };
});
// Split at the commas before a flag (a flag's own value may hold commas: --vmodule=a=1,b=2).
const extraArgs = String(arg('browser-args', '')).split(/,(?=--)/).filter(Boolean);
const channel = arg('channel', undefined);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let port = Number(arg('port', 7990));

const out = [];
const browser = await chromium.launch({ headless: true, channel, args: ['--autoplay-policy=no-user-gesture-required', '--renderer-process-limit=2', '--num-raster-threads=2', ...extraArgs] });
try {
  for (const run of runs) {
    port++;
    const benchArgs = ['--port', String(port), '--delay-ms', String(run.delay), '--jitter-ms', String(run.jitter), '--loss', String(run.loss), ...(run.block ? ['--block-udp'] : []), ...(run.dropFirst ? ['--drop-first'] : []), ...(run.dropFec ? ['--drop-fec'] : []), ...(run.reorder ? ['--reorder'] : []), ...(run.fecGone ? ['--fec-gone-ms', run.fecGone] : [])];
    const bench = spawn(exe, benchArgs, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HEAT3D_VIDEO_FEC: run.fec } });
    let log = '';
    bench.stdout.on('data', (d) => (log += d));
    bench.stderr.on('data', (d) => (log += d));
    try {
      for (let i = 0; i < 100 && !log.includes('listening'); i++) await sleep(100);
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      const page = await ctx.newPage();
      await page.goto(`http://127.0.0.1:${port}/?codec=${run.codec}&transport=${run.transport}&seconds=${secs}&rtx=${run.rtx}&fec=${run.fec === 'off' ? 0 : 1}&timeline=${arg('timeline', '0')}&watch=${arg('watch', '1')}`);
      await page.waitForFunction(() => window.result, null, { timeout: (secs + 30) * 1000 });
      const r = await page.evaluate(() => window.result);
      out.push({ run, ...r, ...(arg('log', '0') === '1' ? { log: log.slice(-1500) } : {}) });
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
