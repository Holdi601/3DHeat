/**
 * VALORANT for the detector: Riot's esports game data (one `.json` or
 * `.json.gz` per map - every player's place and view about once a second,
 * newer files several times a second, and every damage event with where it
 * landed, whether it went through a wall, the weapon).
 *
 * The samples are too far apart for aim kinematics and there is no map
 * geometry for line of sight, so the signals are the cheap ones the hits
 * carry, judged against every other player loaded (pro matches are the
 * strong legit baseline):
 *
 * - `val.head`: the share of a player's gun hits that land on the head.
 * - `val.wall`: the share of a player's gun hits that went through a wall.
 */

import type { GameModule, GameRules, HitEvent, MatchInput, Observation, SignalModule, SusPlayer, ViewTrack } from '../../types';
import type { GameEnv } from '../common/env';

const VAL_RULES: GameRules = {
  fovDeg: 103,
  vfovDeg: 71,
  lagSec: 0.2,
  memorySec: 4,
  calloutSec: 0.5,
  reactionFloorSec: 0.15,
  head: { up: 1.55, radius: 0.12 },
  body: { up: 1.2, radius: 0.25 },
  trackIsEye: false,
};

type Id = { value?: number } | undefined;
type Vec = { x?: number; y?: number; z?: number } | undefined;
interface Ev {
  metadata?: { eventTime?: { omittingPauses?: string } };
  snapshot?: { players?: { playerId?: Id; aliveState?: { position?: Vec; viewVector?: Vec } | null; timeseries?: { timestamp?: { omittingPauses?: string }; position?: Vec; viewVector?: Vec }[] }[] };
  configuration?: { teams?: { teamId?: Id; playersInTeam?: Id[] }[]; players?: { playerId?: Id; displayName?: string }[]; selectedMap?: { fallback?: { displayName?: string } } };
  damageEvent?: { location?: string; causerId?: Id; victimId?: Id; damageAmount?: number; killEvent?: boolean; wallPen?: boolean; weapon?: { fallback?: { displayName?: string } }; ability?: unknown };
}

interface ValHit {
  t: number;
  attacker: number;
  victim: number;
  head: boolean;
  wall: boolean | null;
  weapon: string;
}

export interface ValMatch {
  input: MatchInput;
  hits: ValHit[];
}

export const VAL_MATCH = new WeakMap<MatchInput, ValMatch>();

/** `"123.4s"` (a protobuf duration) as seconds. */
const secs = (s: string | undefined) => (s ? parseFloat(s) : NaN);

