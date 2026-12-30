/** Works out who is first where (`firstThere.ts`) off the main thread. */

import type { MoveMap } from "./format";
import { firstThere, type Arrival } from "./firstThere";

export interface FirstRequest {
  id: number;
  /** Once a map: the worker keeps it. */
  map?: MoveMap;
  cls: string;
  knife: boolean;
}
export interface FirstReply {
  id: number;
  list: Arrival[];
}

let map: MoveMap | null = null;

self.onmessage = (e: MessageEvent<FirstRequest>) => {
  if (e.data.map) map = e.data.map;
  const list = map ? firstThere(map, e.data.cls, e.data.knife) : [];
  (self as unknown as Worker).postMessage({ id: e.data.id, list } satisfies FirstReply);
};
