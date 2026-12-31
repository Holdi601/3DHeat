/**
 * What a level's arrival costs the 3DHeat app: every level of a levels folder loaded as the Maps list does, the page's
 * frames counted from the click until three seconds after its last upload. One line a level: the longest frame, those
 * past 33 ms with their time after the click.
 *
 *   node tools/probe-app-levels.mjs --levels=DIR [--exe=<target>/release/3dheat-app.exe] [--out=DIR] [--only=NAME,...]
 *
 * The app runs with its window hidden and its own data folder (app-page.mjs; a build of the page in `web/` beside the
 * exe is used instead of the one inside). Hold the GPU lock and check that no game runs first (agent rules).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startApp } from './app-page.mjs';

const opt = (name, d) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d;
const EXE = resolve(opt('exe', join(process.env.CARGO_TARGET_DIR ?? 'native/target', 'release', '3dheat-app.exe')));
const OUT = resolve(opt('out', 'tools/.shots/app-levels'));
const ONLY = opt('only', '').split(',').filter(Boolean);
if (!opt('levels')) throw new Error('--levels=DIR is needed');
mkdirSync(OUT, { recursive: true });

const errors = [];
const app = await startApp({
  exe: EXE,
  out: OUT,
  port: 5391 + Math.floor(Math.random() * 40),
  cdpPort: 9520 + Math.floor(Math.random() * 40),
  args: '--disable-features=CalculateNativeWinOcclusion --disable-renderer-backgrounding --disable-background-timer-throttling',
  env: { HEAT3D_LEVELS: resolve(opt('levels')) },
  onError: (e) => errors.push(e),
});
const results = [];
try {
  const { page } = app;
  console.log(`app backend: ${await page.evaluate(() => globalThis.__3dheat_engine.live.backend)}`);
  const names = await page.evaluate(async () => (await (await globalThis.__heat3dNative.levels()).catalogItems()).map((i) => i.name));
  for (const name of names.filter((n) => !ONLY.length || ONLY.includes(n))) {
    const r = await page.evaluate(async (n) => {
      const L = await globalThis.__heat3dNative.levels();
      const item = (await L.catalogItems()).find((i) => i.name === n);
      const e = globalThis.__3dheat_engine;
      const frames = [];
      const t0 = performance.now();
      let last = t0;
      let on = true;
      let quiet = t0;
      const tick = (now) => {
        frames.push([Math.round(last - t0), Math.round(now - last)]);
        last = now;
        if (e.renderer?.uploadsPending) quiet = now;
        // The view kept drawing, as it does for a person who moves it.
        e.invalidate(1);
        if (on) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      await L.loadCatalogLevel(item, true);
      const loadedMs = Math.round(performance.now() - t0);
      quiet = performance.now();
      while (performance.now() - quiet < 3000 && performance.now() - t0 < 180_000) await new Promise((res) => setTimeout(res, 200));
      on = false;
      const long = frames.filter((f) => f[1] > 33);
      return { name: n, loadedMs, frames: frames.length, longest: Math.max(...frames.map((f) => f[1])), over33: long.length, long: long.slice(0, 40), placed: globalThis.__3dheat.useStore.getState().level?.plants?.count ?? 0 };
    }, name);
    results.push(r);
    console.log(JSON.stringify(r));
    await page.screenshot({ path: join(OUT, `${name}.png`) }).catch(() => {});
  }
} finally {
  if (errors.length) console.log(`page errors: ${errors.slice(-5).join(' | ')}`);
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 1));
  await app.close();
}
