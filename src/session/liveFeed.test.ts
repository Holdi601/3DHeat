/** The host's live game reaching a member: its info message starts the session there; nobody else's does. */

import { afterEach, describe, expect, it } from 'vitest';
import { closeLive, useLive } from '../live/live';
import { clearLiveFeed, receiveLiveAsk, receiveLiveFeed } from './liveFeed';

const info = { id: 'S/1', game: 'Probe Game', adapter: 'probe', source: '', multiplayer: true, started: 1, hints: {}, meta: {}, geo: null, mapImage: false };
const livi = (extra: Record<string, unknown> = {}) => JSON.stringify({ k: 'livi', s: 'S/1', i: info, n: 10, ...extra });

afterEach(() => {
  clearLiveFeed();
  closeLive();
  useLive.setState({ fromHost: false, sessions: {}, watching: null });
});

describe('live feed, a member', () => {
  it('takes every message of the live keys, and nothing else', () => {
    expect(receiveLiveFeed(2, livi(), 9)).toBe(true);
    expect(receiveLiveFeed(2, JSON.stringify({ k: 'live', s: 'S/1', f: 0, t: 1, z: '' }), 9)).toBe(true);
    expect(receiveLiveFeed(2, JSON.stringify({ k: 'mdraw', p: [] }), 9)).toBe(false);
    expect(receiveLiveAsk(2, JSON.stringify({ k: 'livw', s: 'S/1', n: 0 }), false)).toBe(true);
    expect(receiveLiveAsk(2, JSON.stringify({ watch: true }), false)).toBe(false);
  });

  it("the host's info starts its session here, watched at once", () => {
    expect(receiveLiveFeed(9, livi(), 9)).toBe(true);
    const st = useLive.getState();
    expect(st.fromHost).toBe(true);
    expect(st.open).toBe(true);
    expect(Object.keys(st.sessions)).toEqual(['S/1']);
    expect(st.watching).toBe('S/1');
  });

  it("another member's info is not the host's", () => {
    receiveLiveFeed(4, livi(), 9);
    expect(useLive.getState().sessions).toEqual({});
  });

  it('the end of the host\'s session ends it here', () => {
    receiveLiveFeed(9, livi(), 9);
    receiveLiveFeed(9, livi({ e: 1 }), 9);
    expect(useLive.getState().sessions['S/1']?.ended).toBe(true);
  });
});
