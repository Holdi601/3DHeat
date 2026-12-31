import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readLaps } from './adapters';
import { cancelLapTool, drawnLaps, fromLaps, keepFile, runLapTool, toolFor, useLapTools, type LapToolJob } from './lapTool';

const tool = { id: 'made-up', name: 'Made up', games: ['some-game'] };
const lapOf = (over: Record<string, unknown> = {}) =>
  readLaps(
    JSON.stringify({
      format: 'heat3d-lap', version: 1, game: 'some-game', track: 'circle', car: {}, lap: { seconds: 20, complete: true, number: 4 },
      channels: { time: [0, 5, 10, 20], x: [0, 50, 100, 0], y: [0, 0, 0, 0], z: [0, 50, 0, 0] }, ...over,
    }),
    'lap.json',
  )[0];

/** The app's side: each look at the job takes the next of `states`. */
function app(states: (Partial<LapToolJob> | null)[], start = 202) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const what = `${init?.method ?? 'GET'} ${new URL(url).pathname}${new URL(url).search}`;
    calls.push(what);
    if (what.includes('/start/')) return new Response(JSON.stringify(start === 202 ? {} : { error: 'busy' }), { status: start });
    if (what.endsWith('/result')) return new Response('the best lap');
    const job = states.length > 1 ? states.shift() : states[0];
    return new Response(JSON.stringify({ tools: [tool], job: job && { tool: tool.id, progress: 0, step: '', ...job } }));
  });
  return calls;
}

describe('the lap tool of this computer', () => {
  beforeEach(() => useLapTools.setState({ route: { base: 'http://127.0.0.1:1/extractors', headers: {} } as never, tools: [tool], job: null }));
  afterEach(() => vi.unstubAllGlobals());

  it('is offered only for a whole recorded lap of its game whose file is at hand', () => {
    const lap = lapOf();
    expect(toolFor(lap, [tool])).toBeUndefined();
    keepFile(lap, new Blob(['x']));
    expect(toolFor(lap, [tool])).toBe(tool);
    expect(toolFor(lap, [])).toBeUndefined();
    expect(toolFor(lap, [{ ...tool, games: ['another'] }])).toBeUndefined();
    const part = lapOf({ lap: { seconds: 20, complete: false } });
    keepFile(part, new Blob(['x']));
    expect(toolFor(part, [tool])).toBeUndefined();
    // A rally run ends where the car stops, not where it began.
    const run = lapOf({ lap: { seconds: 20, complete: false }, meta: { discipline: 'rally' } });
    keepFile(run, new Blob(['x']));
    expect(toolFor(run, [tool])).toBe(tool);
  });

  it('is offered for any game by a tool that needs only how the lap was driven, and gets the laps of that car and course', async () => {
    const any = { ...tool, id: 'any', games: ['another'], anyGame: true };
    const driven = { time: [0, 5, 10, 20], x: [0, 50, 100, 0], y: [0, 0, 0, 0], z: [0, 50, 0, 0], throttle: [1, 0, 1, 1], brake: [0, 1, 0, 0] };
    const make = (seconds: number, over = {}) => lapOf({ lap: { seconds, complete: true, number: 7 }, channels: { ...driven, time: driven.time.map((t) => (t * seconds) / 20) }, ...over });
    const mine = make(20);
    expect(toolFor(lapOf(), [any])).toBeUndefined(); // no pedals in it
    expect(toolFor(make(20, { lap: { seconds: 20, complete: false } }), [any])).toBeUndefined();
    expect(toolFor(mine, [tool, any])).toBe(any);
    expect(fromLaps(any, mine)).toBe(true);
    const all = [make(22), make(18, { car: { name: 'Other' } }), make(21), make(19, { track: 'square' }), mine];
    // No name, another start; no name, the same start, another way.
    const away = make(17, { channels: { ...driven, x: driven.x.map((v) => v + 500) } });
    const longer = make(16, { channels: { ...driven, z: [0, 50, 90, 0] } });
    all.push(away, longer);
    const said = JSON.parse(await drawnLaps(mine, all).text());
    expect(said).toMatchObject({ format: 'heat3d-session', game: 'some-game', track: 'circle', frame: 'right-handed' });
    expect(said.laps.map((l: { lap: { seconds: number } }) => l.lap.seconds)).toEqual([20, 21, 22]);
    expect(said.laps[0].lap.number).toBe(1);
    // The answer says what this driver can do: laps of somebody else are left out, those of nobody named are taken.
    const by = (seconds: number, driver?: string) => make(seconds, { car: driver ? { driver } : {} });
    const hers = JSON.parse(await drawnLaps(by(20, 'Ann'), [by(18, 'Bo'), by(21, 'Ann'), by(22)]).text());
    expect(hers.laps.map((l: { lap: { seconds: number } }) => l.lap.seconds)).toEqual([20, 21, 22]);
    expect(said.laps[0].channels).toMatchObject(driven);
    // Its number in the file it came from says nothing about its place in what is handed on.
    const calls = app([{ state: 'done' }]);
    expect(await runLapTool(any, mine, all, 0)).toBe('the best lap');
    expect(calls[0]).toBe('POST /extractors/lap-tool/start/any?lap=1');
  });

  it('gets the recording and the lap number, and gives back what the tool wrote', async () => {
    const calls = app([{ state: 'running', progress: 0.5, step: 'lines' }, null, { state: 'done', progress: 1 }]);
    const lap = lapOf();
    keepFile(lap, new Blob(['x']));
    const seen: number[] = [];
    const off = useLapTools.subscribe((s) => void (s.job && seen.push(s.job.progress)));
    expect(fromLaps(tool, lap)).toBe(false);
    expect(await runLapTool(tool, lap, [], 0)).toBe('the best lap');
    off();
    expect(calls[0]).toBe('POST /extractors/lap-tool/start/made-up?lap=4');
    expect(seen).toContain(0.5);
    expect(useLapTools.getState().job!.state).toBe('done');
  });

  it('gives nothing back once cancelled or failed, and says why', async () => {
    const lap = lapOf();
    keepFile(lap, new Blob(['x']));
    const calls = app([{ state: 'cancelled' }]);
    await cancelLapTool();
    expect(calls).toEqual(['POST /extractors/lap-tool/cancel']);
    expect(await runLapTool(tool, lap, [], 0)).toBeNull();
    app([{ state: 'failed', error: { code: 'noCar', text: 'no car' } }]);
    expect(await runLapTool(tool, lap, [], 0)).toBeNull();
    expect(useLapTools.getState().job!.error!.code).toBe('noCar');
    app([null], 409);
    expect(await runLapTool(tool, lap, [], 0)).toBeNull();
    expect(useLapTools.getState().job).toMatchObject({ state: 'failed', error: { text: 'busy' } });
  });

  it('gives up on an app that is gone', async () => {
    app([null]);
    const lap = lapOf();
    keepFile(lap, new Blob(['x']));
    expect(await runLapTool(tool, lap, [], 0)).toBeNull();
    expect(useLapTools.getState().job!.error!.code).toBe('broke');
  });
});
