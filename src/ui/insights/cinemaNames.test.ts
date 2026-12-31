import { describe, expect, it } from 'vitest';
import type { CastSource } from '../../insights/cast/source';
import { tracksOf } from './CasterCinema';
import { castTracks, namedByCaster, useCinema } from './cinemaStore';

describe("the caster's tags and the replay's labels (FB12-M4)", () => {
  it("leaves a filmed unit's name to the caster's tag, once", () => {
    castTracks.clear();
    castTracks.add(7);
    useCinema.setState({ moment: { kind: 'multiKill' } as never });
    expect(namedByCaster(7)).toBe(true);
    expect(namedByCaster(8)).toBe(false);
    // Not filming: every unit keeps its own label.
    useCinema.setState({ moment: null });
    expect(namedByCaster(7)).toBe(false);
    castTracks.clear();
  });

  it('keeps the one shot in its own place where the killer has none in the recording', () => {
    // Player 0 (a battery off the map) has no unit; player 1 is track 5.
    const src = { players: [{ units: [] }, { units: [0] }], units: { units: [{ persons: [5] }] }, span: new Map([[5, [0, 60]]]) } as unknown as CastSource;
    expect(tracksOf(src, [{ player: 0 }, { player: 1 }], 30)).toEqual([-1, 5]);
  });
});
