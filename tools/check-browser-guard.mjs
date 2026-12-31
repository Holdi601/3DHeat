/**
 * The memory guard (browser-guard.mjs) on real browsers: a page that grows, then a graphics process that grows, each
 * ended at a small limit by what the whole browser holds; a second browser beside them stays, and so does one that
 * holds little. Before them: blurred panels over a moving picture, whose memory must hold still. Passes or fails by itself; nothing of 3DHeat is loaded.
 *
 *   node tools/check-browser-guard.mjs [--gpu]   (--gpu: on the graphics card, else in software)
 */
import { browserHeld, browserPeakGb, chromium, GUARD_ARGS } from './browser-guard.mjs';

const args = [...GUARD_ARGS, ...(process.argv.includes('--gpu') ? ['--enable-gpu', '--ignore-gpu-blocklist'] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const say = (ok, what) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
};
const LIMIT = 1.5;

/** A browser whose page runs `grow` 40 times a second; what the guard said, or null after two minutes. */
async function grown(what, grow) {
  let why = null;
  const browser = await chromium.launch({ args, guardGb: LIMIT, onTooBig: (w) => (why = w) });
  const page = await browser.newPage();
  await page.goto('about:blank');
  await page.evaluate(grow).catch(() => {});
  for (const end = Date.now() + 120_000; !why && Date.now() < end; ) await sleep(100);
  await sleep(1500);
  say(!!why && !browser.isConnected(), `${what}: ${why ?? 'not ended'}`);
  // Seen soon enough: a look every 2 s, not only once the memory is full.
  say(browserPeakGb(browser) < LIMIT * 3, `  at most ${browserPeakGb(browser).toFixed(1)} GB held when it was ended`);
  await browser.close().catch(() => {});
}

const beside = await chromium.launch({ args });
const quiet = await beside.newPage();
await quiet.setContent('<p>small</p>');
for (let i = 0; i < 300 && !browserHeld(beside).processes; i++) await sleep(200);
const held = browserHeld(beside);
say(held.processes >= 3 && held.gb > 0.05, `a small browser is seen whole: ${held.processes} processes, ${(held.gb * 1024).toFixed(0)} MB`);

// Blurred panels over a picture that changes: what the panels of 3DHeat are to the browser (`steadyArgs`).
{
  const browser = await chromium.launch({ args, guardGb: 4 });
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  await page.setContent(`<body style="margin:0"><canvas id="c" width="1100" height="700"></canvas>${Array.from({ length: 6 }, (_, i) => `<div style="position:absolute;left:${20 + i * 30}px;top:${20 + i * 20}px;width:400px;height:500px;background:#0008;backdrop-filter:blur(12px)"></div>`).join('')}`);
  await page.evaluate(() => {
    const gl = document.getElementById('c').getContext('webgl2');
    globalThis.frames = 0;
    (function draw() {
      gl.clearColor((++frames % 60) / 60, 0.2, 0.3, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      requestAnimationFrame(draw);
    })();
  });
  await sleep(8000);
  const [before, drawn] = [browserHeld(browser).gb, await page.evaluate(() => frames)];
  await sleep(15_000);
  const [more, fps] = [(browserHeld(browser).gb - before) * 1024, ((await page.evaluate(() => frames)) - drawn) / 15];
  say(before > 0 && fps > 5 && more < 300, `blurred panels over a moving picture: ${more.toFixed(0)} MB more after 15 s at ${fps.toFixed(0)} pictures a second`);
  await browser.close();
}

await grown('a page that grows', () => {
  globalThis.all = [];
  setInterval(() => all.length < 400 && all.push(new Uint8Array(16 * 2 ** 20).fill(1)), 25);
});
await grown('a graphics process that grows', () => {
  const gl = document.createElement('canvas').getContext('webgl2');
  const px = new Uint8Array(2048 * 2048 * 4).fill(7);
  globalThis.all = [gl];
  setInterval(() => {
    if (all.length > 400) return;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 2048, 2048, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
    all.push(t);
  }, 50);
});
say(beside.isConnected() && (await quiet.textContent('p')) === 'small', 'the browser beside them was left alone');
await beside.close();
// The guard marks a script whose browser it ended as failed; here that was the point.
say(process.exitCode === 1, 'a script whose browser was ended counts as failed');
console.log(failed ? `${failed} failed` : 'all passed');
process.removeAllListeners('exit');
process.exit(failed ? 1 : 0);
