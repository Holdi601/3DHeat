/** What of the recordings loaded here may go to the others (`goesOut.ts`), as state. Its own module, without imports of the app, so anything can follow it. */

import { create } from 'zustand';

/** What is made out of recordings and shown to the others as it is, without the recordings themselves. */
export interface Out {
  kind: 'hits' | 'tiles' | 'live' | 'video';
  key: string;
  /** How many matches (hits) or files (tiles) it is made of. */
  n: number;
}

/** What the host was asked for and answered in this session, by key; `waiting`: what would go out now. */
export const useGoesOut = create<{ answers: Record<string, boolean>; waiting: Record<string, Out> }>(() => ({ answers: {}, waiting: {} }));

/** What the host says goes for everyone (`RoomState.open`): the data's need id, the laps' tag. */
export const useHostOpen = create<{ data: string; laps: string }>(() => ({ data: '', laps: '' }));
