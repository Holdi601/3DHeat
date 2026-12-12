// FB12-R stability: `coreTeamMap` waited on the core without a limit; a core that never answered held the dataset's
// chunks (and the view) for good. Now it gives up after TEAM_MAP_TIMEOUT_MS, says so, reports it, and asks again later.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const call = vi.fn();
const reportProblem = vi.fn(() => Promise.resolve(null));

vi.mock('./core', async (orig) => ({
  ...(await orig<typeof import('./core')>()),
  coreEndpoint: () => Promise.resolve({ url: 'http://core.test/v1', key: '' }),
  call: (...a: unknown[]) => call(...a),
}));
vi.mock('../teamSides', async (orig) => ({
  ...(await orig<typeof import('../teamSides')>()),
  teamMapOf: () => ({ parts: [{ session: 0, round: 0, teams: [1, 2] }], fallback: 0 }),
}));
vi.mock('../../crash/capture', () => ({ reportProblem }));

const { coreTeamMap, TEAM_MAP_TIMEOUT_MS } = await import('./build');

const dataset = () => ({ native: { handle: 7 } }) as unknown as Parameters<typeof coreTeamMap>[0];

describe('coreTeamMap time-out', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    call.mockReset();
    reportProblem.mockClear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('gives up on a core that never answers, reports it, and asks again next time', async () => {
    call.mockImplementation(() => new Promise(() => {}));
    const ds = dataset();
    const first = coreTeamMap(ds);
    let value: number | null = null;
    void first.then((v) => (value = v));
    await vi.advanceTimersByTimeAsync(TEAM_MAP_TIMEOUT_MS - 100);
    expect(value).toBeNull();
    await vi.advanceTimersByTimeAsync(200);
    expect(value).toBe(0);
    expect(reportProblem).toHaveBeenCalledWith('error', 'warning', expect.stringContaining('team map'), expect.objectContaining({ name: 'CoreTimeout' }));
    // The cached answer was dropped: the next call asks the core again, and gets its id.
    call.mockImplementation(() => Promise.resolve({}));
    const second = await coreTeamMap(ds);
    expect(second).toBeGreaterThan(0);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('an answer in time is kept and nothing is reported', async () => {
    call.mockImplementation(() => Promise.resolve({}));
    const ds = dataset();
    const id = await coreTeamMap(ds);
    expect(id).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(TEAM_MAP_TIMEOUT_MS * 2);
    expect(await coreTeamMap(ds)).toBe(id);
    expect(call).toHaveBeenCalledTimes(1);
    expect(reportProblem).not.toHaveBeenCalled();
  });

  it('a core that refuses gives 0 at once, without waiting for the time-out', async () => {
    call.mockImplementation(() => Promise.reject(new Error('refused')));
    expect(await coreTeamMap(dataset())).toBe(0);
    expect(reportProblem).not.toHaveBeenCalled();
  });
});
