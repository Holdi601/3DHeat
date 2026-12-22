import { afterEach, describe, expect, it, vi } from 'vitest';

// The browser's storage, in memory.
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});
const { loadTeamTint, ringLevel, TEAM_TINT_DEFAULT, teamTintLevel } = await import('./teamTint');

describe('team colour on people', () => {
  afterEach(() => localStorage.removeItem('3dheat.teamTint'));

  it('is subtle where nobody chose: strong turned textured uniforms into the team colour all over', () => {
    expect(TEAM_TINT_DEFAULT).toBe('subtle');
    localStorage.removeItem('3dheat.teamTint');
    expect(loadTeamTint()).toBe('subtle');
    localStorage.setItem('3dheat.teamTint', 'nonsense');
    expect(loadTeamTint()).toBe('subtle');
  });

  it('keeps a choice', () => {
    for (const v of ['strong', 'subtle', 'off'] as const) {
      localStorage.setItem('3dheat.teamTint', v);
      expect(loadTeamTint()).toBe(v);
    }
  });

  it('keeps the ring under the feet at every strength', () => {
    expect([ringLevel(teamTintLevel('off')), ringLevel(teamTintLevel('subtle')), ringLevel(teamTintLevel('strong'))]).toEqual([1, 1, 2]);
  });
});
