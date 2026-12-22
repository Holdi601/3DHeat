/**
 * A made-up hero match for the screen checks of the abilities (`heroes.parquet`): 5 against 5 on the demo yard,
 * three minutes, each hero walking a lane and using made-up abilities - some aimed at another hero, some at a
 * point on the ground - with a stun or a shield as a state that starts and ends. Every name is invented.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parquetWriteBuffer } from 'hyparquet-writer';

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ABILITIES = ['ember_ring', 'gear_gust', 'frost_lance', 'stone_ward', 'arc_step'];
const STATES = { gear_gust: 'modifier_gear_gust_stun', stone_ward: 'modifier_stone_ward_shield' };

export default async function (outDir) {
  const R = rng(4242);
  const cols = { time: [], player_name: [], team: [], x: [], y: [], z: [], yaw: [], event: [], text: [], other: [] };
  const push = (r) => {
    for (const k of Object.keys(cols)) cols[k].push(r[k] ?? null);
  };
  const heroes = [];
  for (const team of ['Dawn', 'Dusk'])
    for (let i = 0; i < 5; i++) {
      const lane = [-50, -25, 0, 25, 50][i];
      heroes.push({ name: `${team} hero ${i + 1}`, team, lane, x: lane, z: team === 'Dawn' ? -70 : 70, dir: team === 'Dawn' ? 1 : -1, next: 3 + R() * 6, states: [] });
    }
  const DT = 0.5;
  for (let k = 0; k * DT <= 180; k++) {
    const t = k * DT;
    for (const h of heroes) {
      // Up the lane to the middle, a little back and forth there.
      const goal = Math.max(-20, Math.min(20, h.dir * (t * 2 - 70)));
      h.z += Math.max(-1.5, Math.min(1.5, goal - h.z));
      h.x = h.lane + 6 * Math.sin(t / 9 + h.lane);
      push({ time: t, player_name: h.name, team: h.team, x: h.x, y: 0, z: h.z, yaw: h.dir > 0 ? 0 : 180, event: 'position' });
      for (const s of h.states.filter((s) => s.end <= t)) push({ time: t + 0.05, player_name: h.name, team: h.team, x: h.x, y: 0, z: h.z, event: 'modifier_end', text: s.name });
      h.states = h.states.filter((s) => s.end > t);
      if (t < h.next) continue;
      h.next = t + 4 + R() * 8;
      const ability = ABILITIES[Math.floor(R() * ABILITIES.length)];
      const foes = heroes.filter((o) => o.team !== h.team);
      const foe = foes.reduce((a, b) => (Math.hypot(b.x - h.x, b.z - h.z) < Math.hypot(a.x - h.x, a.z - h.z) ? b : a));
      const near = Math.hypot(foe.x - h.x, foe.z - h.z) < 30;
      push({ time: t + 0.1, player_name: h.name, team: h.team, x: h.x, y: 0, z: h.z, event: 'ability', text: ability, other: near ? foe.name : '' });
      const state = STATES[ability];
      if (state && near) {
        const who = ability === 'stone_ward' ? h : foe;
        push({ time: t + 0.15, player_name: who.name, team: who.team, x: who.x, y: 0, z: who.z, event: 'modifier', text: state });
        who.states.push({ name: state, end: t + 2.5 });
      }
    }
  }
  const types = { time: 'DOUBLE', player_name: 'STRING', team: 'STRING', x: 'DOUBLE', y: 'DOUBLE', z: 'DOUBLE', yaw: 'DOUBLE', event: 'STRING', text: 'STRING', other: 'STRING' };
  const hints = {
    columns: { x: 'x', y: 'y', z: 'z', time: 'time', timeUnit: 'seconds', personId: 'player_name', teamId: 'team', lookMode: 'yawPitch', yaw: 'yaw', angleUnit: 'degrees', extra: ['event', 'text', 'other'] },
    axes: { up: 'y' },
    entity: { size: 0.7 },
  };
  const buf = parquetWriteBuffer({ columnData: Object.entries(types).map(([name, type]) => ({ name, type, data: cols[name] })), kvMetadata: [{ key: 'heat3d', value: JSON.stringify(hints) }] });
  writeFileSync(join(outDir, 'heroes.parquet'), Buffer.from(buf));
  console.log('heroes rows', cols.time.length);
}
