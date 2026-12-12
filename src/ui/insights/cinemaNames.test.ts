import { describe, expect, it } from 'vitest';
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
});
