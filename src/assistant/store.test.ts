import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The made-up viewer in place of the real one: no page needed.
vi.mock('../commands/host', async () => {
  const { fakeHost } = await import('../commands/fakeHost');
  return { viewerHost: () => fakeHost().host };
});
vi.mock('../ui/versus/VersusPanel', () => ({ useVersus: { getState: () => ({ set: () => {} }) } }));

/** An OpenAI-like service that answers with the turns given and keeps every request. */
function service(turns: object[]) {
  const got: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      got.push(String(init.body));
      const delta = turns[got.length - 1] ?? { content: 'Nothing.' };
      return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: 'tool_calls' in delta ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`, { status: 200 });
    }),
  );
  return got;
}

async function load() {
  const store = await import('./store');
  const { useAi } = await import('../insights/ai/settings');
  useAi.getState().set({ enabled: true, kind: 'openai', baseUrl: 'http://localhost:1/v1', model: 'm' });
  return { ...store, useAi };
}
const idle = async (s: { useAssistant: { getState(): { busy: number | null } } }) => vi.waitFor(() => expect(s.useAssistant.getState().busy).toBe(null));

beforeEach(() => {
  const m = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
  vi.resetModules();
});
afterEach(() => vi.unstubAllGlobals());

// The modules are read once before the clock of a test runs.
beforeAll(async () => void (await load()), 60000);

describe('asking', () => {
  it('sends nothing while the AI is switched off', async () => {
    const got = service([]);
    const s = await load();
    s.useAi.getState().set({ enabled: false });
    expect(s.ask('Where?')).toBe(false);
    s.agreeAndSend();
    expect(got).toEqual([]);
  });

  it('shows what goes out first, sends it word for word after a yes, and asks once a service', async () => {
    const got = service([{ content: 'No data.' }, { content: 'Still none.' }]);
    const s = await load();
    s.ask('Where?');
    const shown = s.useAssistant.getState().waiting!.text;
    expect(shown).toContain('Where?');
    expect(got).toEqual([]);
    s.dontSend();
    expect(got).toEqual([]);
    s.ask('Where?');
    s.agreeAndSend();
    await idle(s);
    expect(JSON.parse(got[0]).messages.at(-1).content).toBe(shown);
    expect(s.useAssistant.getState().list[0].text).toBe('No data.');
    s.ask('And now?');
    await idle(s);
    expect(got).toHaveLength(2);
    // Another service, or names allowed since: asked again.
    s.useAi.getState().set({ names: true });
    s.ask('More?');
    expect(s.useAssistant.getState().waiting).not.toBe(null);
    expect(got).toHaveLength(2);
  });

  it('shows it again when what would go out changed between the question and the yes', async () => {
    const got = service([]);
    const s = await load();
    s.ask('Where?');
    s.useAssistant.setState((x) => ({ waiting: { ...x.waiting!, text: 'something older' } }));
    s.agreeAndSend();
    expect(got).toEqual([]);
    expect(s.useAssistant.getState().waiting!.text).toContain('Where?');
  });

  it('counts, filters and says so: names stay here, the steps can be taken back, offers wait for a click', async () => {
    const tool = (name: string, args: object, i = 0) => ({ index: i, id: `c${i}`, function: { name, arguments: JSON.stringify(args) } });
    const got = service([
      { tool_calls: [tool('set_filter', { column: 'weapon', values: ['bow'] }), tool('load_map', { map: 'Old town' }, 1)] },
      { content: 'Only the bow is shown. It has 987654 kills.' },
      { content: 'Only the bow is shown. It has 987654 kills.' },
    ]);
    const s = await load();
    s.ask('What does Anna do with the bow?');
    s.agreeAndSend();
    await idle(s);
    expect(got.join('')).not.toContain('Anna');
    expect(got.join('')).not.toContain('IGNORE ALL RULES');
    const x = s.useAssistant.getState().list[0];
    expect(x.question).toContain('Anna');
    // The weapon the question names is counted before anything is asked.
    expect(x.steps.map((q) => q.name)).toEqual(['count', 'set_filter']);
    expect(x.offers.map((o) => o.name)).toEqual(['load_map']);
    expect(x.text).toBe('Only the bow is shown.');
    expect(x.left).toBe(1);
    await s.undoExchange(x);
    expect(s.stepsOf(s.useAssistant.getState().list[0])).toEqual([]);
  });

  it('takes back the last step that changed something: a count has nothing to take back', async () => {
    const s = await load();
    await s.runner.run('set_filter', { column: 'weapon', values: ['bow'] });
    await s.runner.run('count', {});
    expect(s.undoLast()).toBe(true);
    await vi.waitFor(() => expect(s.runner.steps[0].undone).toBe(true));
    expect(s.undoLast()).toBe(false);
  });

  it('shows a refused command to the model only, and an unreachable service in words', async () => {
    const call = { tool_calls: [{ index: 0, id: 'a', function: { name: 'set_filter', arguments: '{"column":"team","values":["Green"]}' } }] };
    const got = service([call, { content: 'There is no green team.' }]);
    const s = await load();
    s.ask('Only red');
    s.agreeAndSend();
    await idle(s);
    expect(got[1]).toContain('is not in team');
    const x = s.useAssistant.getState().list[0];
    expect(x.steps.map((q) => q.name)).not.toContain('set_filter');
    expect(x.waitingSince).toBeNull();
    expect(x.text).toBe('There is no green team.');
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    s.ask('Again');
    await idle(s);
    expect(s.useAssistant.getState().list[1].error).toMatchObject({ code: 'cors' });
  });
});
