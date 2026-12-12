/**
 * Works out a movement map's times from a start over the whole map off the
 * main thread (`store.ts`): a large map takes tens of milliseconds, more
 * than a frame.
 */

import type { MoveMap } from "./format";
import { fieldFor, type MoveFrom } from "./query";
import type { MoveField, MoveProfile } from "./route";

export type MoveRequest =
  | { type: "map"; key: string; map: MoveMap }
  | {
      type: "field";
      id: number;
      key: string;
      from: MoveFrom;
      profile: MoveProfile;
    };
export type MoveReply =
  | { type: "field"; id: number; field: MoveField }
  | { type: "error"; id: number; message: string };

const maps = new Map<string, MoveMap>();

self.onmessage = (e: MessageEvent<MoveRequest>) => {
  const m = e.data;
  if (m.type === "map") {
    maps.set(m.key, m.map);
    return;
  }
  const map = maps.get(m.key);
  if (!map) {
    (self as unknown as Worker).postMessage({
      type: "error",
      id: m.id,
      message: "movement map not loaded",
    } satisfies MoveReply);
    return;
  }
  try {
    const field = fieldFor(map, m.from, m.profile);
    (self as unknown as Worker).postMessage(
      { type: "field", id: m.id, field } satisfies MoveReply,
      [field.t.buffer, field.prev.buffer],
    );
  } catch (err) {
    (self as unknown as Worker).postMessage({
      type: "error",
      id: m.id,
      message: (err as Error).message,
    } satisfies MoveReply);
  }
};
