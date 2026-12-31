/**
 * The quick wheel (src/ui/shell/RadialWheel.tsx) in a real browser, as a
 * first-time user meets it: made-up heat data, the middle mouse button held
 * still on the view opens the wheel, letting go over an action does it; a
 * quick middle drag in the map view still moves the map and opens nothing; a
 * tap of C keeps the wheel open for a digit; on the Tactics tab the wheel
 * picks a tool; a gamepad (a stand-in the page is given) opens it with X and
 * picks with a stick. Screenshots go to tools/.smoke/. Fails on a console
 * error or a step that is not as it should be.
 *
 *   node tools/smoke-radial.mjs [url]
 */
import { chromium } from './browser-guard.mjs';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = process.argv.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5273/';
const OUT = process.env.SMOKE_OUT ?? path.join(ROOT, 'tools/.smoke');
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2'],
});
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
// A pad the page can read: buttons and sticks the steps below set.
await context.addInitScript(() => {
  const pad = { id: 'stand-in pad', index: 0, connected: true, mapping: 'standard', timestamp: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })) };
  globalThis.__pad = pad;
  globalThis.__padOn = false;
  Object.defineProperty(navigator, 'getGamepads', { value: () => (globalThis.__padOn ? [pad] : []) });
});
const page = await context.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
let failed = 0;
async function step(name, fn) {
  try {
    const note = await fn();
    console.log(`ok   ${name}${note ? ` - ${note}` : ''}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : e}`);
    await page.screenshot({ path: path.join(OUT, `radial-fail-${failed}.png`) }).catch(() => undefined);
  }
}
const expect = (cond, what) => {
  if (!cond) throw new Error(what);
};
const shot = (name) => page.screenshot({ path: path.join(OUT, `radial-${name}.png`) });
const wheel = () => page.evaluate(async () => {
  const { useWheel } = await import('/src/ui/shell/radial.ts');
  const s = useWheel.getState();
  return { open: s.open, sticky: s.sticky, by: s.by, hover: s.hover, items: s.items.map((i) => i.id), x: s.x, y: s.y };
});
/** The screen point of item `id` on the open wheel. */
const itemAt = async (id) => {
  const w = await wheel();
  const i = w.items.indexOf(id);
  if (i < 0) throw new Error(`${id} not on the wheel: ${w.items.join(', ')}`);
  const a = (i / w.items.length) * 2 * Math.PI;
  return { x: w.x + Math.sin(a) * 138, y: w.y - Math.cos(a) * 138 };
};
let mid;

