/**
 * The tactics board's figures while this viewer drags them, for the others to watch move: a few frames a
 * second over the view relay (as `clock` messages of their own key, `k: 'live'`; passed on, never kept), not
 * into the board's document, which gets the place they are let go at, once (`docs.ts`, `holding`). The others
 * show them eased between frames (`tactics/live.ts`).
 */

import { usePlanStore } from '../state/planStore';
import { posesAt } from '../tactics/plan';
import { endLive, noteLive } from '../tactics/live';
import { fogActive } from '../tactics/fog';

/** A drag's frames at most this often, ms (the relay takes ten messages a second from a member, all kinds). */
const EVERY_MS = 200;
/** Figures in one frame at most (a selection of hundreds is sent as its first ones). */
const MAX_ITEMS = 64;

let lastSent = 0;
let dragging = false;

const r2 = (v: number) => Math.round(v * 100) / 100;

/** The figures of the drag under way, for its last frame. */
let lastIds: string[] = [];

/** Where these figures are now, as a frame carries them. */
function frameOf(ids: string[]): { s: number; f: (string | number)[][] } {
  const s = usePlanStore.getState();
  const poses = posesAt(s.plan, s.step, 0);
  const f = ids.flatMap((id) => {
    const p = poses.get(id);
    return p ? [[id, r2(p.x), r2(p.y), r2(p.z), r2(p.yaw)]] : [];
  });
  return { s: s.step, f };
}

/**
 * Called ten times a second: the frame of a drag going on, and its end (with where they were let go). Each
 * says when it was taken by the server's clock (`server`), so the others show the motion at its own pace.
 */
export function boardLiveTick(now: number, send: (json: string) => void, server?: number): void {
  const s = usePlanStore.getState();
  if (s.dragBase) {
    if (now - lastSent < EVERY_MS) return;
    // Under fog of war the frames go to every member: only figures every side sees move live (the rest land when let go, by side).
    const teams = s.plan.teams.map((t) => t.id);
    const everyone = (f: { vis?: string[] }) => !fogActive(s.full ?? s.plan) || !f.vis || teams.every((t) => f.vis!.includes(t));
    const ids = [...new Set(s.selection.map((r) => r.split('#')[0]))].filter((id) => s.plan.figures.some((f) => f.id === id && everyone(f))).slice(0, MAX_ITEMS);
    if (!ids.length) return;
    // A figure held still mid-drag keeps getting frames: the others see it stop there (no carrying on).
    const frame = frameOf(ids);
    const json = JSON.stringify({ k: 'live', b: { ...frame, ...taken(server) } });
    lastSent = now;
    lastIds = ids;
    dragging = true;
    send(json);
  } else if (dragging) {
    dragging = false;
    // The last frame of the drag is where they were let go (a cancelled drag: where they went back to).
    send(JSON.stringify({ k: 'live', b: { ...frameOf(lastIds), ...taken(server), e: 1 } }));
    lastIds = [];
  }
}

/** When a frame was taken, by the server's clock (ms, whole), when known. */
const taken = (server: number | undefined) => (server !== undefined && Number.isFinite(server) ? { w: Math.round(server) } : {});

const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < 1e9;

/** The figures each member is dragging now, by member id: its drag's end lets go of these alone. */
const byMember = new Map<number, string[]>();

/**
 * A view message from member `from` that is a drag's frame: shown, and true; anything else: false (it goes to
 * the view sync). A frame says when it was taken by the server's clock: shown at that pace (`tactics/live.ts`).
 */
export function receiveBoardLive(from: number, json: string, now = performance.now()): boolean {
  if (!json.startsWith('{"k":"live"')) return false;
  let m: { b?: unknown };
  try {
    m = JSON.parse(json) as { b?: unknown };
  } catch {
    return true;
  }
  const b = m.b as { s?: unknown; f?: unknown } | null | undefined;
  if (b === null || b === undefined) {
    endLive(byMember.get(from) ?? [], now);
    byMember.delete(from);
    return true;
  }
  if (!num(b.s) || !Array.isArray(b.f)) return true;
  const items = b.f
    .slice(0, MAX_ITEMS)
    .filter((x): x is [string, number, number, number, number] => Array.isArray(x) && x.length === 5 && typeof x[0] === 'string' && x[0].length <= 64 && x.slice(1).every(num))
    .map(([id, x, y, z, yaw]) => ({ id, x, y, z, yaw }));
  byMember.set(from, [...new Set([...(byMember.get(from) ?? []), ...items.map((i) => i.id)])]);
  const w = (b as { w?: unknown }).w;
  noteLive(Math.round(b.s), items, now, typeof w === 'number' && Number.isFinite(w) && w > 0 ? w : undefined);
  // The drag's end: where they were let go is its last frame; shown there until the document has them there too.
  if ((b as { e?: unknown }).e === 1) {
    endLive(byMember.get(from) ?? [], now);
    byMember.delete(from);
  }
  return true;
}
