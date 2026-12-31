/** What of the recordings loaded here may go to the others (`goesOut.ts`), as state. Its own module, without imports of the app, so anything can follow it. */

import { create } from 'zustand';

/** What is made out of recordings and shown to the others as it is, without the recordings themselves. */
export interface Out {
  kind: 'hits' | 'tiles' | 'live' | 'video' | 'place';
  key: string;
  /** How many matches (hits) or files (tiles) it is made of. */
  n: number;
}

/** What the host was asked for and answered in this session, by key; `waiting`: what would go out now. */
export const useGoesOut = create<{ answers: Record<string, boolean>; waiting: Record<string, Out> }>(() => ({ answers: {}, waiting: {} }));

/** What else is drawn in the view, as a key (the hits of the Vehicles tab, `vehicle/mass/client.ts`); '' for nothing. */
let shown: () => string = () => '';
export function sayShown(of: () => string): void {
  shown = of;
}
export const alsoShown = (): string => shown();

/** What the host says goes for everyone (`RoomState.open`): the data's need id, the laps' tag; the need id of its map, and whether that one's name may go. */
export const useHostOpen = create<{ data: string; laps: string; level: string; map: boolean }>(() => ({ data: '', laps: '', level: '', map: false }));

/** The host: the map on screen as the room calls it (`room.ts`), and whether it is shared. */
export const hostMap: { of: object | null; name: string; shared: boolean } = { of: null, name: '', shared: false };
