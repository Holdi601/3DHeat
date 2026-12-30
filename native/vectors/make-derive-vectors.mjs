/**
 * Test vectors for the columns a load adds, worked out by the core (`native/vectors/derive`,
 * FB12-D1): three synthetic matches in the shape of three converters' tables. The page derives
 * Event type, Player or AI, Vehicle class, Target class and the value columns in its own build
 * (`src/data/canonical.ts`, `src/data/cost.ts`) and writes them, with the plan it gives the core,
 * to `derive/expected.json` (`src/data/native/deriveVectors.test.ts`, `UPDATE_VECTORS=1`); the core
 * is held to them in `native/crates/core/tests/derive_vectors.rs`.
 *
 *   node native/vectors/make-derive-vectors.mjs
 *
 *   air.parquet     a jet battle: units and their missiles (a weapon track's first row its launch),
 *                   bursts, hits and kills on named targets, a death written again as `dead` rows
 *                   while the wreck burns and a respawn; fuel in kilograms, throttle and afterburner;
 *                   AI flags; the converter's own `cost_fired_sl` / `earn_sl` beside the table's dollars
 *   shooter.parquet rounds of a shooter: shots, hurt and kill rows on victims named by player (the
 *                   `other` column has more than 4,096 values: the core holds it past the ceiling),
 *                   grenade flights logged under the thrower (each flight's first sample a launch),
 *                   plants, defuses and round ends; equipment and cash spent; bots by steam id 0
 *   rts.parquet     a strategy game: units trained (spawns are money spent) in two resources,
 *                   gathering by resource, deaths
 *   tacview-old.parquet  two Tacview recordings converted before their events were worked out
 *                   (samples and `Removed` rows only): the load finds launches, hits, misses,
 *                   kills, deaths, a crash, take-offs, landings, stops, a rearm, a touch and go,
 *                   an ejection, spawns (`acmiEvents.ts`), and gives each weapon its launcher's
 *                   player-or-AI by the pilot names (a unit of the other recording nearer)
 *   tacview-new.parquet  the same recordings with their events written: weapons to launchers only
 *
 * Rows are written out of time order with ties, so the sort and the load order both matter. Every
 * name in it is made up here or a generic weapon or unit type.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ParquetWriter, fileWriter } from 'hyparquet-writer';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, 'derive');
fs.mkdirSync(out, { recursive: true });

let seed = 11;
const rnd = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const pick = (a) => a[Math.floor(rnd() * a.length)];

/** Shuffled, so the load order is not the time order. */
function shuffle(rows) {
  for (let i = rows.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [rows[i], rows[j]] = [rows[j], rows[i]];
  }
  return rows;
}

function write(name, rows, schema) {
  const file = path.join(out, name);
  const writer = new ParquetWriter({
    writer: fileWriter(file),
    schema: [{ name: 'root', num_children: schema.length }, ...schema.map(([n, t]) => ({ name: n, type: t === 'string' ? 'BYTE_ARRAY' : t, ...(t === 'string' ? { converted_type: 'UTF8' } : {}), repetition_type: 'OPTIONAL' }))],
  });
  // Two row groups, as a converter writes them.
  const half = Math.ceil(rows.length / 2);
  for (const part of [rows.slice(0, half), rows.slice(half)])
    writer.write({ columnData: schema.map(([n, t]) => ({ name: n, data: part.map((r) => (r[n] === undefined ? null : t === 'FLOAT' ? Math.fround(r[n]) : r[n])) })), rowGroupSize: part.length });
  writer.finish();
  console.log(`${name}: ${rows.length} rows`);
}

