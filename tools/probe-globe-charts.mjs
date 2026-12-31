/**
 * Charts beside the World map, linked with it both ways:
 *
 *   node tools/probe-globe-charts.mjs [dist] [outDir]
 *
 * Serves the built viewer by itself, makes up a table of ships (30,000 rows:
 * kind, speed, ship, time) in the seas round Europe, drops it on the World
 * map, opens Charts, and checks (exit 1 on a failure):
 *   - the charts come by themselves and say the same totals as the map;
 *   - pointing at a bar shows only its rows on the map, and going away all;
 *   - a click keeps it and the other charts follow; a second one lets go;
 *   - dragging across a chart keeps a range;
 *   - a country or a column clicked on the map changes the charts;
 *   - spots and paths follow a pick (pixels go and come back);
 *   - the frames stay smooth while the pointer runs over the charts.
 * Needs the graphics card, with nothing else on it.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pct, probe } from './globe-probe-lib.mjs';

const dist = process.argv[2] ?? 'H:/temp/globe-next/dist';
const out = process.argv[3] ?? 'H:/temp/globe-next/shots-charts';
mkdirSync(out, { recursive: true });

const KINDS = ['Cargo', 'Fishing', 'Tanker', 'Ferry'];
const SHIPS = 100;
const EACH = 300;
const lines = ['lat,lon,ship_name,kind,knots,time'];
const kindOf = (i) => (i % 10 < 5 ? 0 : i % 10 < 8 ? 1 : i % 10 < 9 ? 2 : 3);
const want = [0, 0, 0, 0];
for (let i = 0; i < SHIPS; i++) {
  const k = kindOf(i);
  for (let j = 0; j < EACH; j++) {
    const a = i * 2.4 + j * 0.004;
    // Rows over land too, so that countries have some.
    const lat = 48 + Math.sin(a) * (3 + (i % 9));
    const lon = 5 + Math.cos(a * 1.3) * (4 + (i % 13));
    lines.push(`${lat.toFixed(5)},${lon.toFixed(5)},Ship ${i},${KINDS[k]},${(6 + k * 5 + Math.sin(j / 9) * 2).toFixed(1)},${new Date(Date.UTC(2027, 0, 1, 0, 0, j * 60)).toISOString()}`);
    want[k]++;
  }
}
const file = join(out, 'made-up-ships.csv');
writeFileSync(file, lines.join('\n'));
const ALL = SHIPS * EACH;

await probe('globe-charts', { dist, out }, async ({ page, check, shot, settle, drop, reach }) => {
  const rows = () => page.evaluate(() => Number((document.querySelector('.globe-total-value')?.textContent ?? '').replace(/\D/g, '')));
  const isRows = (n) => page.waitForFunction((x) => Number((document.querySelector('.globe-total-value')?.textContent ?? '').replace(/\D/g, '')) === x, n, { timeout: 8000 }).then(() => true, () => false);
  await drop(file);
  await page.waitForSelector('[data-testid="globe-charts-button"]', { timeout: 60_000 });
  check(await isRows(ALL), `all ${ALL} rows are on the map (${await rows()})`);
  await page.click('[data-testid="globe-charts-button"]');
  const card = (id) => page.locator(`[data-testid="charts-card"][data-chart="${id}"]`);
  await card('c1').locator('canvas').waitFor({ timeout: 20_000 });
  const cards = await page.locator('[data-testid="charts-card"]').evaluateAll((l) => l.map((x) => x.getAttribute('data-chart')));
  check(['region', 'time', 'c0', 'c1', 'n0'].every((x) => cards.includes(x)), `the charts that suit the data are there (${cards.join(', ')})`);
  await settle(40_000);
  await shot('1-charts');
  await reach({ 'the charts switch': '[data-testid="globe-charts-button"]', 'a chart': '[data-chart="c1"] canvas' });
  if (process.env.PROBE_ONLY === 'reach') return;

  /** The middle of bar `g` of `n` in a chart of bars, on the page. */
  const bar = async (id, g, n) => {
    await card(id).scrollIntoViewIfNeeded();
    const b = await card(id).locator('canvas').boundingBox();
    return { x: b.x + b.width * 0.5, y: b.y + 2 + ((b.height - 16) * (g + 0.5)) / n };
  };
  const away = () => page.mouse.move(800, 300);

  // Pointing: only for as long as it lasts. The kinds in order of their rows.
  let p = await bar('c1', 1, 4);
  await page.mouse.move(p.x, p.y);
  check(await isRows(want[1]), `pointing at a bar shows only its rows (${await rows()} of ${want[1]})`);
  await away();
  check(await isRows(ALL), 'going away shows all again');

  // A click keeps it, another one lets go.
  await page.mouse.click(p.x, p.y);
  await away();
  check(await isRows(want[1]), `a click keeps it (${await rows()})`);
  await page.waitForTimeout(700);
  await shot('2-kept');
  check((await page.locator('[data-testid="globe-chip"]').count()) === 1, 'the bar says what is picked');
  p = await bar('c1', 0, 4);
  await page.mouse.click(p.x, p.y);
  await away();
  check(await isRows(want[1] + want[0]), `a second one is added (${await rows()})`);
  for (const chip of await page.locator('[data-testid="globe-chip"]').all()) await chip.click();
  check(await isRows(ALL), 'and all come back');

  // A range dragged over the time.
  await card('time').scrollIntoViewIfNeeded();
  const b = await card('time').locator('canvas').boundingBox();
  await page.mouse.move(b.x + b.width * 0.5, b.y + 60);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.7, b.y + 70, { steps: 5 });
  await shot('3-dragging');
  await page.mouse.move(b.x + b.width - 2, b.y + 70, { steps: 5 });
  await page.mouse.up();
  await away();
  await page.waitForTimeout(900);
  const half = await rows();
  check(half > ALL * 0.4 && half < ALL * 0.62, `a dragged range keeps that stretch (${half} rows)`);
  await shot('4-range');

  // Spots follow: fewer of them are seen.
  const lit = async () => {
    const png = (await page.screenshot({ clip: { x: 300, y: 120, width: 900, height: 480 } })).toString('base64');
    return page.evaluate(async (s) => {
      const i = await createImageBitmap(await (await fetch(`data:image/png;base64,${s}`)).blob());
      const c = new OffscreenCanvas(i.width, i.height).getContext('2d');
      c.drawImage(i, 0, 0);
      return Array.from(c.getImageData(0, 0, i.width, i.height).data);
    }, png);
  };
  const differ = (x, y) => {
    let n = 0;
    for (let i = 0; i < x.length; i += 4) if (Math.abs(x[i] - y[i]) + Math.abs(x[i + 1] - y[i + 1]) + Math.abs(x[i + 2] - y[i + 2]) > 30) n++;
    return n;
  };
  for (const mode of ['Spots', 'Paths', 'Columns']) {
    await page.locator('.globe-bar button', { hasText: mode }).first().click();
    await settle(20_000);
    const some = await lit();
    await shot(`5-${mode.toLowerCase()}-kept`);
    const keep = page.locator('[data-testid="globe-chip"]').first();
    await keep.click();
    await isRows(ALL);
    await away();
    await settle(20_000);
    const all = await lit();
    check(differ(some, all) > 1500, `${mode.toLowerCase()} follow the pick (${differ(some, all)} pixels)`);
    // Again for the next one.
    await page.mouse.move(b.x + b.width * 0.5, b.y + 60);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width - 2, b.y + 70, { steps: 8 });
    await page.mouse.up();
    await away();
    await page.waitForTimeout(600);
  }
  await page.locator('[data-testid="globe-chip"]').first().click();
  await isRows(ALL);

  // A column on the map: the charts are of it alone.
  await page.evaluate(() => globalThis.__globeCamera.set({ lat: 48, lon: 5, range: 3_000_000, tilt: 0, heading: 0 }));
  await settle(20_000);
  const table = async (id) => {
    await card(id).scrollIntoViewIfNeeded();
    await card(id).locator('.cb-tools button').first().click();
    await card(id).locator('[role="menuitem"]').first().click();
  };
  await table('c1');
  const said = () => card('c1').locator('td').allTextContents();
  const before = (await said()).join('|');
  let hit = false;
  for (let k = 0; k < 24 && !hit; k++) {
    await page.mouse.move(560 + (k % 6) * 90, 200 + Math.floor(k / 6) * 90);
    await page.waitForTimeout(150);
    if (!(await page.locator('.globe-hover').count())) continue;
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(700);
    hit = (await page.locator('[data-testid="globe-chip"]').count()) > 0;
  }
  const after = (await said()).join('|');
  check(hit && after !== before, `a column clicked on the map is what the charts show (${after.slice(0, 80)})`);
  await shot('6-column');
  if (hit) await page.locator('[data-testid="globe-chip"]').first().click();
  await page.waitForTimeout(600);
  check((await said()).join('|') === before, 'and let go, they show everything');
  await table('c1');

  // A country picked on the map.
  await page.click('[data-usage="globe:countries"]');
  await page.locator('.globe-bar button', { hasText: 'Hidden' }).first().click();
  await settle(20_000);
  await page.mouse.click(900, 385);
  await page.waitForTimeout(1200);
  const france = await rows();
  check(france > 0 && france < ALL, `a country clicked on the map is counted alone (${france} rows)`);
  await shot('7-country');
  await page.locator('[data-testid="globe-chip"]').first().click();
  await page.locator('.globe-bar button', { hasText: 'Columns' }).first().click();
  await settle(20_000);

  // Smooth while the pointer runs over the charts and the view turns.
  await page.evaluate(() => {
    // What a long frame was made of, by the browser's own account.
    const long = (globalThis.__long = []);
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) {
        const end = e.startTime + e.duration;
        long.push({
          ms: Math.round(e.duration),
          layout: e.styleAndLayoutStart ? Math.round(end - e.styleAndLayoutStart) : 0,
          scripts: e.scripts.map((s) => `${s.invoker} ${s.sourceFunctionName} ${Math.round(s.duration)} ms (layout ${Math.round(s.forcedStyleAndLayoutDuration)})`),
        });
      }
    }).observe({ type: 'long-animation-frame' });
    globalThis.__globeFrames.work.length = globalThis.__globeFrames.gap.length = 0;
    let i = 0;
    const step = () => {
      globalThis.__globeCamera.set({ heading: (i / 400) * Math.PI });
      if (++i < 400) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  for (let k = 0; k < 24; k++) {
    p = await bar(k % 8 < 4 ? 'c1' : 'region', k % 4, k % 8 < 4 ? 4 : 8);
    await page.mouse.move(p.x, p.y);
    await page.waitForTimeout(260);
  }
  const log = await page.evaluate(() => ({ work: [...globalThis.__globeFrames.work], gap: globalThis.__globeFrames.gap.slice(1), long: globalThis.__long }));
  const r = { frames: log.work.length, workP50: pct(log.work, 50), workP99: pct(log.work, 99), workMax: Math.max(...log.work), gapP99: pct(log.gap, 99), gapMax: Math.max(...log.gap) };
  console.log('turning while pointing along the charts', JSON.stringify(r));
  for (const e of log.long) console.log(`     long frame ${e.ms} ms, layout and paint ${e.layout} ms: ${e.scripts.join('; ') || 'no script'}`);
  writeFileSync(join(out, 'frames.json'), JSON.stringify(r, null, 2));
  check(r.workP99 < 14 && r.workMax < 45, `the work of a frame: p99 ${r.workP99.toFixed(1)} ms, most ${r.workMax.toFixed(1)} ms`);
  check(r.gapP99 < 40, `time between frames: p99 ${r.gapP99.toFixed(1)} ms`);
});
