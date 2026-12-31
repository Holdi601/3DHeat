/**
 * A Counter-Strike 2 match for the detector: the converter's `view` sidecar
 * (every tick of every living player: position, view, mouse, recoil, and
 * which enemies were in clear line of sight - 3DHeat-CS2 1.5.0 and later)
 * with the match table's events (shots with the game's own bullet
 * directions, hits, kills, footsteps and other sounds, the radar's spotting,
 * flashes).
 *
 * Game units are inches; everything is turned into metres here. The game's
 * pitch is positive looking down; the detector's is positive looking up.
 */

import { readTable, tableMeta } from '../../../person/table';
import type { GameRules, HitEvent, MatchInput, RevealEvent, ShotEvent, SoundEvent, SoundKind, SusPlayer, ViewTrack } from '../../types';
import { roundKey, splitTeams, type SideRow } from './teams';

export const M = 0.0254;
const EYE = 64;
const EYE_DUCKED = 46;
export const TICK = 1 / 64;

/** CS2 as the detector sees it. Generous to the player wherever a number is not exact. */
export const CS2_RULES: GameRules = {
  // 16:9 at the game's 90 degrees of 4:3 is 106 x 74; stretched 4:3 is narrower: take the wide one.
  fovDeg: 110,
  vfovDeg: 78,
  // Lag compensation and interpolation: what the shooter saw is up to a few ticks old.
  lagSec: 0.25,
  memorySec: 4,
  calloutSec: 0.4,
  reactionFloorSec: 0.15,
  // Head centre 2 units under the eye, radius ~4.5 units; chest ~18 units under the eye.
  head: { up: -2 * M, radius: 4.5 * M },
  body: { up: -18 * M, radius: 9 * M },
  trackIsEye: true,
};

/**
 * How far each sound carries (m). The game's own distances are not all public; these are on the generous side
 * (heard further than the game plays them), so that a player who could have heard something is never flagged
 * for knowing it.
 */
export const SOUND_RADIUS: Record<SoundKind, number> = {
  step: 1300 * M,
  jump: 1100 * M,
  land: 1100 * M,
  shot: 4000 * M,
  'shot-quiet': 700 * M,
  reload: 800 * M,
  scope: 600 * M,
  pickup: 700 * M,
  drop: 700 * M,
  utility: 900 * M,
  bomb: 2000 * M,
  door: 1200 * M,
  engine: 0,
  voice: 0,
  other: 700 * M,
};

/** Table events -> what sound they made. */
const SOUND_OF: Record<string, SoundKind> = {
  player_footstep: 'step',
  player_jump: 'jump',
  weapon_reload: 'reload',
  weapon_zoom: 'scope',
  item_pickup: 'pickup',
  throw: 'utility',
  bomb_beginplant: 'bomb',
  bomb_begindefuse: 'bomb',
  plant: 'bomb',
  bomb_dropped: 'drop',
  bomb_pickup: 'pickup',
  slash: 'shot-quiet',
};
const QUIET_GUNS = /usp|m4a1-s|m4a1_silencer|silencer/i;

const EVENTS = ['shot', 'hurt', 'kill', 'blind', 'position', 'he', 'molotov', 'flash', 'smoke', ...Object.keys(SOUND_OF)];
/** Grenade names in the table (throw rows' weapon) by what goes off. */
const UTILITY_OF: Record<string, Cs2Utility['kind']> = {
  'High Explosive Grenade': 'he', Molotov: 'fire', 'Incendiary Grenade': 'fire', Flashbang: 'flash', 'Smoke Grenade': 'smoke',
};
const DETONATION: Record<string, Cs2Utility['kind']> = { he: 'he', molotov: 'fire', flash: 'flash', smoke: 'smoke' };

/** A grenade that went off, with the throw it came from. */
export interface Cs2Utility {
  kind: 'he' | 'fire' | 'flash' | 'smoke';
  player: number;
  /** When it was thrown and where it went off (m). */
  thrown: number;
  t: number;
  pos: [number, number, number];
}