// ---------------------------------------------------------------- air
{
  const rows = [];
  const jets = [
    ['p1', 'blue', 'f_16c_50', 'fighter', 'false'],
    ['p2', 'blue', 'a_10c', 'attack', 'false'],
    ['p3', 'red', 'su_27', 'fighter', 'true'],
    ['p4', 'red', 'mi_24p', 'helicopter', 'true'],
    ['p5', 'red', 't_72b', 'tank', 'true'],
  ];
  const weapons = ['aim9m', 'aim120c', 'agm65d', 'r73', 'unknown_missile_x'];
  for (const m of ['m1', 'm2']) {
    for (const [p, team, veh, kind, ai] of jets) {
      let fuel = 3000 + rnd() * 500;
      for (let i = 0; i < 40; i++) {
        const t = i * 0.5 + (m === 'm2' ? 1000 : 0);
        fuel -= rnd() * 6;
        const base = { time: t, x: rnd() * 1000, y: 500 + rnd() * 50, z: rnd() * 1000, player: `${m}-${p}`, team, match: m, Vehicle: veh, kind, ai, alive: 1, fuel: i % 7 === 3 ? undefined : fuel, throttle: rnd(), afterburner: rnd() < 0.2 ? 1 : 0 };
        rows.push({ ...base, event: 'position' });
        if (i % 9 === 4) rows.push({ ...base, event: 'burst', weapon: pick(['m61', 'gsh_30', '']), cost_fired_sl: 12 });
        if (i === 10 && kind !== 'tank') {
          // A missile: its own track, of a weapon kind, no launch row of its own.
          const w = pick(weapons);
          for (let k = 0; k < 6; k++) rows.push({ time: t + k * 0.5, x: base.x + k * 30, y: base.y, z: base.z, player: `${m}-${p}-msl`, team, match: m, Vehicle: w, kind: 'missile', ai, alive: 1, event: 'position' });
        }
        if (i === 15) rows.push({ ...base, event: 'hit', otherVehicle: pick(jets)[2], weapon: pick(weapons) });
        if (i === 20 && p === 'p1') rows.push({ ...base, event: 'kill', otherVehicle: 'su_27', weapon: 'aim9m', earn_sl: 900 });
      }
    }
    // p3 dies, its wreck writes `dead` rows while it burns, then it is back.
    const dt = m === 'm2' ? 1000 : 0;
    const dead = { x: 10, y: 0, z: 10, player: `${m}-p3`, team: 'red', match: m, Vehicle: 'su_27', kind: 'fighter', ai: 'true' };
    rows.push({ ...dead, time: dt + 10, event: 'death', alive: 0 });
    rows.push({ ...dead, time: dt + 10, event: 'dead', alive: 0 });
    rows.push({ ...dead, time: dt + 12, event: 'dead', alive: 0 });
    rows.push({ ...dead, time: dt + 14, event: 'position', alive: 0 });
    rows.push({ ...dead, time: dt + 16, event: 'respawn', alive: 1 });
    rows.push({ ...dead, time: dt + 18, event: 'death', alive: 0 });
  }
  write('air.parquet', shuffle(rows), [
    ['time', 'DOUBLE'], ['x', 'FLOAT'], ['y', 'FLOAT'], ['z', 'FLOAT'], ['player', 'string'], ['team', 'string'], ['match', 'string'],
    ['event', 'string'], ['ai', 'string'], ['kind', 'string'], ['Vehicle', 'string'], ['otherVehicle', 'string'], ['weapon', 'string'],
    ['alive', 'FLOAT'], ['fuel', 'FLOAT'], ['throttle', 'FLOAT'], ['afterburner', 'FLOAT'], ['cost_fired_sl', 'FLOAT'], ['earn_sl', 'FLOAT'],
  ]);
}

