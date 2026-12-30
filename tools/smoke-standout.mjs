/**
 * "Find what stands out" (docs/insights.md) in a real browser against the dev
 * server, as a first-time user goes through it: made-up matches with effects
 * planted in them (src/insights/standout.synth.ts), the button, the progress,
 * Cancel, a filter changed while it looks, the findings, one shown on the map
 * with its filter and time, the bar over the view, Esc back to where the user
 * was - and matches made by chance alone, about which nothing is said. Frames
 * are timed at rest and while it looks. Screenshots go to tools/.smoke/.
 * Fails on a console error or a step that is not as it should be.
 *
 *   node tools/smoke-standout.mjs [url] [--gpu] [--matches 400]
 *
 * --gpu: the real graphics card, and frame times are judged (a held search
 * may not stall the view); without it they are only printed.
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = process.argv.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5273/';
const OUT = process.env.SMOKE_OUT ?? path.join(ROOT, 'tools/.smoke');
const GPU = process.argv.includes('--gpu');
const WIDTH = Number(process.env.SMOKE_WIDTH) || 1600;
const MANY = Number(process.argv[process.argv.indexOf('--matches') + 1]) || 400;
/** The longest single frame allowed while it looks, over the longest at rest (ms). */
const HITCH = 50;
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  args: [
    '--renderer-process-limit=2',
    '--num-raster-threads=2',
    '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND',
    ...(GPU ? ['--use-angle=d3d11', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']),
  ],
});
const page = await browser.newPage({ viewport: { width: WIDTH, height: WIDTH < 1500 ? 768 : 950 } });
page.setDefaultTimeout(30_000);
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
let failed = 0;
async function step(name, fn) {
  try {
    const r = await fn();
    console.log(`ok   ${name}${r ? `: ${typeof r === 'string' ? r : JSON.stringify(r)}` : ''}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : e}`);
    await shot(`fail-${failed}`).catch(() => {});
  }
}
const expect = (cond, what) => {
  if (!cond) throw new Error(what);
};
const shot = (name) => page.screenshot({ path: path.join(OUT, `standout-${name}.png`) });
const load = (opts) =>
  page.evaluate(async (o) => {
    const { synthMatches, ALL_PLANTS } = await import('/src/insights/standout.synth.ts');
    const ds = synthMatches({ ...o, plant: o.plant ? ALL_PLANTS : {} });
    globalThis.__3dheat.useStore.getState().setDataset(ds);
    return ds.count;
  }, opts);
const ins = () =>
  page.evaluate(async () => {
    const { useInsights } = await globalThis.__3dheat.modules['insights/store']();
    const s = useInsights.getState();
    return {
      running: s.running,
      restarted: s.restarted,
      partial: s.partial,
      progress: s.progress,
      selected: s.selected,
      error: s.error,
      list: s.report?.insights.map((i) => ({ id: i.id, kind: i.kind, time: i.time, place: i.place && { x: i.place.x, z: i.place.z } })) ?? null,
      rejected: s.report?.rejected?.length ?? 0,
    };
  });
const view = () =>
  page.evaluate(() => {
    const st = globalThis.__3dheat.useStore.getState();
    const e = globalThis.__3dheat_engine;
    return { filters: JSON.stringify(st.filters), mode: st.mode, playhead: e.live.playhead, camera: e.cameraPose() };
  });
const done = async (ms = 240_000) => {
  for (const until = Date.now() + ms; Date.now() < until;) {
    const s = await ins();
    if (!s.running) return s;
    await page.waitForTimeout(100);
  }
  throw new Error(`still looking after ${ms / 1000} s`);
};
/** Frame times until stopped: median, 99th percentile and longest, ms. */
const frames = {
  start: () =>
    page.evaluate(() => {
      const w = globalThis;
      w.__frames = [];
      w.__framesOn = true;
      let last = performance.now();
      const f = (t) => {
        w.__frames.push(t - last);
        last = t;
        w.__3dheat_engine.invalidate(1);
        if (w.__framesOn) requestAnimationFrame(f);
      };
      requestAnimationFrame(f);
    }),
  stop: () =>
    page.evaluate(() => {
      globalThis.__framesOn = false;
      const a = globalThis.__frames.slice(2).sort((x, y) => x - y);
      const at = (q) => +(a[Math.min(a.length - 1, Math.floor(a.length * q))] ?? 0).toFixed(1);
      return { n: a.length, p50: at(0.5), p99: at(0.99), max: at(1) };
    }),
};
const button = (name) => page.getByRole('button', { name, exact: true });
const find = () => page.locator('.ins').getByRole('button', { name: /^(Find what stands out|Count again)$/ });
const dist = (a, b) => Math.hypot(...['x', 'y', 'z'].map((k) => a.position[k] - b.position[k]));

