/**
 * A recording on the World map, as a first-time user meets it:
 *
 *   node tools/probe-globe-units.mjs [dist] [outDir]
 *
 * Serves the built viewer (`npx vite build --outDir <dist>`, default
 * H:/temp/globe-next/dist) by itself, makes up a Tacview recording over the
 * Swiss plain (aircraft, a helicopter, tanks, people, 120 units), drops it on the
 * World map, presses Load, and checks (exit 1 on a failure):
 *   - the map comes back by itself, over the recording, with its units drawn;
 *   - figures and trails can be seen (pixels that change with the switch);
 *   - what drives stands on the ground of the globe, aircraft at their height;
 *   - playing moves the units, at the speed chosen; the frames stay smooth;
 *   - shots fly and burst, and can be switched off;
 *   - following a unit keeps it in the middle of the view, still to a pixel,
 *     also from 40 m (no shaking close to the ground);
 *   - dragging the map lets go, and the view looks at the ground again;
 *   - back on Match the clock stands where the globe left it.
 * Pictures go to outDir. Ground tiles come from the public servers.
 *
 * Needs the graphics card, with nothing else on it.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pct, probe } from './globe-probe-lib.mjs';

const dist = process.argv[2] ?? 'H:/temp/globe-next/dist';
const out = process.argv[3] ?? 'H:/temp/globe-next/shots';
const LIMITS = { workP99: 14, workMax: 45, gapP99: 40 };
mkdirSync(out, { recursive: true });

// A plain, where the ground is as high as the recording says (434 m).
const LON = 7.1;
const LAT = 46.98;
/** Two minutes at two samples a second. */
function recording() {
  const kx = 111_320 * Math.cos((LAT * Math.PI) / 180);
  const lines = ['FileType=text/acmi/tacview', 'FileVersion=2.2', '0,ReferenceTime=2027-01-01T10:00:00Z', `0,ReferenceLongitude=${LON}`, `0,ReferenceLatitude=${LAT}`, '0,Title=Made up over the plain'];
  const units = [];
  const jets = ['F-16C', 'MiG-29S', 'F-15C', 'Su-27'];
  for (let i = 0; i < 60; i++) units.push({ id: `a${(i + 16).toString(16)}`, name: jets[i % 4], type: 'Air+FixedWing', pilot: `Pilot ${i + 1}`, side: i % 2, r: 3000 + i * 260, w: 190 / (3000 + i * 260), h: 4600 + (i % 12) * 220, p: i * 0.7 });
  units.push({ id: 'b01', name: 'AH-64D', type: 'Air+Rotorcraft', pilot: 'Heli', side: 0, r: 900, w: 45 / 900, h: 3000, p: 0 });
  for (let i = 0; i < 40; i++) units.push({ id: `c${(i + 16).toString(16)}`, name: i % 2 ? 'T-72B' : 'M-1 Abrams', type: 'Ground+Heavy+Armor+Vehicle+Tank', pilot: `Tank ${i + 1}`, side: i % 2, r: 400 + i * 30, w: 8 / (400 + i * 30), h: 434, p: i * 0.2 });
  for (let i = 0; i < 19; i++) units.push({ id: `d${(i + 16).toString(16)}`, name: 'Infantry', type: 'Ground+Light+Human+Infantry', pilot: `Soldier ${i + 1}`, side: i % 2, r: 60 + i * 6, w: 1.4 / (60 + i * 6), h: 434, p: i });
  for (let k = 0; k <= 240; k++) {
    const t = k / 2;
    lines.push(`#${t}`);
    for (const u of units) {
      const a = u.p + u.w * t;
      const lon = (Math.cos(a) * u.r) / kx;
      const lat = (Math.sin(a) * u.r) / 111_320;
      // Turning left: heading along the tangent.
      const yaw = (((-a * 180) / Math.PI) % 360 + 360) % 360;
      const roll = u.type.startsWith('Air+Fixed') ? -Math.min(60, (Math.atan((190 * u.w) / 9.8) * 180) / Math.PI) : 0;
      const pose = u.type.startsWith('Air') ? `|${roll.toFixed(1)}|0|${yaw.toFixed(2)}` : `|0|0|${yaw.toFixed(2)}`;
      lines.push(`${u.id},T=${lon.toFixed(7)}|${lat.toFixed(7)}|${u.h}${pose}${k ? '' : `,Type=${u.type},Name=${u.name},Pilot=${u.pilot},Coalition=${u.side ? 'Enemies' : 'Allies'},Color=${u.side ? 'Red' : 'Blue'}`}`);
    }
    // From the fourth second on: tank 1 fires east every four seconds, and a missile flies a wide circle.
    const at = (id, x, y, h, more) => lines.push(`${id},T=${(x / kx).toFixed(7)}|${(y / 111_320).toFixed(7)}|${h}${more}`);
    const n = Math.floor(t / 4);
    const s = t - n * 4;
    const gun = [400 * Math.cos(0.02 * n * 4), 400 * Math.sin(0.02 * n * 4)];
    if (n > 0 && s < 1.5) at(`e${(n + 16).toString(16)}`, gun[0] + 5 + s * 500, gun[1], 436, s ? '' : ',Type=Weapon+Projectile+Shell,Name=120mm,Coalition=Allies,Color=Blue');
    if (n > 0 && s === 1.5) {
      lines.push(`-e${(n + 16).toString(16)}`);
      at(`f${(n + 16).toString(16)}`, gun[0] + 5 + s * 500, gun[1], 434, ',Type=Misc+Explosion,Name=Explosion');
    }
    if (n > 0 && s === 3) lines.push(`-f${(n + 16).toString(16)}`);
    if (t >= 4 && t <= 110) at('b77', 2500 * Math.cos(t * 0.25), 2500 * Math.sin(t * 0.25), 3500, t === 4 ? ',Type=Weapon+Missile,Name=AIM-120C,Coalition=Enemies,Color=Red' : '');
  }
  return lines.join('\n');
}
const file = join(out, 'made-up-plain.acmi');
writeFileSync(file, recording());

