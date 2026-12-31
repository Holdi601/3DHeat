/**
 * Real recordings on the World map, each loaded as a user does:
 *
 *   node tools/probe-globe-recording.mjs <dist> <outDir> <recording...>
 *
 * For every file (a Tacview or DCS recording with places on the earth) checks
 * (exit 1 on a failure):
 *   - the map comes back with the units, the view over them;
 *   - aircraft that stand are on the ground, vehicles too, nothing is under it;
 *   - what moves moves as fast as it says;
 *   - frames while it plays and the view turns, near a busy place, and what the
 *     page holds in memory.
 * Writes pictures and `result-<n>.json` to outDir: both show the recording, so
 * they stay on this machine. Ground tiles come from the public servers.
 *
 * Needs the graphics card, with nothing else on it.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { browserPeakGb } from './browser-guard.mjs';
import { pct, probe } from './globe-probe-lib.mjs';

const [dist, out, ...files] = process.argv.slice(2);
if (!files.length) throw new Error('usage: probe-globe-recording.mjs <dist> <outDir> <recording...>');
const LIMITS = { workP99: 14, gapP99: 40 };
const AIR = new Set([1, 2]);
const GROUND = new Set([6, 7]);

await probe('globe-recording', { dist, out }, async ({ page, check, shot, settle, cam, drop, browser }) => {
  const g = (fn, arg) => page.evaluate(`(${fn})(globalThis.__globeCamera, ${JSON.stringify(arg)})`);
  const slide = (s) =>
    page.evaluate((v) => {
      const e = document.querySelector('.globe-play input[type=range]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, v);
      e.dispatchEvent(new Event('input', { bubbles: true }));
    }, String(s));
  const range = () => page.evaluate(() => ['min', 'max'].map((k) => Number(document.querySelector('.globe-play input[type=range]')[k])));

  // What the browser holds, as it grows: said also when a page dies of it.
  let told = 1;
  const memory = setInterval(() => {
    const gb = browserPeakGb(browser);
    if (gb < told + 1) return;
    told = gb;
    console.log(`     memory: the browser at ${gb.toFixed(1)} GB`);
  }, 2000);
  memory.unref();

  for (const [n, file] of files.entries()) {
    const r = { n };
    if (n) await page.click('[data-usage="ws:globe"]').catch(() => undefined);
    const before = await g((c) => c.units().units);
    const t0 = Date.now();
    await drop(file);
    const go = page.getByTestId('load-card-go');
    await go.waitFor({ timeout: 90_000 }).catch(() => undefined);
    await shot(`${n}-0-card`);
    const t1 = Date.now();
    if (await go.count()) await go.click();
    const name = file.split(/[\\/]/).pop().replace(/\.[^.]*$/, '').slice(0, 24);
    const back = await page
      .waitForFunction((was) => (globalThis.__globeCamera?.units().units ?? 0) > 0 && (was === 0 || globalThis.__globeCamera.units().units !== was), before, { timeout: 240_000 })
      .then(() => true, () => false);
    r.loadS = (Date.now() - t1) / 1000;
    r.cardS = (t1 - t0) / 1000;
    check(back, `${n}: ${name}... is on the World map ${r.loadS.toFixed(1)} s after Load`);
    if (!back) {
      await shot(`${n}-no`);
      continue;
    }
    await settle(60_000);
    const settled = await page.waitForFunction(() => globalThis.__globeCamera.units().trailBytes > 0, null, { timeout: 60_000 }).then(() => true, () => false);
    r.trailsS = (Date.now() - t1) / 1000;
    r.stats = await g((c) => c.units());
    check(settled, `its trails are made after ${r.trailsS.toFixed(1)} s (${(r.stats.trailBytes / 2 ** 20).toFixed(0)} MB)`);
    await shot(`${n}-1-over`);
    const c0 = await cam();
    const first = await g((c) => c.unitsNow());
    const mid = [pct(first.map((u) => u.at[0]), 50), pct(first.map((u) => u.at[1]), 50)];
    check(Math.abs(c0.lat - mid[0]) < 5 && Math.abs(c0.lon - mid[1]) < 6, `the view is over it (${c0.lat.toFixed(1)}, ${c0.lon.toFixed(1)})`);

    // Heights and speeds at moments through the recording. The ground is as fine as the view asks for: looked at from near by.
    const [from, to] = await range();
    const bad = { air: [], ground: [], under: [], speed: [] };
    const seen = { air: 0, ground: 0, all: 0, moving: 0 };
    let parked = null;
    for (const share of [0.02, 0.25, 0.5, 0.75, 0.97]) {
      const at = from + (to - from) * share;
      await slide(at);
      await page.waitForTimeout(400);
      const list = (await g((c) => c.unitsNow())).filter((u) => u.at[0] === u.at[0]);
      // Where most stand: that is where to look closely.
      const still = list.filter((u) => (AIR.has(u.domain) ? u.speed < 0.5 && u.over !== null && u.over < 60 : GROUND.has(u.domain) && u.speed < 0.5));
      const cells = new Map();
      for (const u of still) {
        const k = `${Math.round(u.at[0] * 60)},${Math.round(u.at[1] * 60)}`;
        cells.set(k, [...(cells.get(k) ?? []), u]);
      }
      const busy = [...cells.values()].sort((a, b) => b.filter((u) => AIR.has(u.domain)).length * 5 + b.length - a.filter((u) => AIR.has(u.domain)).length * 5 - a.length)[0];
      if (busy) {
        const c = busy.find((u) => AIR.has(u.domain)) ?? busy[0];
        if (AIR.has(c.domain)) parked = { ...c, clock: at };
        await g((q, v) => q.set({ lat: v[0], lon: v[1], range: 2500, tilt: 0.9 }), c.at);
        await settle(45_000);
        await page.waitForTimeout(1200);
        const near = (await g((q) => q.unitsNow())).filter((u) => Math.abs(u.at[0] - c.at[0]) < 0.015 && Math.abs(u.at[1] - c.at[1]) < 0.02 && u.over !== null);
        for (const u of near) {
          seen.all++;
          const say = `${u.name} ${u.over.toFixed(1)} m over the ground at ${Math.round(at)} s`;
          if (AIR.has(u.domain) && u.speed < 0.5 && u.over < 60) {
            seen.air++;
            if (u.over > 6 || u.over < 0.7) bad.air.push(say);
          }
          if (u.domain === 6) {
            seen.ground++;
            if (Math.abs(u.over) > 0.5) bad.ground.push(say);
          }
          if (u.over < -0.6 && u.domain !== 8 && u.domain !== 9) bad.under.push(say);
        }
        await shot(`${n}-2-busy-${Math.round(share * 100)}`);
      }
      // As fast as it says: a moment further on (the slider's steps are longer in a long recording).
      const t0 = await g((c) => c.units().clock);
      const a = new Map((await g((c) => c.unitsNow())).map((u) => [u.person, u]));
      await slide(at + Math.max(0.5, (to - from) / 9000));
      await page.waitForTimeout(300);
      const dt = (await g((c) => c.units().clock)) - t0;
      for (const u of await g((c) => c.unitsNow())) {
        const w = a.get(u.person);
        if (!w || !AIR.has(u.domain) || !(w.speed > 20)) continue;
        seen.moving++;
        const m = Math.hypot((u.at[0] - w.at[0]) * 111_132, (u.at[1] - w.at[1]) * 111_320 * Math.cos((u.at[0] * Math.PI) / 180), u.at[2] - w.at[2]) / dt;
        if (Math.abs(m - w.speed) > 0.25 * w.speed + 5) bad.speed.push(`${u.name} ${m.toFixed(0)} m/s for ${w.speed.toFixed(0)}`);
      }
    }
    r.seen = seen;
    r.bad = bad;
    const few = (l, of) => l.length <= Math.max(0, Math.floor(of * 0.02));
    const some = (l) => (l.length ? `: ${l.slice(0, 5).join('; ')}` : '');
    check(few(bad.air, seen.air), `${seen.air} aircraft standing: on the ground but ${bad.air.length}${some(bad.air)}`);
    check(few(bad.ground, seen.ground), `${seen.ground} vehicles: on the ground but ${bad.ground.length}${some(bad.ground)}`);
    check(few(bad.under, seen.all), `${seen.all} units looked at closely, ${bad.under.length} under the ground${some(bad.under)}`);
    check(few(bad.speed, seen.moving), `${seen.moving} aircraft under way: as fast as they say but ${bad.speed.length}${some(bad.speed)}`);
    if (parked) {
      await slide(parked.clock);
      await page.waitForTimeout(300);
      await g((q, v) => q.set({ lat: v[0], lon: v[1], range: 70, tilt: 1.25, heading: 0.8 }), parked.at);
      await settle(45_000);
      await page.waitForTimeout(900);
      await shot(`${n}-3-parked`);
    }

    // Frames: playing, the view turning over the middle of it.
    for (const [what, v] of [['near', { range: 6000, tilt: 1.1 }], ['whole', { range: 400_000, tilt: 0.6 }]]) {
      await slide(from + (to - from) * 0.5);
      const at = parked?.at ?? mid;
      await g((q, a) => q.set({ lat: a[0], lon: a[1], ...a[2] }), [at[0], at[1], v]);
      await settle(45_000);
      const play = await page.evaluate(async () => {
        document.querySelector('[data-usage="globe:unitsPlay"]').click();
        const c = globalThis.__globeCamera;
        const log = globalThis.__globeFrames;
        await new Promise((q) => setTimeout(q, 3000));
        log.work.length = 0;
        log.gap.length = 0;
        await new Promise((done) => {
          let i = 0;
          const step = () => {
            c.set({ heading: (i / 600) * Math.PI * 2 });
            if (++i < 600) requestAnimationFrame(step);
            else done();
          };
          requestAnimationFrame(step);
        });
        document.querySelector('[data-usage="globe:unitsPlay"]').click();
        return { work: [...log.work], gap: log.gap.slice(1), units: c.units() };
      });
      const f = { workP50: pct(play.work, 50), workP99: pct(play.work, 99), workMax: Math.max(...play.work), gapP99: pct(play.gap, 99), gapMax: Math.max(...play.gap), units: play.units.units, points: play.units.trailPoints };
      r[what] = f;
      check(f.workP99 < LIMITS.workP99 && f.gapP99 < LIMITS.gapP99, `${what}, ${f.units} units: work of a frame ${f.workP50.toFixed(1)} ms, p99 ${f.workP99.toFixed(1)}, most ${f.workMax.toFixed(1)}; between frames p99 ${f.gapP99.toFixed(1)}, most ${f.gapMax.toFixed(1)}`);
      await shot(`${n}-4-${what}`);
    }
    r.browserGb = browserPeakGb(browser);
    r.pageGb = await page.evaluate(() => (performance.memory?.usedJSHeapSize ?? 0) / 2 ** 30);
    console.log(`     memory: the browser at most ${r.browserGb.toFixed(1)} GB so far, the page's own ${r.pageGb.toFixed(2)} GB`);
    writeFileSync(join(out, `result-${n}.json`), JSON.stringify(r, null, 1));
  }
});
