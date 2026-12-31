/** Opening a game's own replay, step by step: converted and shown, its add-on fetched first, stopped, failed, and in a browser. */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => vi.stubGlobal('window', { setTimeout, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true }));
const h = vi.hoisted(() => ({ app: true, tokens: ['f1'] as Array<string | null>, opened: [] as unknown[] }));
vi.mock('../data/native/core', async (real) => ({ ...(await real<object>()), inNativeApp: () => h.app }));
vi.mock('../data/native/files', async (real) => ({ ...(await real<object>()), nativeTokens: async () => h.tokens }));
vi.mock('../library/open', () => ({ openHere: async (...a: unknown[]) => void h.opened.push(a) }));

import { setLanguage } from '../i18n';
import { lib, type Brought, type Job } from '../library/api';
import { useGames } from '../plugins/gamesStore';
import { useToasts } from '../ui/shell/kit';
import { addAndOpen, answerFetch, closeOpening, LOOK, openReplays, openUnconverted, stepWords, stopOpening, useOpening } from './openReplay';

const demo = (name = 'made-up.dem') => new File(['made up'], name);
const item = (state: Brought['state'], over: Partial<Brought> = {}): Brought => ({ id: 7, name: 'made-up.dem', game: 'cs2', state, extractor: 'heat3d-cs2', ...over });
const job = (state: Job['state'], over: Partial<Job> = {}) => ({ id: 1, kind: 'convert', item: 7, state, progress: null, message: null, hint: null, ...over }) as Job;
/** The queue's answers, one a look; the last one stays. */
function queue(...looks: Job[][]) {
  vi.spyOn(lib, 'jobs').mockImplementation(async () => ({ jobs: looks.length > 1 ? looks.shift()! : looks[0], counts: {}, paused: false, limit: 1, running: 1 }));
}
const now = () => useOpening.getState().now;
const files = { files: [{ id: 8, name: 'm.3dheat', size: 1, kind: 'match' as const }], skipped: [] };

beforeEach(async () => {
  vi.restoreAllMocks();
  await setLanguage('en');
  Object.assign(h, { app: true, tokens: ['f1'], opened: [] });
  LOOK.ms = 1;
  useOpening.setState({ now: null });
  useToasts.setState({ list: [] });
  vi.spyOn(lib, 'open').mockResolvedValue(files);
});