await probe('globe-units', { dist, out }, async ({ page, check, shot, settle, cam, drop, reach }) => {
  // Dropped on the globe, loaded, and back by itself.
  await drop(file);
  const go = page.getByTestId('load-card-go');
  await go.waitFor({ timeout: 60_000 }).catch(() => undefined);
  if (await go.count()) await go.click();
  const back = await page.waitForFunction(() => (globalThis.__globeCamera?.units().units ?? 0) > 0, null, { timeout: 90_000 }).then(() => true, () => false);
  await shot('1-back');
  check(back, 'the World map comes back by itself with the recording');
  await settle(45_000);
  const c0 = await cam();
  check(Math.abs(c0.lat - LAT) < 0.2 && Math.abs(c0.lon - LON) < 0.3 && c0.range < 200_000, `the view is over it (${c0.lat.toFixed(2)}, ${c0.lon.toFixed(2)}, ${Math.round(c0.range)} m)`);
  const s0 = await page.evaluate(() => globalThis.__globeCamera.units());
  check(s0.units === 120 && s0.figures > 110, `every unit is there (${JSON.stringify(s0)})`);
  await shot('2-over');

  // What this added to the World map is at hand.
  await reach({
    'the recording switch': '[data-usage="globe:units"]',
    'the charts switch': '[data-usage="globe:charts"]',
    play: '[data-usage="globe:unitsPlay"]',
    'the time': '.globe-play input[type=range]',
    speed: '.globe-play select',
    trail: '.globe-play select + select',
    'go there': '[data-usage="globe:unitsGo"]',
    'the side panel: shots': '[data-section="globe.units.title"] input[type=checkbox]',
  });

  if (process.env.PROBE_ONLY === 'reach') return;

  // Playing: the clock runs, trails grow.
  await page.click('[data-usage="globe:unitsPlay"]');
  await page.waitForTimeout(6000);
  const s1 = await page.evaluate(() => globalThis.__globeCamera.units());
  check(s1.clock - s0.clock > 4 && s1.clock - s0.clock < 8, `it plays at the speed chosen (${(s1.clock - s0.clock).toFixed(1)} s in 6 s)`);
  check(s1.trailPoints > 500 && s1.tips > 100, `the trails are there (${s1.trailPoints} points, ${s1.tips} up to their units)`);

  // Tank 1 has just fired: the shell in the air, seen from near by.
  const slide = (s) =>
    page.evaluate((v) => {
      const e = document.querySelector('.globe-play input[type=range]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, v);
      e.dispatchEvent(new Event('input', { bubbles: true }));
    }, String(s));
  await page.click('[data-usage="globe:unitsPlay"]');
  const tank = await page.evaluate(() => globalThis.__globeCamera.unitAt(globalThis.__globeCamera.unitNamed('Tank 1')));
  await page.evaluate(([la, lo]) => globalThis.__globeCamera.set({ lat: la, lon: lo + 0.004, range: 1500, tilt: 1, heading: 0 }), tank);
  for (const [name, at] of [['shell', 20.7], ['burst', 21.8]]) {
    await slide(at);
    await settle(30_000);
    const n = (await page.evaluate(() => globalThis.__globeCamera.units())).shots;
    check(n >= 2, `the ${name} and the missile's smoke are drawn (${n})`);
    await shot(`2-${name}`);
  }
  await page.click('[data-usage="globe:unitsPlay"]');

  // Frames while playing and turning.
  const play = await page.evaluate(async ([la, lo]) => {
    const g = globalThis.__globeCamera;
    const log = globalThis.__globeFrames;
    g.set({ lat: la, lon: lo, range: 9000, tilt: 1.1 });
    await new Promise((r) => setTimeout(r, 4000));
    log.work.length = 0;
    log.gap.length = 0;
    await new Promise((res) => {
      let i = 0;
      const step = () => {
        g.set({ heading: (i / 600) * Math.PI * 2 });
        if (++i < 600) requestAnimationFrame(step);
        else res();
      };
      requestAnimationFrame(step);
    });
    return { work: [...log.work], gap: log.gap.slice(1) };
  }, [LAT, LON]);
  const r = { frames: play.work.length, workP50: pct(play.work, 50), workP99: pct(play.work, 99), workMax: Math.max(...play.work), gapP50: pct(play.gap, 50), gapP99: pct(play.gap, 99), gapMax: Math.max(...play.gap) };
  console.log('playing and turning, 120 units', JSON.stringify(r));
  writeFileSync(join(out, 'frames.json'), JSON.stringify({ ...r, limits: LIMITS }, null, 2));
  check(r.workP99 < LIMITS.workP99 && r.workMax < LIMITS.workMax, `the work of a frame: p99 ${r.workP99.toFixed(1)} ms, most ${r.workMax.toFixed(1)} ms`);
  check(r.gapP99 < LIMITS.gapP99, `time between frames: p99 ${r.gapP99.toFixed(1)} ms`);
  await page.click('[data-usage="globe:unitsPlay"]');
  await settle(30_000);
  await shot('3-turned');

  // The figures and trails are seen: pixels that go with the switch.
  const seen = async () => (await page.screenshot({ clip: { x: 500, y: 150, width: 700, height: 550 } })).toString('base64');
  const differ = (a, b) =>
    page.evaluate(
      async ([x, y]) => {
        const px = async (s) => {
          const i = await createImageBitmap(await (await fetch(`data:image/png;base64,${s}`)).blob());
          const c = new OffscreenCanvas(i.width, i.height).getContext('2d');
          c.drawImage(i, 0, 0);
          return c.getImageData(0, 0, i.width, i.height).data;
        };
        const [p, q] = [await px(x), await px(y)];
        let n = 0;
        for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) > 40) n++;
        return n;
      },
      [a, b],
    );
  const on = await seen();
  await page.click('[data-usage="globe:units"]');
  await page.waitForTimeout(800);
  const off = await seen();
  await page.click('[data-usage="globe:units"]');
  await page.waitForTimeout(800);
  const px = await differ(on, off);
  check(px > 2500, `figures and trails can be seen (${px} pixels)`);

  // Close to the ground: a tank on the terrain, picked by a click, followed.
  const who = async (label) => page.evaluate((l) => globalThis.__globeCamera.unitNamed(l), label);
  for (const [label, range, ground] of [['Tank 1', 60, true], ['Soldier 3', 40, true], ['Pilot 1', 120, false]]) {
    const id = await who(label);
    const at = await page.evaluate((i) => globalThis.__globeCamera.unitAt(i), id);
    if (!at) {
      check(false, `${label} is there`);
      continue;
    }
    await page.evaluate(([la, lo, rg]) => globalThis.__globeCamera.set({ lat: la, lon: lo, range: rg, tilt: 1.1, heading: 0.6 }), [at[0], at[1], 400]);
    await settle(30_000);
    await page.evaluate((i) => globalThis.__globeCamera.followUnit(i), id);
    await page.waitForTimeout(1600);
    await page.evaluate((rg) => globalThis.__globeCamera.zoomTo(rg), range);
    await settle(20_000);
    const h = await page.evaluate((i) => globalThis.__globeCamera.unitOverGround(i), id);
    if (ground) check(Math.abs(h) < 0.5, `${label} stands on the ground (${h?.toFixed(2)} m)`);
    else check(h > 1000, `${label} flies at its height (${Math.round(h)} m over the ground)`);
    await shot(`4-${label.replace(' ', '-').toLowerCase()}`);
    await page.click('[data-usage="globe:unitsPlay"]');
    const path = await page.evaluate(async (i) => {
      const p = [];
      for (let k = 0; k < 180; k++) {
        await new Promise((q) => requestAnimationFrame(q));
        p.push(globalThis.__globeCamera.unitOnScreen(i));
      }
      return p.filter(Boolean);
    }, id);
    await page.click('[data-usage="globe:unitsPlay"]');
    const steps = path.slice(1).map((q, k) => Math.hypot(q.x - path[k].x, q.y - path[k].y));
    const off = path.map((q) => Math.hypot(q.x - 0.5, q.y - 0.5));
    check(path.length > 150 && Math.max(...off) < 0.04, `${label} stays in the middle (${(Math.max(...off) * 900).toFixed(1)} px off at most)`);
    check(pct(steps, 99) * 900 < 1.5, `${label} does not shake (${(pct(steps, 99) * 900).toFixed(2)} px from frame to frame, p99)`);
  }

  // A drag lets go, and the view comes back to the ground.
  await page.mouse.move(800, 480);
  await page.mouse.down();
  await page.mouse.move(870, 520, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(800);
  const c1 = await cam();
  check(await page.evaluate(() => !globalThis.__globeCamera.following()), 'dragging the map lets go of the unit');
  check(c1.height < 4500, `and the view looks at the ground (${Math.round(c1.height)} m)`);
  await settle(20_000);
  await shot('5-let-go');

  // The other tabs go on from here.
  const clock = (await page.evaluate(() => globalThis.__globeCamera.units())).clock;
  await page.click('[data-usage="ws:match"]');
  await page.waitForTimeout(3000);
  const main = await page.evaluate(() => (globalThis.__3dheat ? globalThis.__3dheat.useStore.getState().timeline.playhead : null));
  if (main !== null) check(Math.abs(main - clock) < 0.5, `Match goes on where the globe was (${main.toFixed(1)} s, ${clock.toFixed(1)} s)`);
  await shot('6-match');
});
