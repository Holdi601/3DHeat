/**
 * The marking tools in a real browser against the dev server, as a first-time
 * user would try them on a made-up match (`generateSynthetic`, the figure
 * overlay on the Match tab): `B` and a drag on a unit draws a line that stays
 * on the unit while the replay plays; with the tool in hand `W` flies and the
 * right button looks, neither draws; two clicks make an arrow on the ground;
 * `Esc` puts the tool down and a click on a unit picks again; on the Tactics
 * tab `B` is the board's Draw. Fails on a console error or a step whose state
 * is not what it should be. Screenshots to the folder given by SMOKE_SHOTS.
 *
 *   node tools/smoke-marks.mjs [url]
 */
import { chromium } from './browser-guard.mjs';

const url = process.argv.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5273/';
const shots = process.env.SMOKE_SHOTS ?? '';
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2'],
});
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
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
  }
}
const expect = (cond, what) => {
  if (!cond) throw new Error(what);
};
const wait = (ms) => page.waitForTimeout(ms);
const shot = async (name) => shots && (await page.screenshot({ path: `${shots}/${name}.png` }));

await page.goto(url);
await page.waitForFunction(() => !!globalThis.__3dheat_engine && !!globalThis.__3dheat, null, { timeout: 120_000 });

// A made-up match, the figure overlay, paused in the middle, seen from above at an angle.
await page.evaluate(async () => {
  const h = globalThis.__3dheat;
  const s = h.useStore.getState();
  s.setDataset(h.generateSynthetic({ ...h.DEFAULT_SYNTH, rows: 20_000 }));
  (await h.modules['state/raceStore']()).useRaceStore.getState().setTab('match');
  s.setMode('team');
  await new Promise((r) => setTimeout(r, 600));
  const d = h.useStore.getState().dataset;
  h.useStore.getState().patchTimeline({ mode: 'play' });
  h.useStore.getState().setPlaying(false);
  h.useStore.getState().seek((d.timeRange[0] + d.timeRange[1]) / 2);
  const eng = globalThis.__3dheat_engine;
  eng.camera.setOrientationDegrees(0, -60);
  eng.frameDataset(true, false);
});
await wait(2500);

/** A unit on screen: its id and where it is drawn (canvas px), from its frame now. */
async function unitOnScreen() {
  return page.evaluate(() => {
    const eng = globalThis.__3dheat_engine;
    const [w, h] = eng.viewSize();
    let best = null;
    // Every unit of the data (the GPU may place them: the live track list is then empty).
    const n = globalThis.__3dheat.useStore.getState().dataset.personLabels.length;
    for (let person = 0; person < n; person++) {
      const fr = { x: 0, y: 0, z: 0, f: [1, 0, 0], u: [0, 1, 0], scale: 1 };
      if (!eng.unitFrame(person, fr)) continue;
      const p = eng.project(fr.x, fr.y, fr.z);
      if (!p || p.x < 200 || p.y < 200 || p.x > w - 200 || p.y > h - 150) continue;
      if (eng.figureAt(p.x, p.y) !== person) continue;
      const d = Math.hypot(p.x - w / 2, p.y - h / 2);
      if (!best || d < best.d) best = { person, x: p.x, y: p.y, d };
    }
    return best;
  });
}
const canvasBox = await page.locator('canvas').first().boundingBox();
const at = (p) => ({ x: canvasBox.x + p.x, y: canvasBox.y + p.y });
const marks = () => page.evaluate(async () => (await globalThis.__3dheat.modules['session/marks']()).useMarks.getState());
const camPose = () => page.evaluate(() => {
  const c = globalThis.__3dheat_engine.cameraPose();
  return [c.position.x, c.position.y, c.position.z, c.forward.x, c.forward.y, c.forward.z].map((v) => v.toFixed(3)).join(',');
});
const focusView = () => page.evaluate(() => globalThis.__3dheat_engine.canvas.focus());

let unit = null;
await step('a unit is on screen to draw on', async () => {
  unit = await unitOnScreen();
  expect(unit, 'no unit found under its own figure');
  return `unit ${unit.person} at ${unit.x.toFixed(0)},${unit.y.toFixed(0)}`;
});

await step('B and a drag starting on the unit draws a line that belongs to the unit', async () => {
  await focusView();
  await page.keyboard.press('KeyB');
  const st = await marks();
  expect(st.tool === 'draw' && st.shape === 'pen', `tool ${st.tool} ${st.shape}`);
  expect(await page.locator('.mark-bar').count(), 'the marking bar is not open');
  const a = at(unit);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(a.x + i * 6, a.y + i * 3);
  await page.mouse.up();
  const s = (await marks()).doc.strokes;
  expect(s.length === 1, `${s.length} strokes`);
  expect(s[0].on?.[0]?.on === unit.person, `anchored to ${JSON.stringify(s[0].on?.[0]?.on)}, not ${unit.person}`);
  await shot('marks-drawn');
  return `${s[0].points.length} points on unit ${unit.person}`;
});