// ---------------------------------------------------------------- shooter
{
  const rows = [];
  const players = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel'];
  const guns = ['ak47', 'm4a1', 'awp', 'glock', 'usp_silencer', 'deagle', 'mystery_gun'];
  let junk = 0;
  for (const m of ['s1', 's2']) {
    for (let round = 1; round <= 3; round++) {
      const t0 = (m === 's2' ? 5000 : 0) + round * 120;
      const cash = new Map(players.map((p) => [p, 800 * round]));
      for (let i = 0; i < 90; i++) {
        for (const [k, p] of players.entries()) {
          const side = k < 4 ? 'CT' : 'T';
          const t = t0 + Math.floor(i / 2) * 0.5;
          if (i === 3) cash.set(p, cash.get(p) + Math.floor(rnd() * 3) * 650);
          const base = { time: t, x: rnd() * 2000, y: rnd() * 2000, z: rnd() * 100, player: p, name: p.toLowerCase() === 'golf' ? 'golf' : p, team: side, match: m, steamid: k === 7 ? '0' : `7656${k}`, round, equipment: 1000 + k * 500 + (i > 3 ? 2000 : 0), cashSpentTotal: cash.get(p), roundStartEquipment: 1000 };
          // Most rows name a victim that is no player: the column passes 4,096 values.
          rows.push({ ...base, event: 'position', other: `nobody-${junk++}` });
          if (i % 10 === 5) rows.push({ ...base, event: 'weapon_fire', weapon: pick(guns) });
          if (i % 20 === 7) rows.push({ ...base, event: 'hurt', weapon: pick(guns), other: pick(players), damage: Math.floor(rnd() * 120) });
          if (i % 20 === 7 && rnd() < 0.3) rows.push({ ...base, event: 'hurt', weapon: 'hegrenade', other: pick(players) });
          if (i === 30 && k % 3 === 0) rows.push({ ...base, event: 'kill', weapon: pick(guns), other: pick(players) });
          if (i === 31 && k % 3 === 1) rows.push({ ...base, event: 'death', weapon: pick(guns), other: pick(players) });
          if (i >= 40 && i < 46 && k === 2) rows.push({ ...base, time: t + (i >= 43 ? 3 : 0), event: 'grenade', weapon: 'hegrenade' });
        }
      }
      rows.push({ time: t0 + 20, x: 5, y: 5, z: 0, player: 'Echo', name: 'Echo', team: 'T', match: m, steamid: '76564', round, event: 'plant' });
      rows.push({ time: t0 + 25, x: 5, y: 5, z: 0, player: 'Alpha', name: 'Alpha', team: 'CT', match: m, steamid: '76560', round, event: 'defuse' });
      for (const [k, p] of players.entries()) rows.push({ time: t0 + 29.5, x: 0, y: 0, z: 0, player: p, name: p, team: k < 4 ? 'CT' : 'T', match: m, steamid: k === 7 ? '0' : `7656${k}`, round, event: k < 4 ? 'round_won' : 'round_lost' });
    }
  }
  write('shooter.parquet', shuffle(rows), [
    ['time', 'DOUBLE'], ['x', 'FLOAT'], ['y', 'FLOAT'], ['z', 'FLOAT'], ['player', 'string'], ['name', 'string'], ['team', 'string'], ['match', 'string'],
    ['event', 'string'], ['steamid', 'string'], ['weapon', 'string'], ['other', 'string'], ['damage', 'FLOAT'], ['round', 'FLOAT'],
    ['equipment', 'FLOAT'], ['cashSpentTotal', 'FLOAT'], ['roundStartEquipment', 'FLOAT'],
  ]);
}

// ---------------------------------------------------------------- rts
{
  const rows = [];
  const units = ['scv', 'marine', 'marauder', 'siegetank', 'zergling', 'roach', 'commandcenter', 'odd_unit'];
  for (const m of ['g1']) {
    for (const [k, p] of ['Red', 'Blue'].entries()) {
      for (let i = 0; i < 80; i++) {
        const t = i * 2;
        const base = { time: t, x: rnd() * 200, y: 0, z: rnd() * 200, player: p, match: m, unit: pick(units) };
        rows.push({ ...base, event: 'position' });
        if (i % 6 === 1) rows.push({ ...base, event: 'spawn' });
        if (i % 5 === 2) rows.push({ ...base, event: 'gather', resource: pick(['minerals', 'gas', 'Minerals', '']), amount: 5 + Math.floor(rnd() * 3) });
        if (i % 13 === 7) rows.push({ ...base, event: 'death', unit: pick(units) });
        if (i % 17 === 3 && k === 0) rows.push({ ...base, event: 'kill', target: pick(units) });
      }
    }
  }
  write('rts.parquet', shuffle(rows), [
    ['time', 'DOUBLE'], ['x', 'FLOAT'], ['y', 'FLOAT'], ['z', 'FLOAT'], ['player', 'string'], ['match', 'string'],
    ['event', 'string'], ['unit', 'string'], ['target', 'string'], ['resource', 'string'], ['amount', 'FLOAT'],
  ]);
}