try {
  await page.goto(url, { timeout: 240_000 });
  await page.waitForFunction(() => !!globalThis.__3dheat_engine && !!globalThis.__3dheat, null, { timeout: 240_000 });

  await step('sixty matches with effects planted in them', async () => `${await load({ matches: 60, seed: 11, plant: true })} rows`);

  await step('the section What stands out, and nothing counted before the button', async () => {
    const title = button('What stands out').first();
    if (!(await title.isVisible().catch(() => false)))
      await page
        .getByRole('tab', { name: /^Analy[sz]e/ })
        .first()
        .click();
    await title.waitFor();
    if (!(await find().count())) await title.click();
    await find().waitFor();
    await page.waitForTimeout(800);
    const s = await ins();
    expect(!s.running && !s.list, 'it counted without being asked');
    await find().scrollIntoViewIfNeeded();
    await shot('1-before');
  });

  await step('the findings, the planted ones among them', async () => {
    await find().click();
    const s = await done();
    expect(!s.error, s.error);
    const kinds = new Set(s.list.map((i) => i.kind.split('.').slice(0, 2).join('.')));
    for (const k of ['contrast.weaponPlace', 'contrast.vehicle', 'contrast.sideTime', 'contrast.placeTime']) expect(kinds.has(k), `${k} is missing: ${[...kinds]}`);
    expect(!s.list.some((i) => i.place && Math.hypot(i.place.x - 144, i.place.z - 144) < 60 && /weaponPlace|sidePlace/.test(i.kind)), 'one player camping was reported as a place');
    await shot('2-findings');
    return `${s.list.length} listed, ${s.rejected} left out by the recount`;
  });

  await step('the sentences are finished ones', async () => {
    const texts = await page.locator('.ins-item .ins-text').allInnerTexts();
    expect(texts.length > 3, `${texts.length} sentences`);
    for (const t of texts) expect(t.length > 15 && !/[{}]|undefined|NaN|insights\.|analysis\./.test(t), `"${t}"`);
    return texts.slice(0, 6);
  });

  let was;
  await step('a finding clicked: its filter, the camera and the time', async () => {
    was = await view();
    const s = await ins();
    const at = s.list.findIndex((i) => i.kind.startsWith('contrast.weaponPlace'));
    expect(at >= 0 && at < 10, `the weapon's place is number ${at + 1}`);
    await page.locator('.ins-item .ins-head').nth(at).click();
    await page.waitForTimeout(1800);
    const now = await view();
    expect(now.filters !== was.filters, 'no filter was set');
    expect(dist(now.camera, was.camera) > 1, 'the camera stayed');
    await page.locator('.ins-viewbar').waitFor();
    await shot('3-shown');
    return `${(await page.locator('.ins-viewbar span').innerText()).trim()}; filters ${now.filters.slice(0, 160)}`;
  });

  await step('the bar steps on', async () => {
    const a = (await ins()).selected;
    await page.locator('.ins-viewbar').getByRole('button', { name: 'Next finding' }).click();
    await page.waitForTimeout(1200);
    expect((await ins()).selected !== a, 'the same finding');
    const b = await page.locator('.ins-viewbar').boundingBox();
    const v = page.viewportSize();
    expect(b && b.x >= 0 && b.x + b.width <= v.width && b.y >= 0, 'the bar is not on the screen');
    await shot('4-next');
  });

  await step('Esc: the filters, the camera, the time and the mode from before', async () => {
    await page.mouse.move(700, 500);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(1500);
    const now = await view();
    expect(now.filters === was.filters, `filters ${now.filters}`);
    expect(now.mode === was.mode, `mode ${now.mode}`);
    expect(Math.abs(now.playhead - was.playhead) < 0.5, `time ${now.playhead}, was ${was.playhead}`);
    expect(dist(now.camera, was.camera) < 1, `the camera is ${dist(now.camera, was.camera).toFixed(1)} away`);
    expect(!(await page.locator('.ins-viewbar').count()), 'the bar is still there');
  });

  await step('numbers on the map: a click shows the finding', async () => {
    await page.locator('.ins-marks-on input').check();
    await page.waitForTimeout(600);
    const n = await page.locator('.ins-viewmarks button:visible').count();
    expect(n > 0, 'no numbers in the view');
    await shot('5-numbers');
    await page.locator('.ins-viewmarks button:visible').first().click();
    await page.waitForTimeout(600);
    expect((await ins()).selected, 'nothing shown');
    await page.locator('.ins-viewbar-back').click();
    await page.locator('.ins-marks-on input').uncheck();
    return `${n} numbers`;
  });

  await step(`${MANY} matches: the view keeps moving while it looks`, async () => {
    const rows = await load({ matches: MANY, seed: 5, plant: true });
    await page.waitForTimeout(6000);
    await frames.start();
    await page.waitForTimeout(3000);
    const rest = await frames.stop();
    await find().click();
    await frames.start();
    const t0 = Date.now();
    const seen = new Set();
    let shotDone = false;
    for (;;) {
      const s = await ins();
      if (!s.running) break;
      if (s.progress) seen.add(s.progress.part);
      if (!shotDone && s.progress && s.progress.all > 0.1) {
        shotDone = true;
        await shot('6-looking');
      }
      expect(Date.now() - t0 < 300_000, 'still looking after 5 minutes');
      await page.waitForTimeout(150);
    }
    const busy = await frames.stop();
    const line = `${rows} rows, ${((Date.now() - t0) / 1000).toFixed(1)} s, parts ${[...seen]}, ${(await ins()).list?.length} findings; at rest ${JSON.stringify(rest)}, looking ${JSON.stringify(busy)}`;
    if (GPU) expect(busy.max <= rest.max + HITCH, `a frame of ${busy.max} ms: ${line}`);
    return line;
  });

  await step('Cancel: at once, and the list from before is back', async () => {
    const had = (await ins()).list.length;
    await find().click();
    await page.locator('.ins-search').getByRole('button', { name: 'Cancel' }).click();
    const t0 = Date.now();
    const s = await done(5000);
    expect(s.list?.length === had, `${s.list?.length} findings, ${had} before`);
    expect(!s.error, s.error);
    return `${Date.now() - t0} ms`;
  });

  await step('a filter changed while it looks: it starts again for that filter', async () => {
    await find().click();
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      const st = globalThis.__3dheat.useStore.getState();
      st.setFilters([{ kind: 'categories', column: 'vehicle', allowed: [1, 2, 3] }]);
    });
    let mid = await ins();
    for (let i = 0; i < 60 && mid.running && !mid.restarted; i++) {
      await page.waitForTimeout(50);
      mid = await ins();
    }
    expect(mid.running, 'it did not go on');
    expect(mid.restarted, 'it did not say it started again');
    const s = await done();
    expect(!s.error, s.error);
    expect(!(await page.getByText('The filters or the data changed since').count()), 'the list is not of this filter');
    await page.evaluate(() => globalThis.__3dheat.useStore.getState().setFilters([]));
  });

  await step('matches made by chance: nothing is said', async () => {
    await load({ matches: 60, seed: 3, plant: false });
    await page.waitForTimeout(1500);
    await find().click();
    const s = await done();
    expect(s.list?.length === 0, `${s.list?.length} findings: ${s.list?.map((i) => i.kind)}`);
    await page.getByText(/^Nothing stands out/).waitFor();
    await shot('7-nothing');
  });

  await step('no console errors', async () => expect(!errors.length, errors.slice(0, 5).join(' | ')));
} finally {
  await browser.close();
}
console.log(failed ? `${failed} step(s) failed` : 'all steps ok');
process.exit(failed ? 1 : 0);