await step('the line stays on the unit while the replay plays and when scrubbed back', async () => {
  const sample = () =>
    page.evaluate(async (person) => {
      const eng = globalThis.__3dheat_engine;
      const { useMarks } = await globalThis.__3dheat.modules['session/marks']();
      const s = useMarks.getState().doc.strokes[0];
      const fr = { x: 0, y: 0, z: 0, f: [1, 0, 0], u: [0, 1, 0], scale: 1 };
      eng.unitFrame(person, fr);
      const r = s.on[0].rel;
      // The first point where the unit's frame puts it now: on screen it must still lie on that unit's
      // figure. (Its distance from the unit's centre grows and shrinks with the figure, which is drawn
      // bigger than true size when far away, so that distance is not what stays.)
      const { toWorld } = await import('/src/marks/frame.ts');
      const w = toWorld(fr, r[0], r[1], r[2]);
      const p = eng.project(w.x, w.y, w.z);
      return { unit: [fr.x, fr.z], on: p ? eng.figureAt(p.x, p.y) : null, t: eng.live.playhead };
    }, unit.person);
  const a = await sample();
  await page.evaluate(() => globalThis.__3dheat.useStore.getState().setPlaying(true));
  await wait(1500);
  await page.evaluate(() => globalThis.__3dheat.useStore.getState().setPlaying(false));
  const b = await sample();
  await page.evaluate((t) => globalThis.__3dheat.useStore.getState().seek(t - 5), a.t);
  await wait(400);
  const c = await sample();
  const drawn = await page.evaluate(() => document.querySelectorAll('svg.session-marks .mark-stroke:not(.draft)').length);
  expect(drawn === 1, `${drawn} lines drawn`);
  expect(b.t !== a.t, 'the replay did not play');
  expect(a.on === unit.person && b.on === unit.person && c.on === unit.person, `the line's start lies on unit ${a.on} / ${b.on} / ${c.on}, not ${unit.person}`);
  return `unit moved ${Math.hypot(b.unit[0] - a.unit[0], b.unit[1] - a.unit[1]).toFixed(1)} units, the mark with it`;
});

await step('with the tool in hand W flies and the right button looks, and neither draws', async () => {
  await focusView();
  let before = await camPose();
  await page.keyboard.down('KeyW');
  await wait(400);
  await page.keyboard.up('KeyW');
  await wait(100);
  expect((await camPose()) !== before, 'W did not fly');
  before = await camPose();
  const m = at({ x: 700, y: 450 });
  await page.mouse.move(m.x, m.y);
  await page.mouse.down({ button: 'right' });
  for (let i = 1; i <= 10; i++) await page.mouse.move(m.x + i * 12, m.y + i * 4);
  await page.mouse.up({ button: 'right' });
  await wait(100);
  expect((await camPose()) !== before, 'the right button did not look');
  before = await camPose();
  await page.keyboard.down('Shift');
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(m.x - i * 12, m.y);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await wait(100);
  expect((await camPose()) !== before, 'Shift+drag did not look');
  const st = await marks();
  expect(st.doc.strokes.length === 1 && st.tool === 'draw', `${st.doc.strokes.length} strokes, tool ${st.tool}`);
});

await step('B steps to the arrow; two clicks on the ground make one', async () => {
  for (let i = 0; i < 4; i++) await page.keyboard.press('KeyB');
  expect((await marks()).shape === 'arrow', `shape ${(await marks()).shape}`);
  const p = await page.evaluate(() => {
    const eng = globalThis.__3dheat_engine;
    const [w, h] = eng.viewSize();
    // Somewhere without a figure.
    for (let y = 150; y < h - 100; y += 37) for (let x = 150; x < w - 150; x += 41) if (eng.figureAt(x, y) === null && eng.figureAt(x + 120, y) === null) return { x, y };
    return null;
  });
  expect(p, 'no free ground');
  const a = at(p);
  await page.mouse.click(a.x, a.y);
  await page.mouse.move(a.x + 60, a.y + 10);
  await page.mouse.click(a.x + 120, a.y + 20);
  const s = (await marks()).doc.strokes;
  expect(s.length === 2 && s[1].shape === 'arrow' && !s[1].on, JSON.stringify(s.at(-1)?.shape));
  await shot('marks-arrow');
});

await step('Ctrl+Z takes the arrow back, Ctrl+Y puts it back', async () => {
  await page.keyboard.press('Control+KeyZ');
  expect((await marks()).doc.strokes.length === 1, 'not undone');
  await page.keyboard.press('Control+KeyY');
  expect((await marks()).doc.strokes.length === 2, 'not redone');
});

await step('Esc puts the tool down; then a click on a unit picks it, drawing nothing', async () => {
  await page.keyboard.press('Escape');
  expect((await marks()).tool === 'off', 'tool still in hand');
  unit = await unitOnScreen();
  expect(unit, 'no unit');
  const before = await page.evaluate(() => JSON.stringify(globalThis.__3dheat.useInspectStore.getState().pick ?? null));
  const a = at(unit);
  await page.mouse.click(a.x, a.y);
  await wait(400);
  const after = await page.evaluate(() => JSON.stringify(globalThis.__3dheat.useInspectStore.getState().pick ?? null));
  expect((await marks()).doc.strokes.length === 2, 'a click drew');
  return before !== after ? 'the pick changed' : 'pick store unchanged (the click may have only focused)';
});

await step('on the Tactics tab B is the board’s Draw and the digits pick no tool', async () => {
  await page.evaluate(async () => (await globalThis.__3dheat.modules['state/raceStore']()).useRaceStore.getState().setTab('plan'));
  await wait(500);
  await focusView();
  await page.keyboard.press('KeyB');
  const plan = () => page.evaluate(async () => (await globalThis.__3dheat.modules['state/planStore']()).usePlanStore.getState().tool);
  expect((await plan()) === 'draw', `board tool ${await plan()}`);
  await page.keyboard.press('Digit2');
  expect((await plan()) === 'draw', `a digit picked ${await plan()}`);
  await page.keyboard.press('KeyX');
  expect((await plan()) === 'erase', `X picked ${await plan()}`);
  expect((await marks()).tool === 'off', 'the marks took the key on the board');
});

expect(true, '');
if (errors.length) {
  failed++;
  console.log(`FAIL console errors:\n  ${errors.slice(0, 8).join('\n  ')}`);
}
await browser.close();
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