// ---------------------------------------------------------------- tacview
{
  const T = 900;
  /** One recording's objects: [object, type, name, pilot, group, coalition, every-seconds, from, to, place(t) -> [x, y, alt], removed]. */
  const lerp = (a, b, f) => a + (b - a) * f;
  const seg = (t, t0, t1, p0, p1) => p0.map((v, i) => lerp(v, p1[i], (t - t0) / (t1 - t0)));
  function a1(t) {
    if (t <= 40) return [100, 100, 10];
    if (t <= 60) return [100 + 5 * (t - 40), 100, 10];
    if (t <= 80) return [200 + 5 * (t - 60) + 2 * (t - 60) ** 2, 100, t <= 74 ? 10 : 10 + 25 * (t - 74)];
    if (t <= 200) return [1100 + 200 * (t - 80), 100, Math.min(2000, 160 + 20 * (t - 80))];
    if (t <= 300) return [25100 - 200 * (t - 200), 100, 2000 - 19 * (t - 200)];
    if (t <= 330) return [5100 - 150 * (t - 300), 100, 100 - 3 * (t - 300)];
    // Down: slowing on the runway, then parked a while (rearmed), then off again.
    if (t <= 345) return [600 - 150 * (t - 330) + 5 * (t - 330) ** 2, 100, 10];
    if (t <= 520) return [600 - 150 * 15 + 5 * 225, 100, 10];
    const x0 = 600 - 150 * 15 + 5 * 225;
    if (t <= 545) return [x0 - 4 * (t - 520) ** 2, 100, t <= 538 ? 10 : 10 + 30 * (t - 538)];
    const x1 = x0 - 4 * 625;
    // Back over the airfield: a touch and go, then away.
    const x = x1 + 150 * (t - 545);
    if (t <= 580) return [x, 100, Math.max(10, 220 - 6 * (t - 545))];
    if (t <= 590) return [x, 100, 10];
    return [x, 100, Math.min(2000, 10 + 40 * (t - 590))];
  }
  const a2 = (t) => [60000 - 200 * t, 5000, 3000];
  const w1 = (t) => seg(t, 150, 170, [15150, 100, 1560], a2(170));
  const w2 = (t) => [39950 - 500 * (t - 100), 4990 - 100 * (t - 100), 2990 - 30 * (t - 100)];
  const g1 = (t) => [6000, 2000 + 3 * t, 50];
  const w3 = (t) => seg(t, 105, 125, [1100 + 200 * 25, 100, 650], g1(125));
  function h1(t) {
    if (t <= 30) return [300, -200, 10];
    if (t <= 160) return [300 + 20 * (t - 30), -200, Math.min(300, 10 + 3 * (t - 30))];
    if (t <= 200) return [2900, -200, Math.max(10, 300 - 8 * (t - 160))];
    if (t <= 400) return [2900, -200, 10];
    if (t <= 480) return [2900 + 25 * (t - 400), -200, Math.min(400, 10 + 6 * (t - 400))];
    return [4900 + 50 * (t - 480), -200, 400 - 20 * (t - 480)];
  }
  // A bomb off the helicopter onto the hangar: a hit, no kill (the hangar stands a while yet).
  const w5 = (t) => seg(t, 100, 110, [1700, -200, 295], [500, 800, 12]);
  const c1 = (t) => [25000 + 2 * (t - 175), 5000, 3000 - 30 * (t - 175)];
  const shell = (k) => (t) => [1100 + 200 * (160 - 80) + 60 + 1000 * (t - 160 - k * 0.2), 100 + k, 1560 + 20 * 0];
  // Two shells at the hangar: one comes down 5 m before it (its last sample its end, in the frame it is removed in,
  // the step cut short), one strikes it (gone a frame after its last sample).
  const short = (t) => [t <= 200.5 ? 195 + 400 * (t - 200) : 495, 800, 12];
  const struck = (t) => [195 + 400 * (t - 210), 800, 12];
  const objects = [
    ['pad1', 'Ground+Static+Aerodrome', 'Airbase A', '', '', 'Neutral', 30, 0, T, () => [0, 0, 10], false],
    ['cv', 'Sea+Watercraft+AircraftCarrier', 'CVN-74', 'Blue Stennis', '', 'Allies', 5, 0, T, (t) => [40000 + 10 * t, 0, 0], false],
    ['bull', 'Navaid+Static+Bullseye', 'Bullseye', '', '', 'Allies', 900, 0, 0, () => [0, 0, 0], false],
    ['b1', 'Ground+Static+Building', 'Hangar', '', '', 'Allies', 60, 0, 300, () => [500, 800, 12], true],
    ['a1', 'Air+FixedWing', 'F-16C_50', 'Maverick', 'Viper 1', 'Allies', 1, 0, T, a1, true],
    ['a2', 'Air+FixedWing', 'Su-27', 'Senaki-patrol-Cap-01', 'Senaki-patrol-Cap', 'Enemies', 1, 0, 180, a2, true],
    ['w1', 'Weapon+Missile', 'AIM_120C', '', '', 'Allies', 1, 150, 169, w1, true],
    ['w2', 'Weapon+Missile', 'R-73', '', '', 'Enemies', 1, 100, 129, w2, true],
    ['g1', 'Ground+Heavy+Armor+Vehicle+Tank', 'T-72B', '', 'Armor-1', 'Enemies', 2, 0, 150, g1, true],
    ['w3', 'Weapon+Bomb', 'Mk-82', '', '', 'Allies', 1, 105, 124, w3, true],
    ['w5', 'Weapon+Bomb', 'Mk-81', '', '', 'Allies', 1, 100, 109, w5, true],
    ['h1', 'Air+Rotorcraft', 'UH-1H', 'Goose', 'Huey 1', 'Allies', 1, 0, 499, h1, true],
    ['c1', 'Ground+Light+Human+Air+Parachutist', 'Parachutist', '', '', 'Enemies', 1, 175, 260, c1, true],
    ...[0, 1, 2, 3, 4].map((k) => [`s${k}`, 'Projectile+Shell', 'M61_20_HE', '', '', 'Allies', 0.5, 160 + k * 0.2, 161.5 + k * 0.2, shell(k), true]),
    ['aa', 'Ground+AntiAircraft', 'ZU-23', 'AAA-1-1', 'AAA-1', 'Enemies', 1, 180, 240, () => [190, 810, 12], false],
    ['e1', 'Projectile+Shell', 'M61_20_HE', '', '', 'Enemies', 0.5, 200, 201, short, true],
    ['e2', 'Projectile+Shell', 'M61_20_HE', '', '', 'Enemies', 0.5, 210, 210.5, struck, true],
  ];
  const late = { e1: 0, e2: 0.5 };
  function recording(name, dt, dy, extra) {
    const rows = [];
    const at = (o, t, event) => {
      const [x, y, alt] = o[9](t);
      rows.push({ Time: t + dt, X: x, Y: y + dy, Altitude: alt, Object: o[0], Type: o[1], Name: o[2], Pilot: o[3], Group: o[4], Coalition: o[5], Recording: name, Event: event });
    };
    for (const o of [...objects, ...extra]) {
      const [, , , , , , every, from, to, , removed] = o;
      for (let t = from; t <= to + 1e-9; t += every) at(o, Math.round(t * 10) / 10, '');
      if (removed) at(o, Math.round((to + (late[o[0]] ?? 1)) * 10) / 10, 'Removed');
    }
    return rows;
  }
  // The other recording runs at the same time, with a unit of its own beside the first one's missile
  // launch: no launcher of it, for it is in another recording.
  const near = ['x9', 'Air+FixedWing', 'MiG-29A', 'MiG-29A', '', 'Enemies', 1, 147, 152, (t) => [15155 + 250 * (t - 147), -2900, 1560], true];
  const rec = (kind) => {
    const rows = [...recording('Recording one', 0, 0, []), ...recording('Recording two', 3, 3000, [near])];
    if (kind === 'old') {
      // A destruction the recording wrote itself, on the tank's removal.
      rows.push({ ...rows.find((r) => r.Object === 'g1' && r.Event === 'Removed'), Event: 'Destroyed' });
      return rows;
    }
    // Written events: a launch on each weapon's first sample, a hit and a kill.
    const out = rows.filter((r) => r.Event !== 'Removed');
    for (const w of ['w1', 'w2', 'w3', 's0', 's3', 'e1', 'e2']) {
      const first = out.filter((r) => r.Object === w).sort((a, b) => a.Time - b.Time)[0];
      out.push({ ...first, Event: 'launch' });
    }
    out.push({ ...out.find((r) => r.Object === 'w1' && r.Time === 169), Event: 'hit' });
    out.push({ ...out.find((r) => r.Object === 'a1' && r.Time === 180), Event: 'kill' });
    return out;
  };
  const schema = [
    ['Time', 'DOUBLE'], ['X', 'FLOAT'], ['Y', 'FLOAT'], ['Altitude', 'FLOAT'], ['Object', 'string'], ['Coalition', 'string'], ['Recording', 'string'],
    ['Type', 'string'], ['Name', 'string'], ['Pilot', 'string'], ['Group', 'string'], ['Event', 'string'],
  ];
  write('tacview-old.parquet', shuffle(rec('old')), schema);
  write('tacview-new.parquet', shuffle(rec('new')), schema);
}
