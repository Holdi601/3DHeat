/**
 * The tactics board's playback and the user test fixes of 2026-12-12, in a
 * real browser with real clicks, against the dev server - pass/fail, no
 * judgement needed:
 *
 *  - T7 sides and squads: a third side and a squad from the buttons;
 *  - T8 a soldier and a whole squad placed by class from the palette;
 *  - T4 the pen starts at 1 m, and a width of 0 still draws (no error);
 *  - T5/T6 a hidden layer hides its units, their routes and its drawings;
 *    a unit moved to another layer from Selected takes its route along;
 *  - T2 a turret kept on a point while the tank drives round;
 *  - T1 while it plays, no unit's heading jumps between two frames;
 *  - T3 shots fly while it plays (effects drawn), the same every frame time;
 *  - T9 an aircraft placed and routed at its flying height.
 *
 *   node tools/smoke-tactics-play.mjs [url] [--shots <dir>]
 *
 * Software GL (a correctness test; frame times are not taken here).
 */
import { chromium } from './browser-guard.mjs';

const url = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'http://127.0.0.1:5273/';
const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
page.on('dialog', (d) => void d.accept());

let failed = 0;
async function step(name, fn) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : e}`);
  }
}
const expect = (cond, what) => {
  if (!cond) throw new Error(what);
};
const S = (fn, arg) => page.evaluate(fn, arg);
const plan = () => S(() => window.__3dheat_plan.getState().plan);
const shot = async (name) => shots && (await page.screenshot({ path: `${shots}/${name}.png` }));

await page.goto(url, { waitUntil: 'commit', timeout: 180_000 });
await page.waitForFunction(() => !!window.__3dheat_engine && !!window.__3dheat_plan && !!window.__3dheat, null, { timeout: 600_000 });
const canvas = page.locator('canvas').first();
const box = await canvas.boundingBox();
/** Screen position of a world point, page pixels. */
const screenOf = (p) => S(([x, y, z]) => window.__3dheat_engine.project(x, y, z), [p.x, p.y, p.z]).then((q) => q && { x: box.x + q.x, y: box.y + q.y });
const clickWorld = async (p, wait = 400) => {
  const q = await screenOf(p);
  if (!q) throw new Error(`(${p.x}, ${p.z}) is not on screen`);
  await page.mouse.move(q.x, q.y);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(wait);
};
const panel = page.locator('.tactics-panel, aside').first();

await step('open the Tactics tab on Battlefield, from the top', async () => {
  await page.getByRole('tab', { name: /^Tactics/ }).or(page.getByRole('button', { name: 'Tactics' })).first().click();
  await S(() => {
    const s = window.__3dheat_plan.getState();
    s.clear();
    s.setGame('battlefield');
  });
  await page.getByRole('button', { name: 'Top view' }).click();
  await page.waitForTimeout(600);
});

await step('T7: New team adds a third side, New squad a squad in a shade of its colour', async () => {
  await page.getByRole('button', { name: 'New team' }).click();
  await page.getByRole('button', { name: /^New squad of/ }).click();
  const p = await plan();
  expect(p.teams.length === 4, `teams ${p.teams.map((t) => t.name)}`);
  const squad = p.teams.find((t) => t.parent);
  expect(squad && squad.name === 'Alpha', 'no squad Alpha');
  expect(await page.getByRole('radio', { name: /Alpha/ }).count(), 'the squad is not in the side picker');
});

await step('T8: Engineer from Classes places an engineer; a whole squad by one click', async () => {
  await page.getByRole('radio', { name: /Team 1/ }).first().click();
  await page.getByRole('button', { name: 'Engineer', exact: true }).click();
  await clickWorld({ x: -20, y: 0, z: 0 });
  let p = await plan();
  const eng = p.figures.find((f) => f.label === 'Engineer 1');
  expect(eng && eng.kind === 'anti-tank', `figures ${p.figures.map((f) => f.label)}`);
  const had = new Set(p.teams.map((t) => t.id));
  await page.getByRole('button', { name: /^Squad of 4/ }).click();
  await clickWorld({ x: 20, y: 0, z: 20 });
  p = await plan();
  // The new squad sits under its side (Team 1), next to that side's other squads.
  const squad = p.teams.find((t) => t.parent && !had.has(t.id));
  expect(squad, 'no new squad');
  const members = p.figures.filter((f) => f.team === squad.id);
  expect(members.length === 4, `squad members ${members.length}`);
  await shot('squad');
});

await step('T4: the pen starts at 1 m; 0 still draws a line', async () => {
  await page.keyboard.press('Digit7');
  const w = await S(() => window.__3dheat_plan.getState().drawStyle.width);
  expect(w === 1, `pen width ${w}`);
  const field = page.locator('label.board-seconds', { hasText: 'Width (m)' }).locator('input').first();
  expect((await field.inputValue()) === '1.00', `field shows ${await field.inputValue()}`);
  await field.fill('0');
  await field.press('Enter');
  const a = await screenOf({ x: -30, y: 0, z: -30 });
  const b = await screenOf({ x: 30, y: 0, z: -30 });
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(a.x + ((b.x - a.x) * i) / 20, a.y + ((b.y - a.y) * i) / 20);
  await page.mouse.up();
  await page.waitForTimeout(300);
  const d = (await plan()).drawings;
  expect(d.length === 1 && d[0].width > 0, `drawings ${JSON.stringify(d.map((x) => x.width))}`);
  await page.keyboard.press('Digit1');
});

await step('T5: a hidden layer hides its tank, its route and its drawing', async () => {
  await page.getByRole('button', { name: 'New layer' }).click();
  await S(() => window.__3dheat_plan.getState().setKind('mbt'));
  await page.keyboard.press('Digit2');
  await clickWorld({ x: 0, y: 0, z: 40 });
  const tank = await S(() => window.__3dheat_plan.getState().selected);
  await page.keyboard.press('Digit3');
  await clickWorld({ x: 0, y: 0, z: 40 }, 200);
  await clickWorld({ x: 40, y: 0, z: 40 }, 200);
  await clickWorld({ x: 40, y: 0, z: 80 }, 200);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  await page.keyboard.press('Digit7');
  const a = await screenOf({ x: -30, y: 0, z: 60 });
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(a.x + i * 6, a.y);
  await page.mouse.up();
  await page.keyboard.press('Digit1');
  const p = await plan();
  const layer = p.layers[p.layers.length - 1].id;
  expect(p.arrows.some((r) => r.figure === tank && r.layer === layer), 'no tank route on the layer');
  expect(p.drawings.some((x) => x.layer === layer), 'no drawing on the layer');
  // What the board draws (triangles) at the step's start, as the engine builds it.
  const drawn = () =>
    S(async () => {
      const { BoardScene } = await window.__3dheat.modules['tactics/scene']();
      const s = window.__3dheat_plan.getState();
      return { tris: new BoardScene().build(s.plan, { step: 0, u: 0, selected: null, draft: null, cursor: null, placing: null, instanced: true }).tris.count };
    });
  const before = await drawn();
  await shot('layer-shown');
  const row = page.locator('.tactics-layer').first();
  await row.getByRole('checkbox').first().uncheck();
  await page.waitForTimeout(400);
  await shot('layer-hidden');
  const after = await drawn();
  const hidden = await S(async (id) => {
    const { posesAt } = await window.__3dheat.modules['tactics/plan']();
    const s = window.__3dheat_plan.getState();
    return !s.plan.layers[s.plan.layers.length - 1].visible && !posesAt(s.plan, 0, 0.5).has(id);
  }, tank);
  expect(hidden, 'the tank still plays');
  expect(after.tris < before.tris, `tris ${before.tris} -> ${after.tris}`);
  await row.getByRole('checkbox').first().check();
});

await step('T6: Selected > Layer moves the tank to Base with its route', async () => {
  const tank = await S(() => window.__3dheat_plan.getState().plan.figures.find((f) => f.kind === 'mbt').id);
  await S((id) => window.__3dheat_plan.getState().selectRefs([id], false), tank);
  await page.waitForTimeout(300);
  const select = page.locator('label.field', { hasText: /^Layer/ }).locator('select');
  await select.selectOption({ label: 'Base' });
  const p = await plan();
  const f = p.figures.find((x) => x.id === tank);
  const r = p.arrows.find((x) => x.figure === tank);
  expect(!f.layer && !r.layer, `tank on ${f.layer}, route on ${r.layer}`);
});

await step('T2: Aim turret at keeps the turret on the point while the tank drives round', async () => {
  const tank = await S(() => window.__3dheat_plan.getState().plan.figures.find((f) => f.kind === 'mbt').id);
  await S((id) => window.__3dheat_plan.getState().selectRefs([id], false), tank);
  await page.getByRole('radio', { name: 'Keep looking at the point' }).click();
  await page.getByRole('button', { name: /^Aim turret at/ }).click();
  await clickWorld({ x: -60, y: 0, z: 120 });
  const off = await S(async (id) => {
    const { posesAt } = await window.__3dheat.modules['tactics/plan']();
    const s = window.__3dheat_plan.getState();
    const f = s.plan.figures.find((x) => x.id === id);
    const target = f.aims?.[0]?.at;
    if (!target) return 'no aim';
    let worst = 0;
    for (let i = 1; i <= 20; i++) {
      const p = posesAt(s.plan, 0, i / 20).get(id);
      const want = Math.atan2(target.x - p.x, -(target.z - p.z));
      const d = Math.abs(Math.atan2(Math.sin(p.yaw + (p.turret ?? 0) - want), Math.cos(p.yaw + (p.turret ?? 0) - want)));
      if (i > 10) worst = Math.max(worst, d);
    }
    return worst;
  }, tank);
  expect(typeof off === 'number' && off < 0.05, `turret off the point by ${off}`);
});

await step('T3: a soldier attacks; T9: a jet at its flying height', async () => {
  await S(() => window.__3dheat_plan.getState().setKind('soldier'));
  await page.keyboard.press('Digit2');
  await clickWorld({ x: -40, y: 0, z: 0 });
  const s1 = await S(() => window.__3dheat_plan.getState().selected);
  await S(() => window.__3dheat_plan.getState().setArrowStyle('attack'));
  await page.keyboard.press('Digit3');
  await clickWorld({ x: -40, y: 0, z: 0 }, 200);
  await clickWorld({ x: -40, y: 0, z: 60 }, 200);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  await S(() => window.__3dheat_plan.getState().setArrowStyle('move'));
  const p = await plan();
  expect(p.arrows.some((a) => a.figure === s1 && a.style === 'attack'), 'no attack arrow');
  await S(() => window.__3dheat_plan.getState().setKind('f-16c'));
  await page.keyboard.press('Digit2');
  expect(await page.locator('label.board-seconds', { hasText: 'Flying height' }).count(), 'no flying height field');
  await clickWorld({ x: 60, y: 0, z: -60 });
  const jet = (await plan()).figures.find((f) => f.kind === 'f-16c');
  expect(jet && jet.keys[0].y > 250, `jet at ${jet?.keys[0].y}`);
  await page.keyboard.press('Digit1');
});

await step('T1/T3: playing, no heading jumps between frames and shots are drawn', async () => {
  await S(() => {
    const s = window.__3dheat_plan.getState();
    s.setScrub(null);
    s.setStep(0);
  });
  await page.keyboard.press('KeyK');
  const samples = [];
  for (let i = 0; i < 40; i++) {
    samples.push(
      await S(async () => {
        const { posesAt, playbackAt } = await window.__3dheat.modules['tactics/plan']();
        const { fireEffects } = await window.__3dheat.modules['tactics/fire']();
        const s = window.__3dheat_plan.getState();
        const t = window.__3dheat_engine.boardPlayTime ?? s.playTime;
        const at = playbackAt(s.plan, t);
        const poses = posesAt(s.plan, at.step, at.u);
        return { t, yaw: Object.fromEntries([...poses].map(([k, v]) => [k, v.yaw])), fx: fireEffects(s.plan, at.step, t, poses).length, playing: s.playing };
      }),
    );
    if (i === 15) await shot('playing');
    await page.waitForTimeout(60);
  }
  let worst = 0;
  for (let i = 1; i < samples.length; i++) {
    const dt = samples[i].t - samples[i - 1].t;
    if (dt <= 0 || dt > 0.5) continue;
    for (const [k, y] of Object.entries(samples[i].yaw)) {
      const y0 = samples[i - 1].yaw[k];
      if (y0 === undefined) continue;
      worst = Math.max(worst, Math.abs(Math.atan2(Math.sin(y - y0), Math.cos(y - y0))) / dt);
    }
  }
  // A soldier turns on the spot fastest: within about a fifth of a second for a quarter turn.
  expect(worst < 12, `fastest turn ${worst.toFixed(2)} rad/s`);
  expect(samples.some((x) => x.fx > 0), 'no shots while playing');
  expect(samples.some((x) => x.playing), 'it did not play');
  await page.keyboard.press('KeyK');
});

await step('no console errors', async () => expect(!errors.length, errors.slice(0, 5).join(' | ')));

await browser.close();
console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
process.exit(failed ? 1 : 0);
