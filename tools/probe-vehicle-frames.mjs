/**
 * The Vehicles tab's frames with one match loaded, vehicle after vehicle (docs/vehicle-hits.md, "Speed"): the case
 * the hit analysis' probe (`probe-vehicle-heat.mjs`) does not go through - the match's own data, hits on turrets that
 * turn, the most-hit vehicles one after the other. A list of hits made anew each frame there had the whole heat made
 * each frame: 1.7 s a frame on a War Thunder tank of 394 hits (2026-12-21).
 *
 *   node tools/probe-vehicle-frames.mjs --exe <3dheat-app.exe> [--files <a>[,<b>...]] [--game warthunder|wows|wot]
 *        [--vehicles 4] [--seconds 5] [--out <folder>] [--strict] [--p99 25] [--max 100]
 *
 * Without `--files` one made-up match of each game (or of `--game`): three vehicles, hundreds of hits, most of them on a turret
 * that turns all the while, written as that game's converter does. With them: the recordings given, each loaded on its own
 * (they stay local). Each vehicle is turned on the turntable while the match plays; measured are the page's frames, how
 * often the heat was made while nothing changed, and the longest time the tab's own part of a frame took.
 *
 * `--strict`: exit 1 where the heat was made at all while a vehicle was only looked at, or a frame p99 or max (that of the
 * frames in which the vehicle comes too) is over the limits. Hidden window; hold the GPU lock (agent rules).
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parquetWriteBuffer } from 'hyparquet-writer';
import { loadFiles, openTab, sleep, startApp } from './app-page.mjs';
import { writeContainer } from './container.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const OUT = path.resolve(arg('out', path.join(process.env.TEMP ?? '.', 'probe-vehicle-frames')));
const STRICT = process.argv.includes('--strict');
const SECONDS = Number(arg('seconds', '5'));
const MOST = Number(arg('vehicles', '4'));
const P99 = Number(arg('p99', '25')), MAX = Number(arg('max', '100'));
mkdirSync(OUT, { recursive: true });

/** The made-up matches: each game's vehicles (the most-hit first) and how its converter writes a turret and a hit. */
const DEG = Math.PI / 180;
const GAMES = {
  warthunder: {
    table: ['warthunder-replay', 'War Thunder'],
    vehicles: ['germ_pzkpfw_vi_ausf_h1_tiger', 'us_m4a3_76w_sherman', 'ussr_t_34_85_zis_53'],
    turret: (who, v, t, yaw) => [{ time: t, event: 'position', player: who, Vehicle: v, life: `${who}#1`, kind: 'tank', turretYaw: yaw, gunPitch: 3 }],
    hit: (who, v, victim, p, n) => ({ event: 'shot', player: who, Vehicle: 'ussr_is_2_1944', life: `${who}#1`, other: victim, otherVehicle: v, otherLife: `${victim}#1`, hitOutcome: n % 5 ? 'nonpenetration' : 'penetration', calibre: 88, ammoType: 'APHE', hitLocalX: p[0], hitLocalY: p[1], hitLocalZ: p[2], hitDirX: -p[3], hitDirY: 0, hitDirZ: -p[4] }),
    of: (v) => ({ id: v, name: v, kind: 'tank' }),
  },
  wows: {
    table: ['wows-replay', 'World of Warships'],
    vehicles: ['PASB018_Iowa_1944', 'PJSB006_Fuso_1943', 'PASC020_Des_Moines_1948'],
    // Every turret by its own rows, radians from its rest.
    turret: (who, v, t, yaw) => [0, 1, 2].map((g) => ({ time: t, event: 'turret', player: who, Vehicle: v, kind: 'ship', weapon: 'main_gun', gunId: g, gun: g + 1, turretYaw: (g === 2 ? -1 : 1) * yaw * DEG, turretPitch: 0.1 })),
    hit: (who, v, victim, p, n) => ({ event: 'impact', player: who, Vehicle: 'PASB018_Iowa_1944', other: victim, otherVehicle: v, reason: '96', damageKind: n % 5 ? 'ricochet' : 'penetration', damagePart: 'midship', matchedBy: 'exact', value: 800, calibre: 406, hitLocalX: p[0], hitLocalY: p[1], hitLocalZ: p[2] }),
    of: (v) => ({ id: v, name: v, kind: 'ship' }),
  },
  wot: {
    table: ['wot-replay', 'World of Tanks'],
    vehicles: ['usa:A83_T110E4', 'germany:G04_PzVI_Tiger_I', 'ussr:R04_T-34'],
    turret: (who, v, t, yaw) => [{ time: t, event: 'position', player: who, Vehicle: v, turretYaw: yaw * DEG, gunStep: 30 }],
    // A point in the box of one of the tank's parts (hull 1, turret 2), 0 to 1 each way.
    hit: (who, v, victim, p, n) => ({ event: 'struck', player: victim, Vehicle: v, other: who, hitComponent: n % 4 ? 2 : 1, hitU: (n * 0.37) % 1, hitV: (n * 0.61) % 1, hitW: 0.9, hitExitU: 0.5, hitExitV: 0.5, hitExitW: 0.2 }),
    of: (v) => ({ id: v, name: v, kind: 'tank' }),
  },
};

