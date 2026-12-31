/**
 * A match from a converter table of the common shape (one row per sample or
 * event: time, x, y, z, a look vector `dirX/Y/Z` or a `yaw` / `pitch`, the
 * player, the team, `event`, `other` for the other party, a `round`): the
 * tracks, shots and kills the generic aim and movement signals read. Used for
 * the games whose replays carry no more than that (Rainbow Six Siege, Squad).
 */

import type { GameRules, HitEvent, MatchInput, ShotEvent, SusPlayer, ViewTrack } from '../../types';
import type { Columns } from './columns';

export interface TableShape {
  game: string;
  rules: GameRules;
  /** Metres per table unit (Unreal centimetres: 0.01). */
  scale: number;
  /** Samples a second the converter writes (nominal). */
  rate: number;
  position: string[];
  kill: string[];
  shot: string[];
  /** Height of the eye above the track point (m), where the track is the feet. */
  eye: number;
  /** Positions averaged over this many samples (odd): a replay whose places jitter between samples (Siege). */
  smooth?: number;
  /** Names that are not players (bots): left out, not judged and not counted as anyone's enemy. */
  notPlayer?: RegExp;
}

/** Positions as the mean of `k` samples around each (the view is left as it is). */
function smoothTrack(tr: ViewTrack, k: number): void {
  const h = Math.floor(k / 2);
  const m = tr.t.length;
  const src = tr.pos.slice();
  for (let j = 0; j < m; j++) {
    let a = Math.max(0, j - h), b = Math.min(m - 1, j + h);
    // Not across a gap: only samples within a second of this one.
    while (tr.t[j] - tr.t[a] > 1) a++;
    while (tr.t[b] - tr.t[j] > 1) b--;
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let q = a; q <= b; q++) sum += src[q * 3 + c];
      tr.pos[j * 3 + c] = sum / (b - a + 1);
    }
  }
}

export const NUM_COLUMNS = ['time', 'x', 'y', 'z', 'dirX', 'dirY', 'dirZ', 'yaw', 'pitch', 'round', 'headshot', 'speed'];
export const TEXT_COLUMNS = ['event', 'player', 'team', 'other', 'match', 'entity', 'pawn'];

const DEG = 180 / Math.PI;

