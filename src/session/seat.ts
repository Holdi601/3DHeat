/**
 * The side this viewer plays in a session, and the mission maker view: a
 * shared document under fog of war (`fog` in its own fields, entities with
 * `vis`) is sent by the server to each member as their side sees it
 * (native/crates/session/src/fog.rs). The mission maker view shows the whole
 * mission; the server allows it to the host and to whoever opened the
 * mission. Outside a session this does nothing.
 */

import { session } from './client';
import { useSessionStore, type SessionMember } from './store';

/** Plays `side` (a plan team's id; null: none), with the whole mission shown or not. */
export function setSeat(side: string | null, maker: boolean): void {
  const want = { side: side ?? '', maker };
  const st = useSessionStore.getState();
  if (st.state === 'off' || st.state === 'closed') return;
  st.patch({ wantSeat: want });
  session.request({ case: 'seat', value: want }, 'seat');
}

/** This viewer's seat as the server has it (the roster's); null outside a session. */
export function mySeat(): { side: string; maker: boolean; fogOwner: boolean } | null {
  const st = useSessionStore.getState();
  const m = st.members.find((x) => x.id === st.me);
  return m ? { side: m.side ?? '', maker: !!m.maker, fogOwner: !!m.fogOwner } : null;
}

/** The members in the mission maker view. */
export function makers(members: SessionMember[]): SessionMember[] {
  return members.filter((m) => m.connected && m.maker);
}
