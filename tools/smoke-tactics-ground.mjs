/**
 * Routes on the ground (docs/tactics-board.md, "Routes on the ground") in a
 * real browser against the dev server, as a first-time user: a hilly War
 * Thunder level from the levels folder loaded, the Tactics tab, a tank placed
 * before a hill and a route clicked straight across it - the route must go
 * round the hill, lie on the ground, and the tank drive on the ground along
 * it; then four tanks selected, Wedge picked and a point clicked - four routes
 * in one move, in a wedge, each on the ground; the arrows thinner and dashed;
 * one side's routes hidden. Screenshots go to SHOTS (default tools/.smoke/).
 *
 * The level is picked by itself: of the first War Thunder ground levels, the
 * one with the steepest hill. TACTICS_GPU=1 runs on the real GPU (ANGLE D3D11).
 *
 *   node tools/smoke-tactics-ground.mjs [url]
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = process.argv.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5273/';
const OUT = process.env.SHOTS ?? path.join(ROOT, 'tools/.smoke');
mkdirSync(OUT, { recursive: true });
const GPU = process.env.TACTICS_GPU === '1';
const browser = await chromium.launch({
  args: [
    ...(GPU ? ['--use-angle=d3d11', '--ignore-gpu-blocklist'] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-webgl', '--ignore-gpu-blocklist']),
    '--renderer-process-limit=2',
    '--num-raster-threads=2',
  ],
});
const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
const errors = [];
page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
let failed = 0;
async function step(name, fn) {
  const t0 = Date.now();
  try {
    const note = await fn();
    console.log(`ok   ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)${note ? ` - ${note}` : ''}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : e}`);
  }
}
const expect = (cond, what) => {
  if (!cond) throw new Error(what);
};
const shot = (name) => page.screenshot({ path: path.join(OUT, `ground-${name}.png`) });

try {
  await page.goto(url, { timeout: 240_000 });
  await page.waitForFunction(() => !!globalThis.__3dheat_engine && !!globalThis.__3dheat && !!globalThis.__3dheat_plan, null, { timeout: 240_000 });
  const canvas = page.locator('canvas').first();
  const box = await canvas.boundingBox();
  const screenOf = (p) => page.evaluate(([x, y, z]) => globalThis.__3dheat_engine.project(x, y, z), [p.x, p.y, p.z]).then((q) => q && { x: box.x + q.x, y: box.y + q.y });
  const clickAt = async (p, opts = {}) => {
    const s = await screenOf(p);
    if (!s) throw new Error('point off screen');
    await page.mouse.move(s.x, s.y);
    await page.mouse.down(opts);
    await page.mouse.up(opts);
    await page.waitForTimeout(opts.wait ?? 300);
  };
  /** The surface under a point, from high above (the probe's own answer). */
  const ground = (x, z) =>
    page.evaluate(
      async ([x, z]) => {
        const g = await globalThis.__3dheat.modules['tactics/groundPath']();
        const h = g.groundProbe()?.down(x, 5000, z, 10000);
        return h ? h.y : null;
      },
      [x, z],
    );
  const routingDone = () => page.waitForFunction(() => !globalThis.__3dheat_plan.getState().routing, null, { timeout: 120_000 });

  let hill = null;
  await step('a hilly War Thunder level from the levels folder', async () => {
    const items = await page.evaluate(async () => (await globalThis.__3dheat.modules['ui/panels/autoLevel']()).catalogItems());
    const wt = items.filter((i) => i.kind === 'level' && /^war ?thunder$/i.test(i.game) && /^avg_/.test(i.name.replace(/\.glb$/, '')));
    expect(wt.length, 'no War Thunder ground level in the levels folder');
    const pick = wt[Number(process.env.LEVEL_INDEX ?? 0) % wt.length];
    await page.evaluate(async (item) => (await globalThis.__3dheat.modules['ui/panels/autoLevel']()).loadCatalogLevel(item, true), pick);
    await page.waitForFunction(() => !!globalThis.__3dheat.useStore.getState().level, null, { timeout: 240_000 });
    await page.getByRole('tab', { name: /^Tactics/ }).click();
    await page.evaluate(() => globalThis.__3dheat_plan.getState().setGame('air'));
    // The surface index: built when first asked.
    await page.waitForFunction(
      async () => {
        const g = await globalThis.__3dheat.modules['tactics/groundPath']();
        return !!g.groundProbe()?.ready();
      },
      null,
      { timeout: 180_000, polling: 500 },
    );
    // The steepest hill: of a grid of samples, the one highest over the ring round it.
    hill = await page.evaluate(async () => {
      const g = await globalThis.__3dheat.modules['tactics/groundPath']();
      const p = g.groundProbe();
      const b = globalThis.__3dheat.useStore.getState().level.bounds;
      const n = 48;
      const at = (x, z) => p.down(x, b.maxY + 100, z, b.maxY - b.minY + 200)?.y ?? null;
      // Keep inside the middle of the level: its edges are backdrop.
      const x0 = b.minX + (b.maxX - b.minX) * 0.2;
      const z0 = b.minZ + (b.maxZ - b.minZ) * 0.2;
      const sx = ((b.maxX - b.minX) * 0.6) / n;
      const sz = ((b.maxZ - b.minZ) * 0.6) / n;
      let best = null;
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          const x = x0 + i * sx;
          const z = z0 + j * sz;
          const h = at(x, z);
          if (h === null) continue;
          const r = 90;
          const ring = [at(x - r, z), at(x + r, z), at(x, z - r), at(x, z + r)];
          if (ring.some((v) => v === null)) continue;
          const lift = h - Math.max(...ring);
          if (!best || lift > best.lift) best = { x, z, y: h, lift, west: ring[0], east: ring[1] };
        }
      return best;
    });
    expect(hill && hill.lift > 8, `no hill found (${JSON.stringify(hill)})`);
    return `${pick.name.replace(/\.glb$/, '').replace(/./g, (c, i) => (i < 3 ? c : '*'))}; hill ${hill.lift.toFixed(0)} m over the ground 90 m round it`;
  });

  // Look at a spot: in 3D from a little to the side and above, or (top) straight down; `d` metres across.
  const look = async (target, d, top = false) => {
    await page.evaluate(
      ([x, y, z, d, top]) => {
        const e = globalThis.__3dheat_engine;
        e.applyPreset(top ? 'Top' : 'Perspective');
        const cam = e.camera;
        if (!top) {
          cam.yaw = 0.5;
          cam.pitch = -0.7;
        }
        cam.frame({ minX: x - d / 2, maxX: x + d / 2, minY: y - 10, maxY: y + 10, minZ: z - d / 2, maxZ: z + d / 2 }, 60, true);
        e.invalidate(6);
      },
      [target.x, target.y, target.z, d, top],
    );
    await page.waitForTimeout(1500);
  };

  let A;
  let B;
  await step('a tank placed before the hill, a route clicked straight over it', async () => {
    A = { x: hill.x - 130, z: hill.z };
    B = { x: hill.x + 130, z: hill.z };
    A.y = await ground(A.x, A.z);
    B.y = await ground(B.x, B.z);
    await look({ ...hill }, 380);
    await page.evaluate(() => globalThis.__3dheat_plan.getState().setKind('m1a2-abrams'));
    await page.getByRole('button', { name: /^Place/ }).first().click();
    await clickAt(A);
    const f = await page.evaluate(() => globalThis.__3dheat_plan.getState().plan.figures.length);
    expect(f === 1, `figures ${f}`);
    await page.getByRole('button', { name: /^Waypoints/ }).first().click();
    await clickAt(A);
    await clickAt(B);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    await shot('1-routing');
    const t0 = Date.now();
    await routingDone();
    return `found in ${((Date.now() - t0) / 1000).toFixed(1)} s`;
  });

  await step('the route goes round the hill, on the ground, and the tank drives on it', async () => {
    const r = await page.evaluate(async () => {
      const s = globalThis.__3dheat_plan.getState();
      const g = await globalThis.__3dheat.modules['tactics/groundPath']();
      const p = g.groundProbe();
      const a = s.plan.arrows[0];
      const line = (a.legs ?? []).flat();
      let worst = 0;
      let through = 0;
      for (let i = 0; i < line.length; i++) {
        const q = line[i];
        const h = p.down(q.x, q.y + 3, q.z, 20);
        if (h) worst = Math.max(worst, Math.abs(h.y - q.y));
        else worst = Math.max(worst, 99);
        if (i && p.hits(line[i - 1].x, line[i - 1].y + 1.1, line[i - 1].z, q.x, q.y + 1.1, q.z)) through++;
      }
      // The tank at moments of playback (as the board places it): its height over the ground under it.
      const ps = await globalThis.__3dheat.modules['tactics/plan']();
      const fid = s.plan.figures[0].id;
      const off = [];
      for (const u of [0.2, 0.4, 0.6, 0.8]) {
        const pose = ps.posesAt(globalThis.__3dheat_plan.getState().plan, 0, u).get(fid);
        if (pose) {
          const h = p.down(pose.x, pose.y + 3, pose.z, 20);
          off.push(h ? Math.abs(h.y - pose.y) : 99);
        }
      }
      return { legs: a.legs?.length ?? 0, points: line.length, worst, through, top: Math.max(...line.map((q) => q.y)), off, lenStraight: Math.hypot(a.points[1].x - a.points[0].x, a.points[1].z - a.points[0].z), len: line.reduce((m, q, i) => (i ? m + Math.hypot(q.x - line[i - 1].x, q.z - line[i - 1].z) : 0), 0) };
    });
    expect(r.legs === 1 && r.points >= 3, `no way found: ${JSON.stringify(r)}`);
    expect(r.through === 0, `${r.through} stretches go through something`);
    expect(r.worst < 1.5, `the route is ${r.worst.toFixed(2)} m off the ground`);
    expect(r.top < hill.y - 5, `the route goes over the hill top (${r.top.toFixed(1)} vs ${hill.y.toFixed(1)})`);
    expect(r.off.every((d) => d < 1.5), `the tank is off the ground: ${r.off.map((d) => d.toFixed(2)).join(', ')}`);
    await shot('2-round-the-hill');
    await look(hill, 420, true);
    await shot('3-round-the-hill-top');
    return `${r.points} points, ${r.len.toFixed(0)} m against ${r.lenStraight.toFixed(0)} m straight; highest ${r.top.toFixed(1)} m (hill ${hill.y.toFixed(1)} m); ≤ ${r.worst.toFixed(2)} m off the ground; tank off the ground ≤ ${Math.max(...r.off).toFixed(2)} m`;
  });

  await step('the tank half way along, seen in 3D', async () => {
    await look({ ...hill }, 300);
    await page.evaluate(() => globalThis.__3dheat_plan.getState().setScrub((globalThis.__3dheat_plan.getState().plan.steps[0].seconds || 4) * 0.5));
    await page.waitForTimeout(1200);
    await shot('4-tank-driving');
    await page.evaluate(() => globalThis.__3dheat_plan.getState().setScrub(null));
  });

  await step('four tanks selected, Wedge, one point clicked: four routes in one move, in a wedge, on the ground', async () => {
    const C = { x: hill.x, z: hill.z - 200 };
    C.y = await ground(C.x, C.z);
    const T = { x: hill.x, z: hill.z + 220 };
    T.y = await ground(T.x, T.z);
    await look({ x: hill.x, y: hill.y, z: hill.z }, 520);
    const ids = await page.evaluate(
      async ([c]) => {
        const st = () => globalThis.__3dheat_plan.getState();
        st().setTool('place');
        st().setKind('m1a2-abrams');
        const out = [];
        for (const [dx, dz] of [
          [-20, 0],
          [0, 0],
          [20, 0],
          [0, 20],
        ]) {
          st().click({ x: c.x + dx, y: c.y, z: c.z + dz }, null);
          out.push(st().selected);
        }
        st().setTool('select');
        st().selectRefs(out, false);
        return out;
      },
      [C],
    );
    const logBefore = await page.evaluate(() => globalThis.__3dheat_plan.getState().log.length);
    await page.getByRole('button', { name: /^Waypoints/ }).first().click();
    await page.getByRole('radio', { name: 'Wedge' }).click();
    await shot('5-formation-options');
    // Begun off every figure, at the group; then the point to go to.
    await clickAt({ x: C.x + 60, y: C.y, z: C.z });
    await clickAt(T);
    await page.waitForTimeout(300);
    await shot('6-wedge-preview');
    await page.keyboard.press('Enter');
    await routingDone();
    const r = await page.evaluate(
      async ([ids, logBefore]) => {
        const s = globalThis.__3dheat_plan.getState();
        const g = await globalThis.__3dheat.modules['tactics/groundPath']();
        const p = g.groundProbe();
        const routes = s.plan.arrows.filter((a) => ids.includes(a.figure));
        let worst = 0;
        for (const a of routes) for (const q of (a.legs ?? []).flat()) {
          const h = p.down(q.x, q.y + 3, q.z, 20);
          worst = Math.max(worst, h ? Math.abs(h.y - q.y) : 99);
        }
        return { n: routes.length, groups: new Set(routes.map((a) => a.group)).size, shape: routes[0]?.formation, ends: routes.map((a) => a.points[a.points.length - 1]), withLegs: routes.filter((a) => a.legs?.length).length, batches: s.log.length - logBefore, worst };
      },
      [ids, logBefore],
    );
    expect(r.n === 4 && r.groups === 1 && r.shape === 'wedge', JSON.stringify(r));
    expect(r.withLegs === 4, `${r.withLegs} of 4 routes on the ground`);
    expect(r.batches === 1, `${r.batches} board actions (one wanted)`);
    expect(r.worst < 1.5, `a route is ${r.worst.toFixed(2)} m off the ground`);
    // A wedge going +z: the lead furthest forward, the others behind it either side.
    const ends = [...r.ends].sort((a, b) => b.z - a.z);
    const lead = ends[0];
    expect(ends.slice(1).every((e) => e.z < lead.z - 1), `not a wedge: ${JSON.stringify(ends)}`);
    expect(ends.slice(1).some((e) => e.x < lead.x - 1) && ends.slice(1).some((e) => e.x > lead.x + 1), `not a wedge: ${JSON.stringify(ends)}`);
    await shot('7-wedge');
    await look(hill, 650, true);
    await shot('8-wedge-top');
    await page.evaluate(() => globalThis.__3dheat_plan.getState().setScrub(globalThis.__3dheat_plan.getState().plan.steps[0].seconds || 4));
    await page.waitForTimeout(1000);
    await shot('9-wedge-arrived');
    await page.evaluate(() => globalThis.__3dheat_plan.getState().setScrub(null));
    return `ends ${ends.map((e) => `(${(e.x - hill.x).toFixed(0)}, ${(e.z - hill.z).toFixed(0)})`).join(' ')}; ≤ ${r.worst.toFixed(2)} m off the ground`;
  });

  await step('the arrows thinner and dashed, from How arrows look', async () => {
    await page.getByText('How arrows look').click();
    await page.evaluate(() => globalThis.__3dheat_plan.getState().setBoardLook({ width: 0.5 }));
    await page.getByRole('radio', { name: 'Dashed' }).click();
    const look = await page.evaluate(() => globalThis.__3dheat_plan.getState().plan.arrowLook);
    expect(look?.dash === true && look.width === 0.5, JSON.stringify(look));
    await page.waitForTimeout(800);
    await shot('10-thin-dashed');
  });

  await step('Show routes: one side hidden, then only the selected units', async () => {
    await page.getByRole('button', { name: 'Show routes' }).or(page.getByText('Show routes', { exact: true })).first().click();
    const teams = await page.evaluate(() => globalThis.__3dheat_plan.getState().plan.teams.map((t) => t.name));
    await page.getByRole('listitem').filter({ hasText: teams[0] }).locator('input').first().uncheck();
    const hidden = await page.evaluate(() => globalThis.__3dheat_plan.getState().routeView.hiddenTeams.length);
    expect(hidden === 1, `hidden teams ${hidden}`);
    await page.waitForTimeout(600);
    await shot('11-team-hidden');
    await page.getByRole('listitem').filter({ hasText: teams[0] }).locator('input').first().check();
  });

  await step('no console errors', async () => {
    expect(!errors.length, errors.slice(0, 5).join(' | '));
  });
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