export function tableMatch(c: Columns, name: string, shape: TableShape): { input: MatchInput; kills: { t: number; killer: number; victim: number; head: boolean }[] } {
  const n = c.n;
  const T = c.num.get('time')!, X = c.num.get('x')!, Y = c.num.get('y')!, Z = c.num.get('z') ?? new Float64Array(n);
  const none = new Float64Array(n).fill(NaN);
  const dx = c.num.get('dirX') ?? none, dy = c.num.get('dirY') ?? none, dz = c.num.get('dirZ') ?? none;
  const yawCol = c.num.get('yaw') ?? none, pitchCol = c.num.get('pitch') ?? none, round = c.num.get('round') ?? none, head = c.num.get('headshot') ?? none;
  const tx = (k: string) => c.text.get(k) ?? { codes: new Int32Array(n), labels: [''] };
  const ev = tx('event'), player = tx('player'), team = tx('team'), other = tx('other');
  const L = (t: { codes: Int32Array; labels: string[] }, i: number) => t.labels[t.codes[i]];
  const pos = new Set(shape.position.map((e) => ev.labels.indexOf(e)).filter((k) => k >= 0));
  const kill = new Set(shape.kill.map((e) => ev.labels.indexOf(e)).filter((k) => k >= 0));
  const shot = new Set(shape.shot.map((e) => ev.labels.indexOf(e)).filter((k) => k >= 0));
  const players: SusPlayer[] = [];
  const byName = new Map<string, number>();
  const teams = new Map<string, number>();
  const rows: number[][] = [];
  for (let i = 0; i < n; i++) {
    if (!pos.has(ev.codes[i])) continue;
    const nm = L(player, i);
    if (!nm || shape.notPlayer?.test(nm)) continue;
    let p = byName.get(nm);
    if (p === undefined) {
      const tm = L(team, i);
      if (!teams.has(tm)) teams.set(tm, teams.size);
      p = players.length;
      byName.set(nm, p);
      players.push({ key: `${shape.game}:${nm}`, name: nm, team: teams.get(tm)!, side: tm });
      rows.push([]);
    }
    rows[p].push(i);
  }
  const tracks: ViewTrack[] = [];
  rows.forEach((r, p) => {
    r.sort((a, b) => T[a] - T[b]);
    // A sample at the origin (within a unit) is a placeholder some converters write while a unit is not placed.
    // Samples closer together than most of the nominal step are left out: positions are rounded (Siege: to 0.1 m),
    // and two samples a few milliseconds apart make a rounding step look like a sprint.
    const gap = 0.6 / shape.rate;
    const keep: number[] = [];
    for (const i of r) {
      if (!(X[i] === X[i]) || (Math.abs(X[i]) < 1 && Math.abs(Y[i]) < 1)) continue;
      if (keep.length && T[i] - T[keep[keep.length - 1]] < gap) continue;
      keep.push(i);
    }
    if (keep.length < 2) return;
    const m = keep.length;
    const tr: ViewTrack = { player: p, rate: shape.rate, t: new Float64Array(m), pos: new Float32Array(m * 3), yaw: new Float32Array(m), pitch: new Float32Array(m) };
    keep.forEach((i, j) => {
      tr.t[j] = T[i];
      tr.pos[j * 3] = X[i] * shape.scale;
      tr.pos[j * 3 + 1] = Y[i] * shape.scale;
      tr.pos[j * 3 + 2] = Z[i] * shape.scale + shape.eye;
      // The look vector where the table has one (the same axes as the positions), else its yaw and pitch.
      if (dx[i] === dx[i] && dy[i] === dy[i]) {
        tr.yaw[j] = Math.atan2(dy[i], dx[i]) * DEG;
        tr.pitch[j] = dz[i] === dz[i] ? Math.atan2(dz[i], Math.hypot(dx[i], dy[i])) * DEG : 0;
      } else {
        tr.yaw[j] = yawCol[i];
        tr.pitch[j] = pitchCol[i] === pitchCol[i] ? pitchCol[i] : 0;
      }
    });
    if (shape.smooth) smoothTrack(tr, shape.smooth);
    tracks.push(tr);
  });
  const hits: HitEvent[] = [];
  const shots: ShotEvent[] = [];
  const kills: { t: number; killer: number; victim: number; head: boolean }[] = [];
  const roundSpan = new Map<number, { n: number; t0: number; t1: number }>();
  for (let i = 0; i < n; i++) {
    const e = ev.codes[i];
    const r = round[i];
    if (r === r) {
      const s = roundSpan.get(r);
      if (!s) roundSpan.set(r, { n: r, t0: T[i], t1: T[i] });
      else (s.t0 = Math.min(s.t0, T[i])), (s.t1 = Math.max(s.t1, T[i]));
    }
    if (kill.has(e)) {
      const a = byName.get(L(player, i)), v = byName.get(L(other, i));
      if (a === undefined || v === undefined || a === v) continue;
      const h = head[i] === 1;
      kills.push({ t: T[i], killer: a, victim: v, head: h });
      hits.push({ t: T[i], attacker: a, victim: v, kill: true, part: h ? 'head' : undefined });
    } else if (shot.has(e)) {
      const a = byName.get(L(player, i));
      if (a === undefined) continue;
      shots.push({ t: T[i], player: a });
    }
  }
  const input: MatchInput = {
    game: shape.game,
    match: name,
    map: '',
    source: name,
    players,
    tracks,
    weapons: [],
    shots,
    hits,
    sounds: [],
    reveals: [],
    sight: null,
    rules: shape.rules,
    unitScale: 1 / shape.scale,
    rounds: [...roundSpan.values()].sort((a, b) => a.n - b.n),
  };
  return { input, kills };
}
