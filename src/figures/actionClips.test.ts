import { describe, expect, it } from 'vitest';
import { actionPose, OUT_S, type ClipAction } from './actionClips';
import type { PoseSet } from './clipFigure';

const set = (names: Record<string, { seconds: number; eventAt?: number; loop?: boolean }>): PoseSet =>
  ({ joints: 1, rows: 1, data: new Uint16Array(0), clips: Object.fromEntries(Object.entries(names).map(([n, c]) => [n, { loop: false, first: 0, keys: 2, ...c }])) }) as PoseSet;
const nameAt = (s: PoseSet, a: ClipAction[], t: number) => {
  const p = actionPose(s, a, t);
  return p && Object.keys(s.clips).find((n) => s.clips[n] === p.clip);
};

describe("a hero's own clips for what they do", () => {
  const s = set({ 'cast:hook': { seconds: 2, eventAt: 0.6 }, cast: { seconds: 1 }, 'channel:hold': { seconds: 1, loop: true }, 'release:gust': { seconds: 0.5 }, 'cast:gust': { seconds: 1, eventAt: 0.5 }, 'end:hold': { seconds: 0.4 }, 'active:form': { seconds: 1, loop: true }, attack: { seconds: 1, eventAt: 0.4 }, stun: { seconds: 1, loop: true } });

  it('begins at the recorded moment and lets go at the recorded one, as fast as that takes', () => {
    const hook: ClipAction = { kind: 'cast', ability: 'hook', from: 10, time: 10.3 };
    expect(actionPose(s, [hook], 9.99)).toBeNull();
    expect(actionPose(s, [hook], 10)!.at).toBeCloseTo(0);
    expect(actionPose(s, [hook], 10.15)!.at).toBeCloseTo(0.3);
    expect(actionPose(s, [hook], 10.3)!.at).toBeCloseTo(0.6);
    expect(actionPose(s, [hook], 11.01)).toBeNull();
  });

  it('without a recorded beginning still lets go at the recorded moment', () => {
    expect(actionPose(s, [{ kind: 'cast', ability: 'hook', time: 5 }], 5)!.at).toBeCloseTo(0.6);
  });

  it('goes from its cast into its release with nothing of standing between', () => {
    const gust: ClipAction = { kind: 'cast', ability: 'gust', from: 1, time: 1.5 };
    expect(nameAt(s, [gust], 1.4)).toBe('cast:gust');
    expect(nameAt(s, [gust], 1.55)).toBe('release:gust');
    expect(actionPose(s, [gust], 1.501)!.share).toBe(1);
  });

  it('holds a channel round and round to its recorded end, then plays its end', () => {
    const hold: ClipAction = { kind: 'channel', ability: 'hold', time: 2, until: 5 };
    expect(nameAt(s, [hold], 4.5)).toBe('channel:hold');
    expect(actionPose(s, [hold], 4.5)!.loops).toBe(true);
    expect(nameAt(s, [hold], 5.2)).toBe('end:hold');
    expect(actionPose(s, [hold], 5.5)).toBeNull();
  });

  it('stops where a cast was broken off', () => {
    const hook: ClipAction = { kind: 'cast', ability: 'hook', from: 1, time: 1.6, stopped: 1.3 };
    expect(actionPose(s, [hook], 1.25)).not.toBeNull();
    expect(actionPose(s, [hook], 1.3 + OUT_S + 0.01)).toBeNull();
  });

  it("an ability with a clip of its own never takes the general cast; one with none does", () => {
    expect(nameAt(s, [{ kind: 'cast', ability: 'form', time: 1, active: 4 }], 2)).toBe('active:form');
    expect(nameAt(s, [{ kind: 'cast', ability: 'unknown', time: 1 }], 1.5)).toBe('cast');
  });

  it('a stun outranks a cast, a cast a strike, whatever their order', () => {
    const all: ClipAction[] = [{ kind: 'stun', time: 1, until: 2 }, { kind: 'cast', ability: 'hook', time: 1.4 }, { kind: 'attack', time: 1.5 }];
    expect(nameAt(s, all, 1.5)).toBe('stun');
    expect(nameAt(s, all.slice(1).reverse(), 1.5)).toBe('cast:hook');
  });

  it('is the same at a moment however it was come to', () => {
    const a: ClipAction[] = [{ kind: 'channel', ability: 'hold', time: 2, until: 5 }, { kind: 'cast', ability: 'gust', from: 5.2, time: 5.6 }];
    const times = Array.from({ length: 80 }, (_, i) => 1.5 + i * 0.07);
    const on = times.map((t) => JSON.stringify(actionPose(s, a, t)));
    expect([...times].reverse().map((t) => JSON.stringify(actionPose(s, a, t))).reverse()).toEqual(on);
  });
});
