/**
 * Smoke test of the view's input as a first-time user meets it (FB12-I1, FB12-I2), in a real browser:
 *
 * - the wheel zooms and leaves the fly speed alone; Shift+wheel sets the speed and moves nothing;
 * - Ctrl+A is no flight to the left;
 * - the side panel's Top view button hands the keys to the view: W A S D move the map right away,
 *   and the line under the view says so.
 *
 * Pass/fail, no judging by eye. Needs a dev server: `npx vite --port 5291 --strictPort`, then
 *
 *   node tools/smoke-input.mjs [http://127.0.0.1:5291/?backend=webgl2] [--shots <dir>]
 */
import { chromium } from './browser-guard.mjs';

const args = process.argv.slice(2);
const url = args.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5291/?backend=webgl2';
const shotsAt = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--renderer-process-limit=2', '--num-raster-threads=2'],
});
const page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
const shot = async (name) => shotsAt && page.screenshot({ path: `${shotsAt}/${name}.png` });

try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!globalThis.__3dheat?.load, null, { timeout: 60_000 });
  await page.evaluate(() => globalThis.__3dheat.load(50_000));
  await page.waitForTimeout(4000);

  const canvas = page.locator('canvas').first();
  const box = await canvas.boundingBox();
  const mid = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  /** The camera's position as the readout over the view says it, and its fly speed. */
  const pose = () =>
    page.evaluate(() => {
      const nums = [...document.querySelectorAll('.cam-readout .cam-line')][0]?.textContent?.match(/-?[\d.,]+/g) ?? [];
      return { pos: nums.slice(0, 3).map((n) => Number(n.replace(/,/g, ''))), speed: globalThis.__3dheat.useStore.getState().camera.flySpeed };
    });
  const moved = (a, b) => a.pos.some((v, i) => Math.abs(v - b.pos[i]) > 0.01);

  // The view gets the keys by a click on it.
  await page.mouse.click(mid.x, mid.y);
  await page.waitForTimeout(500);
  await page.keyboard.press('Escape');

  // I1: the wheel zooms only.
  let a = await pose();
  await page.mouse.move(mid.x, mid.y);
  for (let i = 0; i < 3; i++) {
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(120);
  }
  await page.waitForTimeout(400);
  let b = await pose();
  check('wheel zooms (the camera moves)', moved(a, b), `${a.pos} -> ${b.pos}`);
  check('wheel leaves the fly speed alone', Math.abs(a.speed - b.speed) < 1e-9, `${a.speed} -> ${b.speed}`);

  // Shift+wheel: the speed only.
  a = b;
  await page.keyboard.down('Shift');
  for (let i = 0; i < 2; i++) {
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(120);
  }
  await page.keyboard.up('Shift');
  await page.waitForTimeout(400);
  b = await pose();
  check('Shift+wheel sets the fly speed', Math.abs(a.speed - b.speed) > 1e-6, `${a.speed} -> ${b.speed}`);
  check('Shift+wheel moves nothing', !moved(a, b), `${a.pos} -> ${b.pos}`);

  // Ctrl+A is a command, never a flight to the left.
  a = b;
  await page.keyboard.down('Control');
  await page.keyboard.down('a');
  await page.waitForTimeout(600);
  await page.keyboard.up('a');
  await page.keyboard.up('Control');
  await page.waitForTimeout(300);
  b = await pose();
  check('Ctrl+A does not fly', !moved(a, b), `${a.pos} -> ${b.pos}`);

  // I2: the side panel's Top view button, then W A S D at once.
  // The side panel's Present tasks hold Camera & scene, with the camera views.
  await page.locator('.task-bar button', { hasText: 'Present' }).first().click();
  await page.waitForTimeout(300);
  const top = page.getByRole('button', { name: 'Top', exact: true }).first();
  if (!(await top.isVisible().catch(() => false))) {
    await page.locator('.sidebar, aside, body').getByText(/^\W*Camera & scene\s*$/).first().click();
    await page.waitForTimeout(400);
  }
  await top.scrollIntoViewIfNeeded().catch(() => {});
  await top.click();
  await page.waitForTimeout(1200);
  const focus = await page.evaluate(() => document.activeElement?.tagName ?? '');
  check('Top view button hands the keys to the view', focus === 'CANVAS', `focus on ${focus}`);
  const hint = (await page.locator('[data-testid="view-hint"]').textContent()) ?? '';
  check('the line under the view says W A S D move the map', /WASD/.test(hint.replace(/\s/g, '')) && /map/i.test(hint), hint.trim());
  await shot('top-view');
  for (const key of ['w', 'a', 's', 'd']) {
    a = await pose();
    await page.keyboard.down(key);
    await page.waitForTimeout(500);
    await page.keyboard.up(key);
    await page.waitForTimeout(250);
    b = await pose();
    check(`top view: ${key.toUpperCase()} moves the map`, moved(a, b), `${a.pos} -> ${b.pos}`);
  }
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  check('ran to the end', false, e.message);
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
