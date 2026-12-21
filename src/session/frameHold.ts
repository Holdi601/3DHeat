/**
 * Members on an older 3DHeat, and a game whose world it draws in mirror image
 * (`data/frames.ts`): a place of theirs is another place here. While such a
 * game is on the host's screen its shared data and places are held back
 * between the two, everything else goes on, and the members are told who has
 * to update:
 *
 * - The host's viewer is new: its server does it (`held` in
 *   native/crates/session/src/session.rs), by the mark each viewer sends in
 *   its hello. The older member's viewer cannot say so, so the host's does.
 * - The host's is older: a new member's viewer holds back by itself what
 *   comes from the session and what it would send (`client.ts`).
 *
 * Its own module so the connection and the room need not import each other.
 */

import { create } from 'zustand';
import { FRAME_MARK, levelGame, mirroredGame, type MirroredGame } from '../data/frames';
import type { SessionMember } from './store';

interface FrameHold {
  /** The host's 3DHeat is older: what is shared of its game is held back from this viewer. */
  held: boolean;
  /** The game it is about. */
  game: MirroredGame | null;
}

export const useFrameHold = create<FrameHold>(() => ({ held: false, game: null }));

/** The part of the host's room read here (`room.ts` RoomState). */
export interface RoomGame {
  turned?: string;
  level: string;
  needs: { id: string; kind: string; name: string; game: string }[];
}

/** The mirrored game the host shows: as its room says, else (an older host's) by its map's and laps' game; null for any other. */
export function roomGame(room: RoomGame): MirroredGame | null {
  if (room.turned) return mirroredGame(room.turned);
  for (const n of room.needs) {
    const g = (n.kind === 'level' && n.id === room.level) || n.kind === 'laps' ? (mirroredGame(n.game) ?? (n.kind === 'level' ? levelGame(n.name) : null)) : null;
    if (g) return g;
  }
  return null;
}

const behind = (m: SessionMember) => m.frame !== FRAME_MARK;

/** What is held back from this viewer: only a member's on an older host's session. `scene`: the mirrored game on its own screen. */
export function holdOf(role: string | null, members: readonly SessionMember[], room: RoomGame, scene: MirroredGame | null): FrameHold {
  const host = members.find((m) => m.role === 'host');
  const game = roomGame(room) ?? scene;
  return { held: role !== null && role !== 'host' && !!host && behind(host) && game !== null, game };
}

/** The names of the members on an older 3DHeat from whom this game is held back; none while another game is shown. */
export function membersBehind(members: readonly SessionMember[], me: number, room: RoomGame): string[] {
  if (!room.turned || !mirroredGame(room.turned)) return [];
  return members.filter((m) => m.connected && m.id !== me && behind(m)).map((m) => m.name);
}