export interface Cs2Files {
  table: File;
  view: File;
  doc?: File | null;
}

interface ViewMeta {
  match?: string;
  map?: string;
  players: { slot: number; steamid: string; name: string }[];
  sight?: { level?: boolean };
}

export function parseViewMeta(value: string | undefined): ViewMeta | null {
  if (!value) return null;
  try {
    const m = JSON.parse(value) as ViewMeta & { kind?: string };
    return m.kind === 'cs2-view' && Array.isArray(m.players) ? m : null;
  } catch {
    return null;
  }
}

/** A recorded shot's detail: the game's own bullet (`fire_bullets`). */
interface Bullet {
  angles_x?: number;
  angles_y?: number;
  origin_x?: number;
  origin_y?: number;
  origin_z?: number;
  recoil_index?: number;
  item_def_index?: number;
}

/** Per-tick bits CS2 keeps besides the generic track: weapon item ids per shot, sees masks. */
export interface Cs2Extra {
  /** Per player track: the sees and smoked masks (bit = player index), parallel to the track. */
  sees: Map<number, { sees: Uint32Array; smoked: Uint32Array }>;
  /** Per shot (parallel to MatchInput.shots): the game's item number and recoil index. */
  shotItem: Int16Array;
  shotRecoil: Float32Array;
  /** Hurt rows' raw damage before the health cap, and the raw weapon name. */
  hitRaw: { dmg: number; weapon: string }[];
  /** Mouse input recorded at all in this demo. */
  hasMouse: boolean;
  /** Per player track, parallel to it: degrees between the view the player's command asked for and the view the
   *  server gave (fake angles), and the server tick (part x 10,000,000 + tick: one numbering across parts). */
  cmdOff: Map<number, Float32Array>;
  tick: Map<number, Int32Array>;
  /** Grenades that went off; flashes that blinded someone (victim, thrower, seconds); each hit's weapon as the
   *  table names it (parallel to MatchInput.hits). */
  utility: Cs2Utility[];
  flashed: { t: number; victim: number; thrower: number; d: number }[];
  hitWeapon: string[];
}

/** Everybody's side at the start of each round: from the table's position rows, which come several times a second. */
function sidesOf(
  cols: { rows: number; time: ArrayLike<number>; num: Record<string, ArrayLike<number> | undefined> },
  playerOf: (r: number) => number | undefined,
  txt: (c: string, r: number) => string,
): SideRow[] {
  const start = new Map<number, number>();
  const first = new Map<string, { t: number; row: SideRow }>();
  for (let r = 0; r < cols.rows; r++) {
    const player = playerOf(r);
    const round = cols.num.round?.[r] ?? NaN;
    const side = txt('side', r);
    if (player === undefined || !side || !Number.isFinite(round)) continue;
    const t = cols.time[r];
    if (!(start.get(round)! <= t)) start.set(round, t);
    const key = roundKey(player, round);
    const f = first.get(key);
    if (!f || t < f.t) first.set(key, { t, row: { player, round, side } });
  }
  // The rows of a half's last round go on past the swap: only who was there near the round's start counts.
  const rows = [...first.values()].filter((f) => f.t <= start.get(f.row.round)! + 20).map((f) => f.row);
  if (rows.length) return rows;
  // A table without sides or rounds: its team names, which stay the same through the swap.
  for (let r = 0; r < cols.rows; r++) {
    const player = playerOf(r);
    if (player !== undefined && txt('team', r)) rows.push({ player, round: 0, side: txt('team', r) });
  }
  return rows;
}

