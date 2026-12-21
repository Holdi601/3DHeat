import { beforeEach, describe, expect, it, vi } from 'vitest';

const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});

const { NO_GAME, dropOldMirror, mirrorKey, savedMirror, saveMirror } = await import('./axisMirror');
const { useStore } = await import('./store');

const OFF = { x: false, y: false, z: false };
const Z = { x: false, y: false, z: true };

beforeEach(() => {
  kept.clear();
  useStore.getState().setMirrorGame('none');
  useStore.getState().setMirrorGame(NO_GAME);
});

describe('"Invert world axis" for each game', () => {
  it('keeps one choice per game, and one for tables that name none', () => {
    saveMirror('cs2', Z);
    saveMirror(NO_GAME, { x: true, y: false, z: false });
    expect([savedMirror('cs2'), savedMirror('dcs'), savedMirror(NO_GAME).x]).toEqual([Z, OFF, true]);
    saveMirror('cs2', OFF);
    expect(savedMirror('cs2')).toEqual(OFF);
    expect(kept.get('heat3d.mirror.games')).toBe(JSON.stringify({ [NO_GAME]: { x: true, y: false, z: false } }));
  });

  it('knows a game by what a table calls itself', () => {
    expect([mirrorKey(null), mirrorKey(''), mirrorKey('r6'), mirrorKey('r6-replay')]).toEqual([NO_GAME, NO_GAME, 'r6', 'r6']);
  });

  it('changes with the game on screen and is saved for that one only', () => {
    const st = useStore.getState();
    st.setMirrorGame('mygame');
    st.patchCamera({ mirror: Z });
    expect(useStore.getState().camera.mirror).toEqual(Z);
    st.setMirrorGame('r6');
    expect(useStore.getState().camera.mirror).toEqual(OFF);
    st.setMirrorGame('mygame');
    expect(useStore.getState().camera.mirror).toEqual(Z);
  });

  it('drops the one choice for every game once, and says so only where an axis was on', () => {
    expect(dropOldMirror()).toBe(false);
    kept.set('heat3d.mirror', JSON.stringify(OFF));
    expect([dropOldMirror(), kept.has('heat3d.mirror')]).toEqual([false, false]);
    kept.set('heat3d.mirror', JSON.stringify(Z));
    expect([dropOldMirror(), dropOldMirror(), kept.has('heat3d.mirror')]).toEqual([true, false, false]);
    expect([savedMirror('r6'), savedMirror(NO_GAME)]).toEqual([OFF, OFF]);
    kept.set('heat3d.mirror', '{broken');
    expect([dropOldMirror(), kept.has('heat3d.mirror')]).toEqual([false, false]);
  });
});
