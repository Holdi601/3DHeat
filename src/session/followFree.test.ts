import { afterEach, describe, expect, it, vi } from 'vitest';
import { freesCamera, handTookCamera } from './followFree';
import { useSessionStore } from './store';
import { session } from './client';
import { followsHost } from './video';

// The session client's notices and timers run on the window.
vi.stubGlobal('window', globalThis);

const joined = (p: Partial<ReturnType<typeof useSessionStore.getState>> = {}) =>
  useSessionStore.getState().patch({
    state: 'joined',
    me: 2,
    role: 'viewer',
    members: [
      { id: 1, name: 'Host', role: 'host', muted: false, mutedUntil: 0, connected: true, side: 0, maker: false, fogOwner: false },
      { id: 2, name: 'Me', role: 'viewer', muted: false, mutedUntil: 0, connected: true, side: 0, maker: false, fogOwner: false },
    ] as never,
    ...p,
  });

afterEach(() => useSessionStore.getState().patch({ state: 'off', followPeer: null, followSource: null, peek: null, follow: { mode: 'off', leader: 0 }, sync: { on: true, own: [], ask: true, camera: false } }));

describe('following is a choice, never a lock (user test 2026-12-12, S5)', () => {
  it('nobody follows the host by default', () => {
    expect(useSessionStore.getState().sync.camera).toBe(false);
    expect(useSessionStore.getState().followPeer).toBe(null);
  });

  it('any camera input since the follow began takes the camera back, input before it does not', () => {
    // A key, a drag that moved, the wheel, a touch, the pad: all stamp `cameraHandAt`.
    expect(handTookCamera(1000, 1000.5)).toBe(true);
    expect(handTookCamera(1000, 5000)).toBe(true);
    // Before the follow began (the camera flown, then "Follow" clicked), or never.
    expect(handTookCamera(1000, 999)).toBe(false);
    expect(handTookCamera(1000, 1000)).toBe(false);
    expect(handTookCamera(1000, -Infinity)).toBe(false);
  });

  it('Esc frees the camera; Esc with a modifier or another key does not', () => {
    expect(freesCamera({ key: 'Escape' })).toBe(true);
    expect(freesCamera({ key: 'Escape', ctrlKey: true })).toBe(false);
    expect(freesCamera({ key: 'u' })).toBe(false);
  });

  it('"Free camera" lets go of every kind of follow, and full sync does not take the camera again', () => {
    for (const source of ['session', 'peer', 'sync'] as const) {
      joined({ followPeer: 1, followSource: source, follow: { mode: 'follow', leader: 1 }, sync: { on: true, own: [], ask: true, camera: source === 'sync' } });
      expect(session.freeCamera()).toBe(true);
      const st = useSessionStore.getState();
      expect(st.followPeer).toBe(null);
      expect(st.notice).toBe('followFreed');
      // The camera sync that started it is off now: the next tick does not follow the host again.
      expect(st.sync.camera).toBe(false);
      // The host's "follow me" is answered: a reconnect's repeat of it does not ask (or lock) again.
      if (source === 'session') expect(st.followAnswered).toBe(1);
    }
    // Nothing followed: nothing to free.
    expect(session.freeCamera()).toBe(false);
  });

  it('looking through someone\'s eyes: camera input frees the camera, their view stays until "Back"', () => {
    joined({ peek: 1, followPeer: 1, followSource: 'peek' });
    expect(session.freeCamera()).toBe(true);
    expect(useSessionStore.getState().followPeer).toBe(null);
    expect(useSessionStore.getState().peek).toBe(1);
  });

  it('an "enforced" follow (older viewers, old session files) never shows the host\'s picture by itself', () => {
    joined({ follow: { mode: 'enforce', leader: 1 }, followPeer: null });
    expect(followsHost()).toBe(false);
    joined({ followPeer: 1, followSource: 'session' });
    expect(followsHost()).toBe(true);
  });
});
