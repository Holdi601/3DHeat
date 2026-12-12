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
