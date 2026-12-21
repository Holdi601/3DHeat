// "I want to change the map but it doesn't do it - 3DHeat is stuck on Berlin" (2026-12-20): a level asked for by a
// restored workspace waited for a level panel, and once one opened it was loaded over the map just picked.
import { beforeEach, describe, expect, it } from 'vitest';
import { requestLevel, settleByLevel, takeLevelRequest, useLevelRequest } from './levelRequest';

describe('a waiting level request and a level put on screen', () => {
  beforeEach(() => requestLevel('avg_berlin.glb'));

  it('another level picked ends the request: a panel opened later loads nothing over it', () => {
    settleByLevel('avg_stalingrad.glb');
    const s = useLevelRequest.getState();
    expect(s.status).toBe('idle');
    expect(takeLevelRequest(s.nonce)).toBe(false);
  });

  it('the level asked for, come by itself (the automatic level), is the request done', () => {
    settleByLevel('avg_berlin');
    expect(useLevelRequest.getState().status).toBe('loaded');
  });

  it('a request a panel already took is left to it', () => {
    const n = useLevelRequest.getState().nonce;
    expect(takeLevelRequest(n)).toBe(true);
    settleByLevel('avg_stalingrad.glb');
    expect(useLevelRequest.getState().status).toBe('loading');
  });
});

describe('another map than the data\'s', () => {
  it('is said (never put back by itself), unless the data is kept on it', async () => {
    const { levelMismatch } = await import('../ui/panels/levelMismatch');
    expect(levelMismatch('avg_berlin', 'avg_berlin.glb', null)).toBe(false);
    expect(levelMismatch('avg_berlin', 'avg_stalingrad.glb', null)).toBe(true);
    expect(levelMismatch('avg_berlin', 'avg_stalingrad.glb', 'avg_stalingrad.glb')).toBe(false);
    expect(levelMismatch(null, 'avg_stalingrad.glb', null)).toBe(false);
    // The same map, written by a file's rules: spaces, hyphens, marks.
    for (const [map, file] of [
      ['Kafe Dostoyevsky', 'r6_Kafe-Dostoyevsky.glb'],
      ['Nighthaven Labs', 'r6_Nighthaven-Labs.glb'],
      ["Admiral's Bay", 'admirals_bay.glb'],
      ['Fjällräven', 'fjallraven.glb'],
      ['maps/de_dust2', 'de_dust2.glb'],
    ])
      expect(levelMismatch(map, file, null), map).toBe(false);
    expect(levelMismatch('Stadium Alpha', 'r6_Stadium-Bravo.glb', null)).toBe(true);
  });
});