describe("a game's own replay, opened", () => {
  it('is converted and then shown', async () => {
    const bring = vi.spyOn(lib, 'bring').mockResolvedValue({ items: [item('converting')] });
    const seen: string[] = [];
    const stop = useOpening.subscribe((s) => s.now && seen.push(s.now.step.is));
    queue([job('queued')], [job('running', { progress: 0.5 })], [job('done')]);
    await openReplays([demo()]);
    stop();
    expect(bring).toHaveBeenCalledWith({ tokens: ['f1'] });
    expect([...new Set(seen)]).toEqual(['looking', 'converting']);
    expect(h.opened).toEqual([[[7], 'view', true]]);
    expect(now()).toBeNull();
  });

  it('is shown at once when it was converted before', async () => {
    vi.spyOn(lib, 'bring').mockResolvedValue({ items: [item('ready')] });
    await openReplays([demo()]);
    expect(h.opened).toHaveLength(1);
  });

  it('says what went wrong, and is not opened', async () => {
    vi.spyOn(lib, 'bring').mockResolvedValue({ items: [item('converting')] });
    queue([job('failed', { message: 'not a replay' })]);
    await openReplays([demo()]);
    expect(now()?.step).toEqual({ is: 'failed', why: 'not a replay', hint: null });
    expect(h.opened).toEqual([]);
  });

  it('that becomes nothing does not go round in circles', async () => {
    const bring = vi.spyOn(lib, 'bring').mockResolvedValue({ items: [item('converting')] });
    vi.spyOn(lib, 'open').mockResolvedValue({ files: [], skipped: [] });
    queue([job('done')]);
    await openReplays([demo()]);
    expect(now()?.step.is).toBe('failed');
    expect(bring).toHaveBeenCalledTimes(1);
  });

  it('goes on when its window is closed, and a line says when it is ready', async () => {
    vi.spyOn(lib, 'bring').mockResolvedValue({ items: [item('converting')] });
    let k = 0;
    vi.spyOn(lib, 'jobs').mockImplementation(async () => {
      if (++k === 2) closeOpening();
      return { jobs: [job(k < 4 ? 'running' : 'done')], counts: {}, paused: false, limit: 1, running: 1 };
    });
    await openReplays([demo()]);
    expect(h.opened).toEqual([]);
    const [line] = useToasts.getState().list;
    expect(line.text).toBe('made-up.dem is ready.');
    line.action!.run();
    expect(h.opened).toHaveLength(1);
  });

  it('can be stopped: its conversion ends too', async () => {
    vi.spyOn(lib, 'bring').mockResolvedValue({ items: [item('converting')] });
    const cancel = vi.spyOn(lib, 'cancelJob').mockResolvedValue(undefined as never);
    let k = 0;
    vi.spyOn(lib, 'jobs').mockImplementation(async () => {
      if (++k === 3) void stopOpening();
      return { jobs: [job('running')], counts: {}, paused: false, limit: 1, running: 1 };
    });
    await openReplays([demo()]);
    expect(cancel).toHaveBeenCalledWith(1);
    expect(now()).toBeNull();
    expect(h.opened).toEqual([]);
  });

  it("offers its game's add-on where that is missing, adds it and goes on", async () => {
    vi.spyOn(lib, 'bring').mockResolvedValueOnce({ items: [item('needs')] }).mockResolvedValue({ items: [item('ready')] });
    vi.spyOn(lib, 'reloadExtractors').mockResolvedValue(undefined as never);
    await openReplays([demo()]);
    expect(now()?.step).toEqual({ is: 'needs', plugins: ['cs2'] });
    expect(stepWords(now()!.step, 1)).toContain('Counter-Strike 2');
    const act = vi.fn(async () => undefined);
    useGames.setState({ act, reload: async () => ({ plugins: [{ id: 'cs2', installed: true, programs: [], updates: [] }] }) as never });
    await addAndOpen('cs2');
    // Not all its maps at once: they would keep the computer busy for hours.
    expect(act).toHaveBeenCalledWith('POST', '/plugins/setup', { plugins: ['cs2'], extract: false });
    expect(h.opened).toHaveLength(1);
  });

  const wants = (parts: Array<[string, string, number]>, optional = false) =>
    `download:${JSON.stringify({ bytes: parts.reduce((x, y) => x + y[2], 0), disk: 0, folder: 'D:/games', optional, parts: parts.map(([what, name, bytes]) => ({ what, name, bytes })) })}`;

  it('asks before the plugin downloads something, once for all, with the size, and goes on when it may', async () => {
    vi.spyOn(lib, 'bring').mockResolvedValue({ items: [item('converting'), item('converting', { id: 8 })] });
    const retry = vi.spyOn(lib, 'retryJob').mockResolvedValue(undefined as never);
    const game: [string, string, number] = ['game', 'version 3', 2e9];
    const failed = [job('failed', { hint: wants([game]) }), job('failed', { id: 2, item: 8, hint: wants([game, ['map', 'Isle', 5e7]]) })];
    queue(failed, [job('running'), job('running', { id: 2, item: 8 })], [job('done'), job('done', { id: 2, item: 8 })]);
    const all = openReplays([demo(), demo('b.dem')]);
    await vi.waitFor(() => expect(now()?.step.is).toBe('download'));
    const s = now()!.step;
    expect(s.is === 'download' && [s.what.bytes, s.what.parts.length, s.what.optional]).toEqual([2.05e9, 2, false]);
    expect(retry).not.toHaveBeenCalled();
    answerFetch(true);
    await all;
    expect(retry.mock.calls).toEqual([[1, true], [2, true]]);
    expect(h.opened).toHaveLength(1);
  });

  it('downloads nothing when the window is closed at the question', async () => {
    vi.spyOn(lib, 'bring').mockResolvedValue({ items: [item('converting')] });
    const retry = vi.spyOn(lib, 'retryJob').mockResolvedValue(undefined as never);
    queue([job('failed', { hint: wants([['map', 'Isle', 5e6]], true) })]);
    void openReplays([demo()]);
    await vi.waitFor(() => expect(now()?.step.is).toBe('download'));
    closeOpening();
    expect(now()).toBeNull();
    expect(retry).not.toHaveBeenCalled();
  });

  it('opens without what is optional', async () => {
    vi.spyOn(lib, 'bring').mockResolvedValue({ items: [item('converting')] });
    const retry = vi.spyOn(lib, 'retryJob').mockResolvedValue(undefined as never);
    queue([job('failed', { hint: wants([['map', 'Isle', 5e6]], true) })], [job('done')]);
    const all = openReplays([demo()]);
    await vi.waitFor(() => expect(now()?.step.is).toBe('download'));
    answerFetch(false);
    await all;
    expect(retry).toHaveBeenCalledWith(1, false);
    expect(h.opened).toHaveLength(1);
  });

  it('offers the newer add-on where the installed one cannot read the replay', async () => {
    const state = (updates: object[]) => ({ plugins: [{ id: 'cs2', installed: true, programs: [], updates }] }) as never;
    const newer = [{ id: 'heat3d-cs2', from: '1.0.0', to: '1.1.0' }];
    const bring = vi.spyOn(lib, 'bring').mockResolvedValueOnce({ items: [item('converting')] }).mockResolvedValue({ items: [item('ready')] });
    vi.spyOn(lib, 'reloadExtractors').mockResolvedValue(undefined as never);
    queue([job('failed', { message: 'unknown message 999', extractor: 'heat3d-cs2' })]);
    const looks = [state(newer), state(newer), state(newer), state([])];
    const act = vi.fn(async () => undefined);
    useGames.setState({ act, reload: async () => (looks.length > 1 ? looks.shift()! : looks[0]) });
    await openReplays([demo()]);
    expect(now()?.step).toEqual({ is: 'failed', why: 'unknown message 999', hint: null, update: 'cs2' });
    await addAndOpen('cs2');
    expect(act).toHaveBeenCalledWith('POST', '/plugins/install/cs2?only=heat3d-cs2@1.1.0');
    expect(bring).toHaveBeenLastCalledWith({ ids: [7] });
    expect(h.opened).toHaveLength(1);
  });

  it('looks for a newer add-on when none is known yet', async () => {
    // After a start the app knows of none until somebody asks (2026-12-31, a walk through the real app).
    vi.spyOn(lib, 'bring').mockResolvedValue({ items: [item('converting')] });
    queue([job('failed', { message: 'unknown message 999', extractor: 'heat3d-cs2' })]);
    let updates: object[] = [];
    const act = vi.fn(async () => void (updates = [{ id: 'heat3d-cs2', from: '1.0.0', to: '1.1.0' }]));
    useGames.setState({ act, reload: async () => ({ plugins: [{ id: 'cs2', installed: true, programs: [], updates }] }) as never });
    await openReplays([demo()]);
    expect(act).toHaveBeenCalledWith('POST', '/plugins/refresh');
    expect(now()?.step).toMatchObject({ is: 'failed', update: 'cs2' });
  });

  it('asks which game a file is from when several write such files', async () => {
    vi.spyOn(lib, 'bring').mockResolvedValue({ items: [item('needs', { name: 'x.replay', game: null, extractor: 'heat3d-squad' })] });
    await openReplays([demo('x.replay')]);
    const s = now()!.step;
    expect(s.is === 'needs' && [...s.plugins].sort()).toEqual(['readyornot', 'squad']);
  });

  it('says why nothing happens in a browser, and where the file has no place', async () => {
    h.app = false;
    await openReplays([demo()]);
    expect(now()?.step.is).toBe('web');
    h.app = true;
    h.tokens = [null];
    await openReplays([demo()]);
    expect(now()?.step.is).toBe('noPath');
  });

  it('does not keep the matches picked with it from being shown', async () => {
    // Forty matches and one replay picked in the Library: without the replay's add-on, or where it could not be read, nothing opened at all.
    const match = item('ready', { id: 8, name: 'm.3dheat' });
    vi.spyOn(lib, 'bring').mockResolvedValueOnce({ items: [match, item('needs')] }).mockResolvedValue({ items: [match, item('converting')] });
    queue([job('failed', { message: 'not a replay' })]);
    for (let i = 0; i < 2; i++) await openUnconverted([{ id: 7, name: 'made-up.dem' }], 'view', [8, 7]);
    expect(h.opened).toEqual([[[8, 7], 'view', true], [[8, 7], 'view', true]]);
    expect(useToasts.getState().list.map((x) => x.text)).toEqual(['One replay could not be read. The Library says why.']);
  });

  it('counts the replays, not the matches picked with them', async () => {
    vi.spyOn(lib, 'bring').mockResolvedValue({ items: [item('ready')] });
    await openUnconverted([{ id: 1, name: 'a.dem' }], 'view', Array.from({ length: 300 }, (_, i) => i + 1));
    expect(h.opened).toHaveLength(1);
  });

  it('asks first when it is a whole evening of them', async () => {
    const bring = vi.spyOn(lib, 'bring').mockResolvedValue({ items: [item('ready')] });
    void openUnconverted(Array.from({ length: 300 }, (_, i) => ({ id: i + 1, name: `${i}.dem` })), 'view');
    await Promise.resolve();
    expect(now()?.step.is).toBe('many');
    closeOpening();
    expect(bring).not.toHaveBeenCalled();
  });
});