/** Builds the match from the parsed event list. */
export function valMatchOf(doc: Ev[], name: string): ValMatch | null {
  const conf = doc.find((e) => e.configuration?.players?.length)?.configuration;
  if (!conf) return null;
  const players: SusPlayer[] = [];
  const idx = new Map<number, number>();
  const teamOf = new Map<number, number>();
  (conf.teams ?? []).forEach((t, k) => (t.playersInTeam ?? []).forEach((p) => p?.value !== undefined && teamOf.set(p.value, k)));
  for (const p of conf.players ?? []) {
    const id = p.playerId?.value;
    if (id === undefined || idx.has(id)) continue;
    idx.set(id, players.length);
    players.push({ key: `val:${p.displayName ?? id}`, name: p.displayName ?? String(id), team: teamOf.get(id) ?? 0 });
  }
  const samples = players.map(() => [] as [number, number, number, number, number, number][]);
  const hits: ValHit[] = [];
  const hitEvents: HitEvent[] = [];
  const push = (p: number, t: number, pos: Vec, v: Vec) => {
    if (!pos || !v || !(t === t)) return;
    const a = samples[p];
    if (a.length && t <= a[a.length - 1][0]) return;
    const yaw = (Math.atan2(v.y ?? 0, v.x ?? 0) * 180) / Math.PI;
    const pitch = (Math.atan2(v.z ?? 0, Math.hypot(v.x ?? 0, v.y ?? 0)) * 180) / Math.PI;
    a.push([t, (pos.x ?? 0) / 100, (pos.y ?? 0) / 100, (pos.z ?? 0) / 100, yaw, pitch]);
  };
  for (const e of doc) {
    const t = secs(e.metadata?.eventTime?.omittingPauses);
    for (const sp of e.snapshot?.players ?? []) {
      const p = idx.get(sp.playerId?.value ?? -1);
      if (p === undefined || !sp.aliveState) continue;
      for (const ts of sp.timeseries ?? []) push(p, secs(ts.timestamp?.omittingPauses), ts.position, ts.viewVector);
      push(p, t, sp.aliveState.position, sp.aliveState.viewVector);
    }
    const d = e.damageEvent;
    if (d && !d.ability) {
      const a = idx.get(d.causerId?.value ?? -1), v = idx.get(d.victimId?.value ?? -1);
      if (a === undefined || v === undefined || a === v || players[a].team === players[v].team) continue;
      const loc = (d.location ?? '').toUpperCase();
      hits.push({ t, attacker: a, victim: v, head: loc === 'HEAD', wall: typeof d.wallPen === 'boolean' ? d.wallPen : null, weapon: d.weapon?.fallback?.displayName ?? '' });
      hitEvents.push({ t, attacker: a, victim: v, damage: d.damageAmount, kill: !!d.killEvent, part: loc === 'HEAD' ? 'head' : loc === 'LEG' || loc === 'LEGS' ? 'leg' : 'body', through: typeof d.wallPen === 'boolean' ? (d.wallPen ? 1 : 0) : null });
    }
  }
  const tracks: ViewTrack[] = [];
  samples.forEach((a, p) => {
    if (a.length < 2) return;
    const span = a[a.length - 1][0] - a[0][0];
    tracks.push({
      player: p,
      rate: span > 0 ? (a.length - 1) / span : 1,
      t: Float64Array.from(a, (s) => s[0]),
      pos: Float32Array.from(a.flatMap((s) => [s[1], s[2], s[3]])),
      yaw: Float32Array.from(a, (s) => s[4]),
      pitch: Float32Array.from(a, (s) => s[5]),
    });
  });
  const input: MatchInput = { game: 'valorant', match: name, map: conf.selectedMap?.fallback?.displayName ?? '', source: name, players, tracks, weapons: [], shots: [], hits: hitEvents, sounds: [], reveals: [], sight: null, rules: VAL_RULES, unitScale: 100 };
  const vm: ValMatch = { input, hits };
  VAL_MATCH.set(input, vm);
  return vm;
}

function rateSignal(id: string, pick: (h: ValHit) => boolean | null, what: string): SignalModule {
  return {
    id,
    family: id === 'val.wall' ? 'info' : 'aim',
    games: ['valorant'],
    // Rates differ between fair players (agents, weapons, roles): weak evidence, and only against many hits.
    judge: id === 'val.wall' ? { kind: 'rate', tail: 'high', power: 0.25, cap: 1, minBaseline: 300 } : { kind: 'rate', tail: 'high', power: 0.3, cap: 1.2, minBaseline: 300 },
    observe(m) {
      const vm = VAL_MATCH.get(m);
      if (!vm) return [];
      const out: Observation[] = [];
      for (const h of vm.hits) {
        const v = pick(h);
        if (v === null) continue;
        out.push({ signal: id, player: h.attacker, target: h.victim, t0: h.t - 2, t1: h.t + 0.5, value: v ? 1 : 0, facts: { weapon: h.weapon, [what]: v ? 1 : 0 } });
      }
      return out;
    },
  };
}

export const VAL_SIGNALS: SignalModule[] = [rateSignal('val.head', (h) => h.head, 'head'), rateSignal('val.wall', (h) => h.wall, 'wall')];

async function textOf(f: File): Promise<string> {
  if (!/\.gz$/i.test(f.name)) return f.text();
  const s = f.stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(s).text();
}

export async function loadValorant(files: File[]): Promise<MatchInput> {
  const f = files.find((x) => /\.json(\.gz)?$/i.test(x.name));
  if (!f) throw new Error('no VALORANT game file');
  const doc = JSON.parse(await textOf(f)) as Ev[];
  const vm = Array.isArray(doc) ? valMatchOf(doc, f.name.replace(/\.json(\.gz)?$/i, '')) : null;
  if (!vm) throw new Error('not a VALORANT game file');
  return vm.input;
}

/** Riot's game files: `val_<id>.json(.gz)`. */
async function matches(files: File[]): Promise<File[][]> {
  return files.filter((f) => /^val_[\w-]+\.json(\.gz)?$/i.test(f.name)).map((f) => [f]);
}

export function valorantModule(_env?: GameEnv): GameModule {
  return { game: 'valorant', matches, load: loadValorant, signals: VAL_SIGNALS };
}
