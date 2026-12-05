import { describe, expect, it, vi } from "vitest";
import { appSlices } from "./viewSlices";
import { useStore } from "../state/store";
import type { Engine } from "../render/engine";
import type { Dataset } from "../state/types";

/** An engine that has drawn up to seek `shown`, its last frame at `playhead`. */
function fakeEngine(shown: number, playhead: number): Engine {
  return {
    seekShown: shown,
    glideTarget: null,
    sessionClock: null,
    live: { playhead },
  } as unknown as Engine;
}

describe("the play clock", () => {
  it("reads a seek not drawn yet as the time sought, inside the range played", () => {
    // Only what the clock reads: the store's own subscribers (bounds, volumes) are not part of this.
    const state = {
      ...useStore.getState(),
      dataset: { timeRange: [0, 600] } as unknown as Dataset,
      mode: "heat-simple",
      timeline: {
        ...useStore.getState().timeline,
        playhead: 250,
        seekNonce: 3,
      },
    };
    vi.spyOn(useStore, "getState").mockReturnValue(state as never);
    const seek = (t: number) =>
      (state.timeline = {
        ...state.timeline,
        playhead: t,
        seekNonce: state.timeline.seekNonce + 1,
      });
    let e = fakeEngine(3, 250);
    const play = appSlices(() => e).find((s) => s.key === "play")!;
    expect(play.clock!.time()).toBe(250);
    // Sought and played in one go, before the next frame: the line starts where it was sought, not where the frame left it.
    seek(40);
    expect(play.clock!.time()).toBe(40);
    // Past the end: where the frame will put it.
    seek(900);
    expect(play.clock!.time()).toBe(600);
    // Drawn: the frame's own.
    e = fakeEngine(5, 599);
    expect(play.clock!.time()).toBe(599);
  });
});