export async function readCs2(files: Cs2Files): Promise<{ input: MatchInput; extra: Cs2Extra }> {
  const vm = await tableMeta(files.view);
  const meta = parseViewMeta(vm.meta.key_value_metadata?.find((kv) => kv.key === 'heat3d')?.value);
  if (!meta) throw new Error('not a CS2 view sidecar');
  const vnum = ['slot', 'x', 'y', 'z', 'pitch', 'yaw', 'mouseX', 'mouseY', 'duck', 'vx', 'vy', 'vz', 'flash', 'punchPitch', 'punchYaw', 'zoom', 'airborne', 'sees', 'smoked', 'round', 'cmdOff', 'tick', 'part'];
  const v = await readTable(files.view, vm.meta, vm.available, [], vnum, ['weapon'], 'time');

  const tm = await tableMeta(files.table);
  const tcols = await readTable(
    files.table, tm.meta, tm.available,
    [{ column: 'event', kind: 'set', values: EVENTS }],
    ['x', 'y', 'z', 'damage', 'health', 'round', 'penetrated', 'throughSmoke', 'distance', 'wallbang', 'duration', 'headshot'],
    ['event', 'player', 'steamid', 'other', 'weapon', 'detail', 'hitgroup', 'team', 'spottedBy', 'side'],
  );

  // Players: the sidecar's slots, teams from the table (a team keeps its name across the half; its side swaps).
  const bySteam = new Map<string, number>();
  const byName = new Map<string, number>();
  const players: SusPlayer[] = meta.players.map((p) => ({ key: p.steamid, name: p.name, team: -1, ...(/^\d{5,}$/.test(p.steamid) ? {} : { bot: true }) }));
  meta.players.forEach((p, k) => {
    bySteam.set(p.steamid, k);
    if (!byName.has(p.name)) byName.set(p.name, k);
  });
  const txt = (c: string, r: number) => {
    const col = tcols.txt[c];
    return col ? col.dict[col.ids[r]] ?? '' : '';
  };
  const num = (c: string, r: number) => tcols.num[c]?.[r] ?? NaN;
  const teamVotes = players.map(() => new Map<string, number>());
  for (let r = 0; r < tcols.rows; r++) {
    if (txt('event', r) !== 'position') continue;
    const k = bySteam.get(txt('steamid', r));
    if (k === undefined) continue;
    const t = txt('team', r);
    if (t) teamVotes[k].set(t, (teamVotes[k].get(t) ?? 0) + 1);
  }
  // The two teams from who stood on the same side in the same rounds, never from one side per match (they swap at
  // half-time); the table's team names only label them.
  const { team, swapped } = splitTeams(players.length, sidesOf(tcols, (r) => (txt('event', r) === 'position' ? bySteam.get(txt('steamid', r)) : undefined), txt));
  const names = [0, 1].map((k) => {
    const votes = new Map<string, number>();
    teamVotes.forEach((m, p) => {
      if (team[p] === k) for (const [t, c] of m) votes.set(t, (votes.get(t) ?? 0) + c);
    });
    return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
  });
  players.forEach((p, k) => {
    p.team = team[k];
    p.side = names[team[k]] ?? '';
  });

  // Tracks from the sidecar's rows, one per slot.
  const rows = new Map<number, number[]>();
  const slotCol = v.num.slot!;
  for (let r = 0; r < v.rows; r++) {
    const s = slotCol[r];
    // In these rounds they stood with the other team, and in none was there a team to tell: not judged.
    if (!(players[s]?.team >= 0) || swapped.has(roundKey(s, v.num.round?.[r] ?? NaN))) continue;
    let a = rows.get(s);
    if (!a) rows.set(s, (a = []));
    a.push(r);
  }
  const weapons: string[] = [];
  const weaponIdx = new Map<string, number>();
  const wcol = v.txt.weapon;
  const tracks: ViewTrack[] = [];
  const sees = new Map<number, { sees: Uint32Array; smoked: Uint32Array }>();
  const cmdOffs = new Map<number, Float32Array>();
  const ticks = new Map<number, Int32Array>();
  let mouseSeen = false;
  let kicked = false;
  const bitOfSlot = (mask: number) => mask >>> 0;
  for (const [slot, rs] of rows) {
    const n = rs.length;
    const tr: ViewTrack = {
      player: slot,
      rate: 64,
      t: new Float64Array(n),
      pos: new Float32Array(n * 3),
      yaw: new Float32Array(n),
      pitch: new Float32Array(n),
      mouseX: new Int16Array(n),
      mouseY: new Int16Array(n),
      punchYaw: new Float32Array(n),
      punchPitch: new Float32Array(n),
      blind: new Float32Array(n),
      speed: new Float32Array(n),
      vz: new Float32Array(n),
      airborne: new Uint8Array(n),
      zoom: new Uint8Array(n),
      crouch: new Float32Array(n),
      weapon: new Uint16Array(n),
    };
    const sm = { sees: new Uint32Array(n), smoked: new Uint32Array(n) };
    const off = new Float32Array(n);
    const tk = new Int32Array(n);
    const N = v.num;
    for (let k = 0; k < n; k++) {
      const r = rs[k];
      tr.t[k] = v.time[r];
      const co = N.cmdOff?.[r] ?? 0;
      off[k] = Number.isFinite(co) ? co : 0;
      const tick = N.tick?.[r];
      tk[k] = Number.isFinite(tick) ? (N.part?.[r] ?? 0) * 10_000_000 + (tick as number) : Math.round(v.time[r] * 64);
      const duck = N.duck?.[r] ?? 0;
      tr.crouch![k] = duck;
      tr.pos[k * 3] = N.x![r] * M;
      tr.pos[k * 3 + 1] = N.y![r] * M;
      tr.pos[k * 3 + 2] = (N.z![r] + EYE - (EYE - EYE_DUCKED) * Math.min(1, Math.max(0, duck))) * M;
      tr.yaw[k] = N.yaw![r];
      tr.pitch[k] = -N.pitch![r];
      const mx = N.mouseX?.[r] ?? 0;
      const my = N.mouseY?.[r] ?? 0;
      tr.mouseX![k] = Number.isFinite(mx) ? mx : 0;
      tr.mouseY![k] = Number.isFinite(my) ? my : 0;
      if (mx || my) mouseSeen = true;
      // Shots go where the view is plus twice the aim punch (the game's weapon_recoil_scale).
      tr.punchYaw![k] = 2 * (N.punchYaw?.[r] ?? 0);
      tr.punchPitch![k] = -2 * (N.punchPitch?.[r] ?? 0);
      if (tr.punchPitch![k]) kicked = true;
      tr.speed![k] = Math.hypot(N.vx?.[r] ?? 0, N.vy?.[r] ?? 0) * M;
      tr.vz![k] = (N.vz?.[r] ?? 0) * M;
      tr.airborne![k] = N.airborne?.[r] ? 1 : 0;
      tr.zoom![k] = N.zoom?.[r] ? 1 : 0;
      const w = wcol ? wcol.dict[wcol.ids[r]] ?? '' : '';
      let wi = weaponIdx.get(w);
      if (wi === undefined) {
        wi = weapons.push(w) - 1;
        weaponIdx.set(w, wi);
      }
      tr.weapon![k] = wi;
      const s = N.sees?.[r];
      sm.sees[k] = Number.isFinite(s) ? bitOfSlot(s as number) : 0;
      const sk = N.smoked?.[r];
      sm.smoked[k] = Number.isFinite(sk) ? bitOfSlot(sk as number) : 0;
    }
    tracks.push(tr);
    sees.set(slot, sm);
    cmdOffs.set(slot, off);
    ticks.set(slot, tk);
  }
  // Demos of late 2026 on no longer say how a gun's kick moves the view: then nothing is said about where bullets went.
  if (!kicked) for (const tr of tracks) tr.punchYaw = tr.punchPitch = undefined;
  const level = meta.sight?.level !== false && v.num.sees !== undefined;

  // Events.
  const shots: ShotEvent[] = [];
  const shotItem: number[] = [];
  const shotRecoil: number[] = [];
  const hits: HitEvent[] = [];
  const hitRaw: { dmg: number; weapon: string }[] = [];
  const sounds: SoundEvent[] = [];
  const reveals: RevealEvent[] = [];
  const blinds: { player: number; t: number; d: number }[] = [];
  const flashed: Cs2Extra['flashed'] = [];
  const utility: Cs2Utility[] = [];
  const hitWeapon: string[] = [];
  /** Each player's throws not yet gone off, by kind. */
  const thrown = new Map<string, number[]>();
  const spotOpen = new Map<string, number>();
  const kills = new Set<string>();
  for (let r = 0; r < tcols.rows; r++) {
    const e = txt('event', r);
    if (e === 'kill') kills.add(`${txt('player', r)}|${txt('other', r)}|${tcols.time[r].toFixed(3)}`);
  }
  for (let r = 0; r < tcols.rows; r++) {
    const e = txt('event', r);
    const t = tcols.time[r];
    const who = bySteam.get(txt('steamid', r));
    const pos: [number, number, number] = [num('x', r) * M, num('y', r) * M, num('z', r) * M];
    if (e === 'position') {
      // The radar: a player spotted by anyone of the other team shows on that team's radar.
      if (who === undefined || players[who].team < 0) continue;
      const by = txt('spottedBy', r);
      const key = String(who);
      if (by) {
        if (!spotOpen.has(key)) spotOpen.set(key, t);
      } else if (spotOpen.has(key)) {
        const t0 = spotOpen.get(key)!;
        spotOpen.delete(key);
        reveals.push({ t0, t1: t + 0.125, target: who, team: 1 - players[who].team, kind: 'radar' });
      }
      continue;
    }
    if (e === 'shot') {
      if (who === undefined) continue;
      let b: Bullet = {};
      try {
        b = JSON.parse(txt('detail', r) || '{}') as Bullet;
      } catch {
        /* a shot without its bullet: no direction */
      }
      shots.push({
        t,
        player: who,
        yaw: b.angles_y,
        pitch: b.angles_x === undefined ? undefined : -b.angles_x,
        origin: b.origin_x === undefined ? undefined : [b.origin_x * M, b.origin_y! * M, b.origin_z! * M],
      });
      shotItem.push(b.item_def_index ?? -1);
      shotRecoil.push(b.recoil_index ?? NaN);
      const w = txt('weapon', r);
      const quiet = QUIET_GUNS.test(w);
      sounds.push({ t, player: who, pos, kind: quiet ? 'shot-quiet' : 'shot', radius: SOUND_RADIUS[quiet ? 'shot-quiet' : 'shot'] });
      continue;
    }
    if (e === 'hurt') {
      // Victim in `player`, shooter by name in `other`.
      const victim = who;
      const attacker = byName.get(txt('other', r));
      if (victim === undefined || attacker === undefined || attacker === victim) continue;
      let raw = { dmg: num('damage', r), weapon: '' };
      try {
        const d = JSON.parse(txt('detail', r) || '{}') as { dmg_health?: number; weapon?: string };
        raw = { dmg: d.dmg_health ?? raw.dmg, weapon: d.weapon ?? '' };
      } catch {
        /* keep the table's damage */
      }
      const group = txt('hitgroup', r);
      const part: HitEvent['part'] = group === 'head' ? 'head' : /arm/.test(group) ? 'arm' : /leg/.test(group) ? 'leg' : /chest|stomach|neck/.test(group) ? 'body' : 'other';
      const wb = num('wallbang', r);
      const pen = num('penetrated', r);
      const kill = kills.has(`${players[attacker].name}|${players[victim].name}|${t.toFixed(3)}`);
      hits.push({
        t,
        attacker,
        victim,
        damage: num('damage', r),
        part,
        kill,
        through: Number.isFinite(wb) ? (wb > 0 ? 1 : 0) : kill && Number.isFinite(pen) ? (pen > 0 ? 1 : 0) : null,
        distance: num('distance', r),
      });
      hitRaw.push(raw);
      hitWeapon.push(txt('weapon', r));
      continue;
    }
    if (e === 'blind') {
      if (who !== undefined) blinds.push({ player: who, t, d: num('duration', r) });
      const by = byName.get(txt('other', r));
      if (who !== undefined && by !== undefined) flashed.push({ t, victim: who, thrower: by, d: num('duration', r) });
      continue;
    }
    const det = DETONATION[e];
    if (det) {
      // The player's earliest throw of that kind not yet gone off, at most 8 s before (a smoke can roll a while).
      if (who === undefined) continue;
      const list = thrown.get(`${who}|${det}`);
      while (list?.length && t - list[0] > 8) list.shift();
      const at = list?.length && list[0] <= t ? list.shift()! : NaN;
      if (Number.isFinite(at)) utility.push({ kind: det, player: who, thrown: at, t, pos });
      continue;
    }
    if (e === 'throw' && who !== undefined) {
      const kind = UTILITY_OF[txt('weapon', r)];
      if (kind) {
        const key = `${who}|${kind}`;
        let list = thrown.get(key);
        if (!list) thrown.set(key, (list = []));
        list.push(t);
      }
    }
    const kind = SOUND_OF[e];
    if (kind && who !== undefined) {
      // A walked step makes no footstep event; the game only sends the ones others hear.
      sounds.push({ t, player: who, pos, kind, radius: SOUND_RADIUS[kind] });
    }
  }
  for (const [key, t0] of spotOpen) reveals.push({ t0, t1: t0 + 0.25, target: Number(key), team: 1 - players[Number(key)].team, kind: 'radar' });

  // Blindness on the tracks: fully blind for most of a flash, fading at its end.
  for (const b of blinds) {
    const tr = tracks.find((x) => x.player === b.player);
    if (!tr || !Number.isFinite(b.d)) continue;
    for (let k = 0; k < tr.t.length; k++) {
      const dt = tr.t[k] - b.t;
      if (dt < 0 || dt > b.d) continue;
      const left = b.d - dt;
      tr.blind![k] = Math.max(tr.blind![k], Math.min(1, left / 1.5));
    }
  }

  const rounds: { n: number; t0: number; t1: number }[] = [];
  const roundCol = v.num.round;
  if (roundCol) {
    const span = new Map<number, [number, number]>();
    for (let r = 0; r < v.rows; r++) {
      const n = roundCol[r];
      const s = span.get(n);
      if (!s) span.set(n, [v.time[r], v.time[r]]);
      else s[1] = v.time[r];
    }
    for (const [n, [t0, t1]] of [...span].sort((a, b) => a[0] - b[0])) rounds.push({ n, t0, t1 });
  }

  const input: MatchInput = {
    game: 'cs2',
    match: meta.match || files.table.name.replace(/\.parquet$/i, ''),
    map: meta.map || '',
    source: files.table.name,
    players,
    tracks,
    weapons,
    shots,
    hits,
    sounds: sounds.sort((a, b) => a.t - b.t),
    reveals,
    sight: level
      ? {
          clear: (o, i, target) => {
            const s = sees.get(o);
            if (!s) return null;
            return ((s.sees[i] >>> target) & 1) === 1;
          },
          smoked: (o, i, target) => {
            const s = sees.get(o);
            return !!s && ((s.smoked[i] >>> target) & 1) === 1;
          },
        }
      : null,
    rules: CS2_RULES,
    rounds,
    unitScale: 1 / M,
  };
  return { input, extra: { sees, shotItem: Int16Array.from(shotItem), shotRecoil: Float32Array.from(shotRecoil), hitRaw, hasMouse: mouseSeen, cmdOff: cmdOffs, tick: ticks, utility, flashed, hitWeapon } };
}