try {
  await page.goto(url, { timeout: 240_000 });
  await page.waitForFunction(() => !!globalThis.__3dheat_engine && !!globalThis.__3dheat, null, { timeout: 240_000 });
  await page.evaluate(() => globalThis.__3dheat.generate(100_000));
  await page.waitForTimeout(1500);
  for (const d of await page.locator('.dialog .dialog-head button').all()) await d.click().catch(() => undefined);
  const box = await page.locator('canvas').first().boundingBox();
  mid = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

  await step('middle button held still on the view opens the wheel', async () => {
    await page.mouse.move(mid.x, mid.y);
    await page.mouse.down({ button: 'middle' });
    await page.waitForTimeout(450);
    const w = await wheel();
    await shot('heat-open');
    expect(w.open && w.by === 'mouse', `wheel ${JSON.stringify(w)}`);
    expect(w.items.length >= 4, `only ${w.items.length} actions`);
    return w.items.join(', ');
  });

  await step('letting go over "Top view" does it', async () => {
    const p = await itemAt('topView');
    await page.mouse.move(p.x, p.y, { steps: 6 });
    const hover = await wheel();
    await shot('heat-hover');
    await page.mouse.up({ button: 'middle' });
    await page.waitForTimeout(600);
    const proj = await page.evaluate(() => globalThis.__3dheat_engine.camera.projection);
    const w = await wheel();
    expect(!w.open, 'wheel still open');
    expect(proj === 'orthographic', `projection ${proj}`);
    return `hovered ${hover.items[hover.hover]}`;
  });

  await step('a quick middle drag in the map view moves the map, no wheel', async () => {
    const before = await page.evaluate(() => ({ ...globalThis.__3dheat_engine.camera.position }));
    await page.mouse.move(mid.x, mid.y);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(mid.x + 120, mid.y + 60, { steps: 8 });
    await page.waitForTimeout(450);
    const w = await wheel();
    await page.mouse.up({ button: 'middle' });
    await page.waitForTimeout(200);
    const after = await page.evaluate(() => ({ ...globalThis.__3dheat_engine.camera.position }));
    const moved = Math.hypot(after.x - before.x, after.z - before.z);
    expect(!w.open, 'the wheel opened on a drag');
    expect(moved > 0.01, 'the map did not move');
    return `map moved ${moved.toFixed(1)} m`;
  });

  await step('a short middle click opens nothing', async () => {
    await page.mouse.click(mid.x, mid.y, { button: 'middle' });
    await page.waitForTimeout(400);
    expect(!(await wheel()).open, 'wheel opened');
  });

  await step('a tap of C keeps the wheel open; a digit picks, Esc closes', async () => {
    await page.mouse.click(mid.x, mid.y);
    await page.keyboard.press('KeyC');
    await page.waitForTimeout(150);
    const w = await wheel();
    await shot('heat-sticky');
    expect(w.open && w.sticky, `wheel ${JSON.stringify(w)}`);
    const i = w.items.indexOf('resetView');
    expect(i >= 0, `no Reset view: ${w.items.join(', ')}`);
    await page.keyboard.press(`Digit${i + 1}`);
    await page.waitForTimeout(500);
    const proj = await page.evaluate(() => globalThis.__3dheat_engine.camera.projection);
    expect(!(await wheel()).open, 'still open');
    expect(proj === 'perspective', `projection ${proj}`);
    await page.keyboard.press('KeyC');
    await page.waitForTimeout(100);
    await page.keyboard.press('Escape');
    expect(!(await wheel()).open, 'Esc left it open');
  });

  await step('Tactics: hold C, point at Area, let go: the Area tool', async () => {
    await page.getByRole('tab', { name: /^Tactics/ }).click();
    await page.waitForTimeout(800);
    await page.mouse.click(mid.x, mid.y);
    await page.mouse.move(mid.x, mid.y);
    await page.keyboard.down('KeyC');
    await page.waitForTimeout(350);
    const p = await itemAt('tools:4');
    await page.mouse.move(p.x, p.y, { steps: 5 });
    await shot('plan-hover');
    await page.keyboard.up('KeyC');
    await page.waitForTimeout(200);
    const tool = await page.evaluate(async () => (await globalThis.__3dheat.modules['state/planStore']()).usePlanStore.getState().tool);
    expect(tool === 'area', `tool ${tool}`);
    return (await wheel()).open ? 'still open' : 'tool area';
  });

  await step('a gamepad: X held opens it, the stick picks, letting go of X does it', async () => {
    await page.evaluate(() => {
      globalThis.__padOn = true;
      window.dispatchEvent(new Event('gamepadconnected'));
    });
    await page.waitForTimeout(200);
    await page.evaluate(() => (globalThis.__pad.buttons[2] = { pressed: true, touched: true, value: 1 }));
    await page.waitForTimeout(300);
    const w = await wheel();
    expect(w.open && w.by === 'pad', `wheel ${JSON.stringify(w)}`);
    const i = w.items.indexOf('tools:0');
    const a = (i / w.items.length) * 2 * Math.PI;
    await page.evaluate(([x, y]) => (globalThis.__pad.axes = [0, 0, x, y]), [Math.sin(a), -Math.cos(a)]);
    await page.waitForTimeout(300);
    const paused = await page.evaluate(() => globalThis.__3dheat_engine.camera.padPaused);
    await shot('pad-hover');
    await page.evaluate(() => {
      globalThis.__pad.buttons[2] = { pressed: false, touched: false, value: 0 };
      globalThis.__pad.axes = [0, 0, 0, 0];
    });
    await page.waitForTimeout(300);
    const tool = await page.evaluate(async () => (await globalThis.__3dheat.modules['state/planStore']()).usePlanStore.getState().tool);
    const after = await page.evaluate(() => globalThis.__3dheat_engine.camera.padPaused);
    expect(paused === true && after === false, `sticks paused ${paused} -> ${after}`);
    expect(tool === 'select', `tool ${tool}`);
    await page.evaluate(() => (globalThis.__padOn = false));
  });

  await step('no console errors', async () => {
    expect(!errors.length, errors.slice(0, 5).join(' | '));
  });
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