/** Points on a vehicle's turret at rest (its turret plates, else the upper half of the figure) and its pivot, from the page. */
const turretOf = (page, vehicle) =>
  page.evaluate(async (v) => {
    const M = globalThis.__3dheat.modules;
    const scene = await M['vehicle/scene'](), plates = await M['vehicle/plates'](), fp = await M['figures/figurepack']();
    for (let k = 0; fp.modelPackIndexStamp() === 0 && k < 100; k++) await new Promise((r) => setTimeout(r, 100));
    const figure = scene.figureOfVehicle(v);
    if (fp.packFigurePending(figure)) await Promise.race([fp.loadPackFigures([figure]).catch(() => null), new Promise((r) => setTimeout(r, 30_000))]);
    // Its triangles too: the page keeps a pack's model without them.
    await Promise.race([fp.loadWholeFigure?.(figure)?.catch(() => null), new Promise((r) => setTimeout(r, 30_000))]);
    let list, t;
    for (let k = 0; k < 400; k++) {
      list = plates.platesOf(figure);
      t = scene.templateOfFigure(figure);
      if (list !== undefined && t) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const pivot = t.joints?.find((j) => j.kind === 'yaw' && j.parent < 0)?.pivot ?? [0, 0, 0];
    const points = [];
    for (const p of list ?? []) if (p.part === 'turret') for (let i = 0; i + 8 < p.tris.length; i += 9) points.push([0, 1, 2].map((c) => (p.tris[i + c] + p.tris[i + 3 + c] + p.tris[i + 6 + c]) / 3));
    const plated = points.length > 0;
    const m = plated ? null : new scene.VehicleScene().mesh(figure);
    if (m) for (let i = 0; i < m.count; i += 7) if (m.pos[i * 3 + 1] > (m.min[1] + m.max[1]) / 2) points.push([0, 1, 2].map((c) => m.pos[i * 3 + c]));
    return { figure, pivot: [...pivot], plated, points: points.filter((_, i) => i % Math.max(1, Math.floor(points.length / 2000)) === 0) };
  }, vehicle);

/** One made-up match of `game`: 900 hits, half on the first vehicle, its turret turning 9 degrees a second. */
async function made(page, game) {
  const g = GAMES[game], rows = [], parts = [];
  for (const v of g.vehicles) parts.push(await turretOf(page, g.of(v)));
  let seed = 11;
  const R = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const place = (k, t) => ({ x: k * 60 + t * 0.2, y: 0, z: k * 25 });
  for (let t = 0; t <= 300; t++) {
    g.vehicles.forEach((v, k) => rows.push(...g.turret(`target${k}`, v, t, ((t * 9 + 180) % 360) - 180).map((r) => ({ ...place(k, t), ...r }))));
    rows.push({ time: t, event: 'position', player: 'gunner', Vehicle: g.vehicles[0], x: 900, y: 0, z: 0 });
    for (let n = 0; n < 3; n++) {
      const k = R() < 0.5 ? 0 : R() < 0.6 ? 1 : 2, a = t * 9 * DEG, { points, pivot, plated } = parts[k];
      const q = points[Math.floor(R() * points.length)], dx = q[0] - pivot[0], dz = q[2] - pivot[2], turn = plated ? a : 0;
      const c = Math.cos(turn), s = Math.sin(turn), l = Math.hypot(dx, dz) || 1;
      rows.push({ x: 900, y: 0, z: 0, ...g.hit('gunner', g.vehicles[k], `target${k}`, [pivot[0] + dx * c - dz * s, q[1], pivot[2] + dx * s + dz * c, (dx * c - dz * s) / l, (dx * s + dz * c) / l], t * 3 + n), time: t });
    }
  }
  // Every row says whose it is and of which match, as a converter's do.
  for (const r of rows) Object.assign(r, { team: r.player === 'gunner' ? '2' : '1', match: `made_${game}` });
  const names = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const columnData = names.map((name) => ({ name, type: name === 'time' ? 'DOUBLE' : rows.some((r) => typeof r[name] === 'string') ? 'STRING' : 'FLOAT', data: rows.map((r) => r[name] ?? null) }));
  const stem = `made_${game}`, table = path.join(OUT, `${stem}.parquet`), file = path.join(OUT, `${stem}.3dheat`);
  // What a converter writes into its table: which column is what, and those that go along.
  const [kind, title] = g.table;
  const roles = { x: 'x', y: 'y', z: 'z', time: 'time', timeUnit: 'seconds', personId: 'player', teamId: 'team', sessionId: 'match' };
  const about = { version: 1, kind, game: title, axes: { up: 'y', flipX: false, flipY: false, flipZ: true, scale: 1 }, columns: { ...roles, extra: names.filter((n) => !'x y z time'.split(' ').includes(n)) } };
  writeFileSync(table, Buffer.from(parquetWriteBuffer({ columnData, kvMetadata: [{ key: 'heat3d', value: JSON.stringify(about) }] })));
  rmSync(file, { force: true });
  await writeContainer(file, [{ file: table, role: 'table' }], { game, match: stem, map: 'test_map', mode: 'test', started: '2026-11-01T12:00:00Z', converter: { name: 'probe', version: '0.3.0' } });
  console.log(`${game}: made up, hits on ${parts.map((p) => `${p.figure}${p.plated ? ' (turret plates)' : ''}`).join(', ')}`);
  return file;
}

let failed = 0;
const say = (ok, line) => {
  if (!ok && STRICT) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`);
};
const app = await startApp({ exe: arg('exe', ''), out: OUT, port: Number(arg('port', '5391')), onError: (e) => console.log(`page error: ${e}`) });
const { page } = app;
try {
  // Files that belong together (a table and its sidecars) are joined by a +.
  const sets = arg('files', '') ? arg('files', '').split(',').map((s) => s.split('+')) : [];
  if (!sets.length) for (const game of arg('game', Object.keys(GAMES).join(',')).split(',')) sets.push([await made(page, game)]);
  for (const files of sets) {
    const l = await loadFiles(page, files);
    await page.evaluate(() => {
      const st = globalThis.__3dheat.useStore, d = st.getState().dataset;
      st.getState().seek((d.timeRange[0] + d.timeRange[1]) / 2);
      st.getState().patchTimeline({ playing: true, speed: 1 });
    });
    await openTab(page, 'vehicle');
    const list = await page.evaluate(async (most) => {
      const H = await globalThis.__3dheat.modules['vehicle/hits'](), d = globalThis.__3dheat.useStore.getState().dataset;
      for (let k = 0; H.hitsReady && !H.hitsReady(d) && k < 600; k++) await new Promise((r) => setTimeout(r, 100));
      let set = H.hitsOf(d);
      for (let k = 0; !set.vehicles.size && k < 100; k++, set = H.hitsOf(d)) await new Promise((r) => setTimeout(r, 100));
      // Every frame's own part for the tab, timed; the heat, counted when it is made.
      const e = globalThis.__3dheat_engine, stage = e.vehicleStage;
      const probe = (globalThis.__vf = { made: 0, own: 0, last: null });
      if (!stage.__probed) {
        const build = stage.build.bind(stage);
        stage.__probed = true;
        stage.build = (...a) => {
          const t = performance.now(), out = build(...a), p = globalThis.__vf;
          p.own = Math.max(p.own, performance.now() - t);
          if (stage.scene.result !== p.last) (p.made++, (p.last = stage.scene.result));
          return out;
        };
      }
      probe.last = stage.scene.result;
      return [...set.vehicles.values()].sort((a, b) => b.hits - a.hits).slice(0, most).map((v) => ({ id: v.id, name: v.name, hits: v.hits }));
    }, MOST);
    console.log(`${files.length} file(s), loaded in ${l.seconds.toFixed(1)} s, ${list.length} vehicles`);
    if (!list.length) say(false, 'no hits in the match');
    for (const v of list) {
      const f = await page.evaluate(
        async ([id, secs]) => {
          const V = (await globalThis.__3dheat.modules['state/vehicleStore']()).useVehicleStore;
          V.getState().patch({ vehicle: id, turntable: true, spin: 20 });
          const e = globalThis.__3dheat_engine, p = globalThis.__vf;
          const frame = () => new Promise((r) => requestAnimationFrame(() => (e.invalidate?.(1), r())));
          // The vehicle is in: its model, its plates and its heat are there, and nothing was made for 3 s (12 s at most); a
          // game's own model comes from its pack, and the page's own figure stands in until then.
          const t0 = performance.now();
          p.own = 0;
          let held = 0;
          for (let still = t0, made = -1, last = t0; performance.now() - t0 < 12_000 && (performance.now() - still < 3000 || (!e.vehicleStage.figure?.includes('@') && performance.now() - t0 < 6000)); last = performance.now()) {
            await frame();
            held = Math.max(held, performance.now() - last);
            if (p.made !== made) ((made = p.made), (still = performance.now()));
          }
          const settle = performance.now() - t0, making = [held, p.own];
          Object.assign(p, { made: 0, own: 0 });
          const dts = [];
          for (let last = performance.now(), until = last + secs * 1000; last < until; ) {
            await frame();
            const now = performance.now();
            dts.push(now - last);
            last = now;
          }
          const s = dts.slice().sort((a, b) => a - b), stage = e.vehicleStage;
          return { p50: s[s.length >> 1], p99: s[Math.min(s.length - 1, Math.floor(s.length * 0.99))], max: s[s.length - 1], n: s.length, made: p.made, own: p.own, making, settle, marks: stage.scene.result?.marks.length ?? 0, turned: stage.atRest?.size ?? 0, figure: stage.figure };
        },
        [v.id, SECONDS],
      );
      say(f.made === 0 && f.p99 <= P99 && f.max <= MAX && f.making[0] <= MAX, `${v.name || v.id}: ${v.hits} hits (${f.marks} on ${f.figure}, ${f.turned} on a turned turret): ${(f.n / SECONDS).toFixed(1)} fps, frames ${f.p50.toFixed(1)}/${f.p99.toFixed(1)}/${f.max.toFixed(1)} ms; heat made ${f.made} times in ${f.n} frames, the tab's part of a frame up to ${f.own.toFixed(1)} ms; there after ${(f.settle / 1000).toFixed(1)} s, the longest frame meanwhile ${f.making[0].toFixed(0)} ms, ${f.making[1].toFixed(0)} of it the tab's`);
    }
    await page.screenshot({ path: path.join(OUT, `${path.basename(files[0])}.png`) }).catch(() => {});
    await openTab(page, 'heat');
    await page.evaluate(() => globalThis.__3dheat.useStore.getState().setDataset(null));
    await sleep(1000);
  }
} catch (e) {
  failed++;
  console.log(`FAIL ${String(e?.stack ?? e).slice(0, 900)}`);
} finally {
  await app.close();
}
process.exit(failed ? 1 : 0);
