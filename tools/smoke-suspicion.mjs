/**
 * Smoke test of the "Suspicious play" panel as a first-time user would use it:
 * open a few CS2 matches (table + view sidecar + match document) with the
 * start screen's file picker, go to the Match tab, check them, open the top
 * player, open their top moment (what they could know), watch it through
 * their eyes, and time the frames while the moment is drawn.
 *
 *   SUS_FILES=<text file, one path per line> node tools/smoke-suspicion.mjs
 *
 * Starts its own dev server (SUS_PORT, default 5291) and stops it at the end. Screenshots go to tools/.smoke/.
 */

import { chromium } from './browser-guard.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.SUS_PORT ?? 5291);
const URL = `http://127.0.0.1:${PORT}/`;
const OUT = join(ROOT, 'tools', '.smoke');
mkdirSync(OUT, { recursive: true });
const files = readFileSync(process.env.SUS_FILES, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

const server = spawn(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT, stdio: 'pipe' });
server.stderr.on('data', (d) => process.stderr.write(`[vite] ${d}`));
const ready = (async () => {
  for (let i = 0; i < 600; i++) {
    try {
      if ((await fetch(URL)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('dev server did not start');
})();

const log = (...a) => console.log('[smoke-suspicion]', ...a);
let browser;
let page;
const errors = [];
try {
  await ready;
  browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--use-angle=d3d11', '--renderer-process-limit=2', '--num-raster-threads=2'] });
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(URL, { timeout: 240_000 });
  await page.waitForFunction(() => globalThis.__3dheat && globalThis.__3dheat_engine, null, { timeout: 120_000 });

  // 1. Open the matches with the start screen's picker, as a user would.
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('start-open-files').click();
  await (await chooser).setFiles(files);
  log('picked', files.length, 'files');
  // The Source panel loads a converter's table on its own; press Load where it asks.
  const t0 = Date.now();
  for (;;) {
    const n = await page.evaluate(() => globalThis.__3dheat.useStore.getState().dataset?.count ?? 0);
    if (n > 0) break;
    const load = page.getByRole('button', { name: /^Load (file|\d+ files)/ });
    if (await load.count()) await load.first().click().catch(() => {});
    if (Date.now() - t0 > 300_000) {
      await page.screenshot({ path: join(OUT, 'sus-0-noload.png') });
      throw new Error('data did not load');
    }
    await page.waitForTimeout(1000);
  }
  log('loaded rows', await page.evaluate(() => globalThis.__3dheat.useStore.getState().dataset.count), 'in', Date.now() - t0, 'ms');

  // 2. The Match tab, the panel in sight.
  await page.evaluate(async () => {
    const race = await globalThis.__3dheat.modules['state/raceStore']();
    race.useRaceStore.getState().setTab('match');
    const shell = await globalThis.__3dheat.modules['ui/shell/shellStore']();
    shell.useShell.getState().setTask('match', 'compare');
  });
  const header = page.locator('text=Suspicious play').locator('visible=true').first();
  await header.waitFor({ timeout: 60_000 });
  await header.scrollIntoViewIfNeeded();
  if (!(await page.locator('[data-sus=panel]').count())) await header.click();
  await page.locator('[data-sus=run]').waitFor();
  await page.waitForFunction(() => !document.querySelector('[data-sus=run]')?.hasAttribute('disabled'), null, { timeout: 60_000 });
  log('run button:', await page.locator('[data-sus=run]').innerText());
  await page.screenshot({ path: join(OUT, 'sus-1-panel.png') });

  // 3. Check.
  const t1 = Date.now();
  await page.locator('[data-sus=run]').click();
  await page.locator('[data-sus=ranking], .sus-hint').first().waitFor({ timeout: 900_000 });
  await page.waitForFunction(() => document.querySelector('[data-sus=ranking]') || !document.querySelector('[data-sus=progress]'), null, { timeout: 900_000 });
  log('checked in', Date.now() - t1, 'ms');
  await page.locator('[data-sus=panel]').screenshot({ path: join(OUT, 'sus-2-ranking.png') });
  const rows = await page.locator('[data-sus=player]').allInnerTexts();
  log('ranking top 5:', rows.slice(0, 5).map((r) => r.replace(/\s+/g, ' ')));

  // 4. The top player's page and their top moment.
  // The first player (from the top) with moments to look at.
  const sits = page.locator('[data-sus=situation]');
  const players = await page.locator('[data-sus=player]').count();
  for (let k = 0; k < Math.min(players, 15); k++) {
    await page.locator('[data-sus=player]').nth(k).click();
    await page.locator('[data-sus=page]').waitFor();
    if (await sits.count()) break;
    await page.getByText('← All players').click();
    await page.locator('[data-sus=ranking]').waitFor();
  }
  log('moments listed:', await sits.count());
  if (await sits.count()) {
    await sits.first().click();
    await page.locator('[data-sus=know], .sus-sit-body').first().waitFor({ timeout: 120_000 });
    await page.waitForTimeout(1500);
    log('moment:', (await sits.first().innerText()).replace(/\s+/g, ' ').slice(0, 600));
    await page.locator('[data-sus=page]').screenshot({ path: join(OUT, 'sus-3-moment.png') });
    // 5. Watch it.
    await page.locator('[data-sus=watch]').first().click();
    await page.waitForTimeout(2500);
    const state = await page.evaluate(async () => {
      const r = await globalThis.__3dheat.modules['state/replayStore']();
      const s = globalThis.__3dheat.useStore.getState();
      return { follow: r.useReplayStore.getState().follow, mode: r.useReplayStore.getState().followMode, time: s.time ?? s.timeline?.time, session: s.team?.session };
    });
    log('after watch:', JSON.stringify(state));
    await page.screenshot({ path: join(OUT, 'sus-4-watch.png') });
    // Frames while the moment is drawn and the camera turns.
    const f = await page.evaluate(async () => {
      const e = globalThis.__3dheat_engine;
      const t = [];
      let last = performance.now();
      const end = last + 4000;
      await new Promise((done) => {
        const tick = (now) => {
          t.push(now - last);
          last = now;
          e.invalidate?.(1);
          if (now < end) requestAnimationFrame(tick);
          else done();
        };
        requestAnimationFrame(tick);
      });
      t.splice(0, 3);
      t.sort((a, b) => a - b);
      return { p50: t[Math.floor(t.length / 2)], p99: t[Math.floor(t.length * 0.99)], max: t[t.length - 1] };
    });
    log('frames ms', JSON.stringify(f));
  }
  log('page errors:', errors.length ? errors.slice(0, 5) : 'none');
} catch (e) {
  log('FAILED', String(e.message).split(/\r?\n/)[0]);
  log('page errors:', errors.slice(0, 8));
  await page?.screenshot({ path: join(OUT, 'sus-fail.png') }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill();
}
