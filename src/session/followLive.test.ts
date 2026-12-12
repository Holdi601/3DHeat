import { beforeEach, describe, expect, it, vi } from 'vitest';
import { camJson, clearFollowLive, EVERY_MS, followLiveTick, KEEP_MS, leaderFollow, mirrorLeader, mirroring, myCamFollow, ownChange, readCam, receiveFollowLive, releaseMirror, type CamFollow } from './followLive';
import { useReplayStore } from '../state/replayStore';
import { useRaceStore } from '../state/raceStore';
import { useStore } from '../state/store';
import type { Dataset } from '../state/types';

const withPeople = (labels: string[]) => vi.spyOn(useStore, 'getState').mockReturnValue({ ...useStore.getState(), dataset: { personLabels: labels } as unknown as Dataset });
const cam = (p: Partial<CamFollow> = {}): CamFollow => ({ person: 'Cleo', unit: 'u7', mode: 'cockpit', distance: 80, target: null, lap: null, ...p });

beforeEach(() => {
  clearFollowLive();
  useReplayStore.setState({ follow: null, followUnit: null, target: null, followMode: 'chase', followDistance: 60 });
  useRaceStore.setState({ follow: null });
});

describe('what a camera follows travels with the camera (S5)', () => {
  it('reads back what it sends, and nothing else', () => {
    expect(readCam(camJson(cam()))).toEqual(cam());
    expect(readCam(camJson(cam({ person: null, unit: null })))).toMatchObject({ person: null, lap: null });
    expect(readCam('{"k":"meas","p":[]}')).toBeUndefined();
    // Nonsense: a mode it does not know, a far distance, a huge name.
    expect(readCam('{"k":"cam","p":"A","u":"u","m":"warp","d":1e9,"l":"' + 'x'.repeat(300) + '"}')).toMatchObject({ mode: 'chase', distance: 20000, lap: null });
  });

  it('says a change at once (at most every 200 ms), then now and then while following, and "nothing" a few times', () => {
    const sent: string[] = [];
    const send = (j: string) => sent.push(j);
    // Nothing followed and nothing said yet: silence.
    followLiveTick(0, myCamFollow(), send);
    expect(sent).toEqual([]);
    followLiveTick(100, cam(), send);
    expect(sent.length).toBe(1);
    // Unchanged: again only after KEEP_MS.
    followLiveTick(100 + KEEP_MS - 1, cam(), send);
    expect(sent.length).toBe(1);
    followLiveTick(100 + KEEP_MS, cam(), send);
    expect(sent.length).toBe(2);
    // Changed twice quickly: the second waits EVERY_MS.
    const t = 100 + KEEP_MS;
    followLiveTick(t + 10, cam({ unit: 'u8' }), send);
    expect(sent.length).toBe(2);
    followLiveTick(t + EVERY_MS, cam({ unit: 'u8' }), send);
    expect(sent.length).toBe(3);
    // Let go: said, and twice more (a lost one would leave followers on the unit), then silence.
    const none = cam({ person: null, unit: null });
    let at = t + 2 * EVERY_MS;
    for (let i = 0; i < 40; i++, at += 100) followLiveTick(at, none, send);
    expect(sent.slice(3)).toEqual(['{"k":"cam","e":1}', '{"k":"cam","e":1}', '{"k":"cam","e":1}']);
  });

  it('keeps what each member\'s camera follows, by member', () => {
    expect(receiveFollowLive(5, camJson(cam()))).toBe(true);
    expect(receiveFollowLive(5, '{"k":"meas"}')).toBe(false);
    expect(leaderFollow(5)).toMatchObject({ unit: 'u7' });
    receiveFollowLive(5, camJson(cam({ person: null, unit: null })));
    expect(leaderFollow(5)).toBeNull();
    expect(leaderFollow(6)).toBeNull();
  });

  it('a follower follows the same unit on its own engine, by name and unit, and lets go of it when the follow ends', () => {
    withPeople(['Anna', 'Ben', 'Cleo']);
    expect(mirrorLeader(cam())).toBe(true);
    const r = useReplayStore.getState();
    expect([r.follow, r.followUnit, r.followMode, r.followDistance]).toEqual([2, 'u7', 'cockpit', 80]);
    expect(ownChange()).toBe(false);
    // The leader lets go: so does the follower.
    expect(mirrorLeader(null)).toBe(false);
    expect(useReplayStore.getState().follow).toBeNull();
    // The leader chases a car in the race view.
    mirrorLeader(cam({ person: null, unit: null, lap: 'lap-3' }));
    expect(useRaceStore.getState().follow).toBe('lap-3');
    releaseMirror();
    expect(useRaceStore.getState().follow).toBeNull();
    expect(mirroring()).toBe(false);
  });

  it('the same unit in another of its lives here is kept; a unit picked by hand is the camera taken back', () => {
    withPeople(['Anna', 'Ben', 'Cleo', 'Cleo (2)']);
    mirrorLeader(cam());
    // The unit's next life here (`ReplayOverlay` moves the follow on): still the mirror's.
    useReplayStore.setState({ follow: 3 });
    mirrorLeader(cam());
    expect(useReplayStore.getState().follow).toBe(3);
    expect(ownChange()).toBe(false);
    // Picked another unit by hand.
    useReplayStore.setState({ follow: 0, followUnit: 'u1' });
    expect(ownChange()).toBe(true);
    // Released: what was picked by hand stays.
    releaseMirror();
    expect(useReplayStore.getState().followUnit).toBe('u1');
  });

  it('someone not in this data is not followed (the camera stays free)', () => {
    withPeople(['Anna']);
    expect(mirrorLeader(cam({ person: 'Nobody', unit: 'u9' }))).toBe(false);
    expect(useReplayStore.getState().follow).toBeNull();
  });
});
