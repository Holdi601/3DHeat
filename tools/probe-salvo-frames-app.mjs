/**
 * Frame times of the 3DHeat app with every ship's aim and shells drawn (render/salvoLines.ts), against none: a
 * converted World of Warships replay loaded as a user loads it (dropped on the view, the load card's Load), the
 * match replay, the whole match in view, the same stretch played with the aid off and with every ship's volleys.
 * Exit code 1 when the volleys cost more than a frame at the 99th percentile or two at the longest gap.
 *
 *   node tools/probe-salvo-frames-app.mjs <replay.parquet> [--exe <target>/release/3dheat-app.exe] [--out DIR]
 *
 * The app runs with its window hidden and its own data folder (tools/app-page.mjs). Hold the GPU lock and check
 * that no game runs first (agent rules).
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadFiles, sleep, startApp } from './app-page.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const FILE = resolve(process.argv[2] ?? '');
if (!process.argv[2]) throw new Error('a converted replay (.parquet) is needed');
const EXE = resolve(arg('exe', 'H:/cargo-targets/aim-shells/release/3dheat-app.exe'));
const OUT = resolve(arg('out', 'H:/temp/aim-shells/app'));
mkdirSync(OUT, { recursive: true });

let failed = false;
const errors = [];
const app = await startApp({
  exe: EXE,
  out: OUT,
  port: 5391 + Math.floor(Math.random() * 40),
  cdpPort: 9520 + Math.floor(Math.random() * 40),
  args: '--disable-features=CalculateNativeWinOcclusion --disable-renderer-backgrounding --disable-background-timer-throttling',
  onError: (e) => errors.push(e),
});
try {
  const { page } = app;
  page.on('close', () => console.log(`  (the page closed at ${new Date().toISOString().slice(11, 19)})`));
  await page.waitForFunction(() => !!globalThis.__heat3dSoak?.salvos, null, { timeout: 120_000 });
  console.log(`app backend: ${await page.evaluate(() => globalThis.__3dheat_engine.live.backend)}`);
  const { seconds } = await loadFiles(page, [FILE]);
  console.log(`  loaded in ${seconds.toFixed(1)} s`);
  await page.evaluate(() => globalThis.__heat3dSoak.setMode('team'));
  await sleep(4000);

  // The same stretch three times: a warm-up (the first play after a load takes half a second once), then without
  // the volleys and with every ship's.
  const play = async (scope) => {
    await page.evaluate(async (s) => {
      const h = globalThis.__heat3dSoak;
      await h.salvos(s);
      h.frameAll();
      h.play(false);
      h.seek(0.4);
    }, scope);
    await sleep(800);
    await page.evaluate(() => {
      globalThis.__heat3dSoak.health();
      globalThis.__heat3dSoak.play(true);
    });
    await sleep(8000);
    return page.evaluate(() => {
      const h = globalThis.__heat3dSoak;
      h.play(false);
      const x = h.health();
      return { frames: x.frames, p50: x.p50, p99: x.p99, max: x.maxGap, errors: x.errors };
    });
  };
  await play('off');
  // ROUNDS rounds of the two in turn: one 8 s run's p99 moves by a frame with a missed refresh or two on a busy PC;
  // judged on the median round.
  const ROUNDS = Math.max(1, Number(process.env.ROUNDS ?? 3));
  const offs = [];
  const alls = [];
  for (let i = 0; i < ROUNDS; i++) {
    offs.push(await play('off'));
    alls.push(await play('all'));
  }
  const mid = (xs) => [...xs].sort((a, b) => a.p99 - b.p99 || a.max - b.max)[xs.length >> 1];
  const off = mid(offs);
  const all = mid(alls);
  console.log(JSON.stringify({ off, all, rounds: offs.map((o, i) => [o.p99, alls[i].p99]) }));
  const say = (f) => `p50 ${f.p50.toFixed(1)} ms, p99 ${f.p99.toFixed(1)} ms, max ${f.max.toFixed(1)} ms, ${f.frames} frames`;
  const ok = all.p99 <= off.p99 + 17 && all.max <= off.max + 34 && !alls.some((a) => a.errors.length);
  console.log(`${ok ? 'ok  ' : 'FAIL'} app frames with every ship's volleys, median of ${ROUNDS} rounds (${say(all)}) against none (${say(off)})`);
  console.log(`  rounds' p99 (off / all): ${offs.map((o, i) => `${o.p99.toFixed(1)} / ${alls[i].p99.toFixed(1)}`).join(', ')}`);
  failed = !ok;
} catch (e) {
  console.log(`FAIL ${e.message}`);
  if (errors.length) console.log(`page errors: ${errors.slice(-5).join(' | ')}`);
  failed = true;
} finally {
  await app.close();
}
process.exit(failed ? 1 : 0);
