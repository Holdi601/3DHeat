/**
 * "Find what stands out" in a built viewer on real files, as a user starts it: when the first findings are listed, how
 * long the page's own thread is held meanwhile, and how soon Cancel ends it. No graphics card is used; frames drawn in
 * software stop for reasons of their own, so what counts is `held` (milliseconds the page did not come back to a timer,
 * and when). Names in the files are printed on this computer only: never paste its output anywhere.
 *
 *   npx vite build --outDir DIR && npx vite preview --outDir DIR --port 5397
 *   node tools/probe-search-frames.mjs http://127.0.0.1:5397/ LIST.txt [SHOTS_DIR]
 *
 * LIST.txt: one file a line. LOAD_MS: how long the load is given after it began (8000). W, H: the window.
 */
import { chromium } from './browser-guard.mjs';
import { readFileSync } from 'node:fs';
const [url, list, shots] = process.argv.slice(2);
const files = readFileSync(list, 'utf8').split(/\r?\n/).filter(Boolean);
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND'] });
const page = await (await browser.newContext({ viewport: { width: Number(process.env.W ?? 1280), height: Number(process.env.H ?? 720) } })).newPage();
page.setDefaultTimeout(60000);
page.on('pageerror', (e) => console.log('pageerror', String(e).slice(0, 300)));
page.on('console', (m) => (m.type() === 'error' || /insight|search/i.test(m.text())) && console.log('console', m.text().slice(0, 300)));
try {
  await page.goto(`${url}?layout=docks`, { waitUntil: 'load' });
  await page.locator('[data-testid=crash-first] button').first().click({ timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(2000);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: /^Open files/ }).first().click()]);
  await chooser.setFiles(files);
  await page.waitForTimeout(3000);
  await page.getByRole('button', { name: 'Load', exact: true }).first().click({ timeout: 4000 }).catch(() => console.log('no question'));
  await page.locator('[data-usage="page:analyse"]').waitFor({ timeout: 120000 });
  await page.waitForTimeout(Number(process.env.LOAD_MS ?? 8000));
  if (shots) await page.screenshot({ path: `${shots}/search-1.png` });
  await page.locator('[data-usage="page:analyse"]').click();
  const find = page.locator('.ins').getByTestId('ins-run').first();
  if (!(await find.isVisible().catch(() => false))) await page.locator('[data-usage="analyse:standsOut"]').click();
  await find.waitFor();
  const watch = () => page.evaluate(() => {
    const w = (globalThis.__w = { t0: performance.now(), last: performance.now(), gaps: [], tasks: [], first: 0, seen: [], order: [], on: true });
    // The page's own thread: how long it does not come back to a timer.
    let was = performance.now(); const ping = () => { const n = performance.now(); if (n - was > 25) w.tasks.push([Math.round(n - was), Math.round(was - w.t0)]); was = n; if (w.on) setTimeout(ping, 4); }; ping();
    const tick = () => { if (!w.on) return; const n = performance.now(); w.gaps.push(n - w.last); w.last = n;
      const items = [...document.querySelectorAll('.ins-item .ins-text')].map((x) => x.textContent);
      if (items.length !== (w.seen.at(-1)?.[1] ?? 0)) w.seen.push([Math.round(n - w.t0), items.length]);
      const top = items.slice(0, 6).join('|'); if (top !== w.order.at(-1)?.[1]) w.order.push([Math.round(n - w.t0), top]);
      requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  const told = () => page.evaluate(() => { const w = globalThis.__w; w.on = false; const g = w.gaps.slice().sort((a, b) => a - b); return { ms: Math.round(performance.now() - w.t0), frames: g.length, median: Math.round(g[g.length >> 1]), p99: Math.round(g[Math.floor(g.length * 0.99)]), longest: g.slice(-5).map(Math.round), held: w.tasks.sort((a, b) => b[0] - a[0]).slice(0, 12), seen: w.seen, orders: w.order.map((o) => [o[0], o[1].split('|').map((x) => x.slice(0, 60))]) }; });
  await watch(); await page.waitForTimeout(6000); await page.evaluate(() => { const e = performance.now() + 120; while (performance.now() < e); }); await page.waitForTimeout(200); console.log('still, 120 ms held on purpose', JSON.stringify(await told()));
  await watch(); await find.click();
  await page.locator('.ins-search').waitFor();
  await page.waitForTimeout(400);
  const c0 = Date.now(); await page.locator('.ins-search button').first().click(); await page.locator('.ins-search').waitFor({ state: 'detached' });
  console.log('cancelled in', Date.now() - c0, 'ms, workers left', page.workers().length, JSON.stringify(await told()));
  await page.waitForTimeout(1500);
  await watch(); await page.locator('.ins').getByTestId('ins-run').first().click();
  await page.locator('.ins-search').waitFor();
  let shot = false;
  for (const end = Date.now() + 300000; Date.now() < end; await page.waitForTimeout(60)) {
    const n = await page.locator('.ins-item').count();
    if (n && !shot && shots) { shot = true; await page.screenshot({ path: `${shots}/search-2.png` }); }
    if (!(await page.locator('.ins-search').count())) break;
  }
  console.log('search', JSON.stringify(await told()), 'workers left', page.workers().length);
  if (shots) await page.screenshot({ path: `${shots}/search-3.png` });
  await page.evaluate(() => { navigator.clipboard.writeText = async (t) => { globalThis.__copy = t; }; });
  await page.locator('.ins-more > summary').click(); await page.locator('.ins-more button.link').last().click();
  const rep = JSON.parse(await page.evaluate(() => globalThis.__copy));
  console.log('report', JSON.stringify({ d: rep.dataset, n: rep.insights.map((i) => i.kind), det: rep.detectors, dropped: rep.dropped?.length, rejected: rep.rejected, filters: rep.scope }).slice(0, 3000));
  await page.waitForTimeout(2000); console.log('workers left later', page.workers().map((w) => w.url().split('/').pop()).join(' '));
} catch (e) { console.log('FAIL', e.message.slice(0, 500)); if (shots) await page.screenshot({ path: `${shots}/search-fail.png` }).catch(() => {}); }
await browser.close();
