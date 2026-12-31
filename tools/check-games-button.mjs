#!/usr/bin/env node
/**
 * "Your games" in the top bar (src/plugins/GamesButton.tsx) on a real page, by real clicks: in both layouts and in
 * every workspace the button is shown with its word, lies inside its bar without covering a neighbour, opens the
 * page, is lit while it is open, and leads back (second click in the new layout, Esc in the classic one).
 *
 *   npx vite --port 5273 --strictPort --host 127.0.0.1
 *   node tools/check-games-button.mjs http://127.0.0.1:5273/ [--gpu] [--sizes 1100,1366,1600,2560] [--lang de]
 *
 * Pictures go to the folder in HEAT3D_SHOTS. Exit code 1 when a check fails.
 */
import { mkdirSync } from 'node:fs';
import { chromium } from './browser-guard.mjs';

const url = process.argv[2];
if (!url || url.startsWith('--')) {
  console.log('usage: node tools/check-games-button.mjs <dev server address> [--gpu] [--sizes 1366,1600] [--lang de]');
  process.exit(2);
}
const arg = (f, or) => (process.argv.includes(f) ? process.argv[process.argv.indexOf(f) + 1] : or);
const sizes = arg('--sizes', '1100,1366,1600,2560').split(',').map(Number);
const lang = arg('--lang', 'en');
const dir = process.env.HEAT3D_SHOTS;
if (dir) mkdirSync(dir, { recursive: true });
let failed = 0;
let at = '';
const check = (name, good, detail = '') => {
  if (!good) failed++;
  console.log(`${good ? 'ok  ' : 'FAIL'} ${at}: ${name}${detail !== '' ? ` - ${detail}` : ''}`);
};

const b = await chromium.launch({
  headless: true,
  args: ['--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', ...(process.argv.includes('--gpu') ? ['--use-angle=d3d11', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])],
});

try {
  for (const layout of ['docks', 'classic']) {
    for (const width of sizes) {
      at = `${layout} ${width}`;
      const height = { 1100: 700, 1366: 768, 2560: 1440 }[width] ?? 900;
      const ctx = await b.newContext({ viewport: { width, height } });
      await ctx.addInitScript((l) => localStorage.setItem('heat3d.language', l), lang);
      const p = await ctx.newPage();
      const errors = [];
      p.on('pageerror', (e) => errors.push(e.message));
      await p.goto(`${url}?layout=${layout}`, { waitUntil: 'load' });
      await p.waitForFunction(() => !!window.__3dheat_engine && !!window.__3dheat, null, { timeout: 120_000 });
      await p.waitForTimeout(800);
      const btn = p.locator('[data-testid="games-button"]:visible');
      const bar = layout === 'docks' ? '.dock-top' : '.sidebar > .brand';
      const tabs = await p.locator(`${layout === 'docks' ? '.dock-top' : '.sidebar'} > .tabs [role="tab"]`).count();
      check('the workspaces are there', tabs >= 5, `${tabs}`);
      for (let i = 0; i < tabs; i++) {
        await p.locator(`${layout === 'docks' ? '.dock-top' : '.sidebar'} > .tabs [role="tab"]`).nth(i).click();
        await p.waitForTimeout(300);
        const shown = await btn.count();
        const fit = await p.evaluate((sel) => {
          const el = document.querySelector('[data-testid="games-button"]');
          const box = document.querySelector(sel);
          if (!el || !box) return 'missing';
          const r = el.getBoundingClientRect();
          const q = box.getBoundingClientRect();
          if (r.width < 20 || r.height < 20) return `too small ${Math.round(r.width)}x${Math.round(r.height)}`;
          if (r.right > q.right + 1 || r.left < q.left - 1 || r.bottom > q.bottom + 1) return `outside its bar (${Math.round(r.left)}-${Math.round(r.right)} in ${Math.round(q.left)}-${Math.round(q.right)})`;
          for (const k of el.parentElement.children) {
            if (k === el || !k.getBoundingClientRect().width) continue;
            const o = k.getBoundingClientRect();
            if (o.left < r.right - 1 && o.right > r.left + 1 && o.top < r.bottom - 1 && o.bottom > r.top + 1) return `covers ${k.className}`;
          }
          return '';
        }, bar);
        check(`shown in workspace ${i + 1}`, shown === 1 && fit === '', fit);
      }
      // The word is shown wherever there is room for it; a small new-layout window keeps the picture and the tip.
      const word = await p.locator('[data-testid="games-button"] .games-btn-word:visible').count();
      check('says its name', word === 1 || (layout === 'docks' && width < 1101), `${word}`);
      if (dir) await p.screenshot({ path: `${dir}/games-button-${layout}-${width}-${lang}.png` });

      await btn.click();
      await p.waitForTimeout(600);
      const page = await p.locator(layout === 'docks' ? '[data-testid="full-games"]:visible' : '.games-page:visible').count();
      check('a click opens Your games', page === 1);
      if (dir) await p.screenshot({ path: `${dir}/games-open-${layout}-${width}-${lang}.png` });
      if (layout === 'docks') {
        const lit = await p.locator('[data-testid="games-button"].on[aria-pressed="true"]:visible').count();
        check('lit while open', lit === 1);
        await btn.click();
      } else await p.keyboard.press('Escape');
      await p.waitForTimeout(500);
      const gone = await p.locator('[data-testid="full-games"]:visible, .games-page:visible').count();
      const dark = await p.locator('[data-testid="games-button"].on').count();
      check('and leads back', gone === 0 && dark === 0);
      check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
      await ctx.close();
    }
  }
} finally {
  await b.close();
}
console.log(failed ? `${failed} failed` : 'all ok');
process.exit(failed ? 1 : 0);
