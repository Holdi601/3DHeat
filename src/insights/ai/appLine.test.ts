import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ordered } from './appLine';

/** The app as the page sees it: a key store and a service that writes down what it is asked. */
function fakeApp(answer: { status: number; pieces: string[]; hold?: boolean }) {
  const keys = new Map<string, string>();
  const asked: Record<string, unknown>[] = [];
  const stopped: unknown[] = [];
  const cbs = new Map<number, (x: unknown) => void>();
  let n = 0;
  const app = {
    transformCallback: (f: (x: unknown) => void) => (cbs.set(++n, f), n),
    async invoke(cmd: string, a: Record<string, unknown> = {}) {
      if (cmd === 'ai_here') return { store: true, kept: keys.has(a.address as string), local: ['http://10.0.0.5:8000/v1', 'some-model'] };
      if (cmd === 'ai_key_keep') return void keys.set(a.address as string, a.key as string);
      if (cmd === 'ai_key_forget') return void keys.delete(a.address as string);
      if (cmd === 'ai_stop') return void stopped.push(a.id);
      if (cmd !== 'ai_send') throw new Error(cmd);
      asked.push(a.ask as Record<string, unknown>);
      const say = cbs.get(Number((a.on as string).replace('__CHANNEL__:', '')))!;
      const all = [{ kind: 'status', status: answer.status }, ...answer.pieces.map((text) => ({ kind: 'text', text })), ...(answer.hold ? [] : [{ kind: 'end' }])].map((message, index) => ({
        index,
        message,
      }));
      // Out of order on purpose: big pieces come by another way than small ones.
      for (const m of [...all.slice(1), all[0]]) say(m);
    },
  };
  return { app, keys, asked, stopped };
}

const chatPiece = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;

beforeEach(() => {
  const m = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), all: m });
  vi.resetModules();
});
afterEach(() => vi.unstubAllGlobals());
const stored = () => JSON.stringify([...(localStorage as unknown as { all: Map<string, string> }).all]);

describe("the app's line to a model", () => {
  it('hands on pieces in their order, whatever order they come in', () => {
    const got: string[] = [];
    const f = ordered((p) => got.push(p.kind === 'text' ? p.text : p.kind));
    f({ index: 1, message: { kind: 'text', text: 'a' } });
    expect(got).toEqual([]);
    f({ index: 0, message: { kind: 'status', status: 200 } });
    f({ index: 3, message: { kind: 'end' } });
    f({ index: 2, message: { kind: 'text', text: 'b' } });
    expect(got).toEqual(['status', 'a', 'b', 'end']);
  });

  it('streams an answer, asks one of the three addresses, and never calls out from the page', async () => {
    const a = fakeApp({ status: 200, pieces: [chatPiece('Hel'), chatPiece('lo')] });
    vi.stubGlobal('__TAURI_INTERNALS__', a.app);
    const web = vi.fn();
    vi.stubGlobal('fetch', web);
    const { streamChat } = await import('./provider');
    expect(await streamChat({ kind: 'openai', baseUrl: 'http://10.0.0.5:8000/v1', model: 'm', key: '' }, { system: 's', user: 'u' }, () => {})).toBe('Hello');
    expect(a.asked[0]).toMatchObject({ what: 'chat', address: 'http://10.0.0.5:8000/v1', anthropic: false, key: null });
    expect(web).not.toHaveBeenCalled();
  });

  it('says a refused key in words, and stops when the user stops', async () => {
    const no = fakeApp({ status: 401, pieces: ['{"error":{"message":"bad key"}}'] });
    vi.stubGlobal('__TAURI_INTERNALS__', no.app);
    const { streamChat } = await import('./provider');
    const cfg = { kind: 'openai' as const, baseUrl: 'http://10.0.0.5:8000/v1', model: 'm', key: '' };
    await expect(streamChat(cfg, { system: '', user: 'u' }, () => {})).rejects.toMatchObject({ code: 'auth' });
    const slow = fakeApp({ status: 200, pieces: [chatPiece('x')], hold: true });
    vi.stubGlobal('__TAURI_INTERNALS__', slow.app);
    const c = new AbortController();
    const p = streamChat(cfg, { system: '', user: 'u' }, () => c.abort(), c.signal);
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(slow.stopped).toHaveLength(1);
  });
});

describe('the key', () => {
  it('goes into the key store and out of the page, and is in no storage of the page', async () => {
    const a = fakeApp({ status: 200, pieces: [] });
    vi.stubGlobal('__TAURI_INTERNALS__', a.app);
    const { useAi, keepKey, forgetKey, lookHere } = await import('./settings');
    await lookHere();
    useAi.getState().set({ enabled: true, remember: true, key: 'sk-secret' });
    expect(stored()).not.toContain('sk-secret');
    expect(await keepKey()).toBe(true);
    expect(JSON.stringify(useAi.getState())).not.toContain('sk-secret');
    expect(stored()).not.toContain('sk-secret');
    expect(a.keys.get('https://api.anthropic.com')).toBe('sk-secret');
    expect(useAi.getState().kept).toBe(true);
    await forgetKey();
    expect(a.keys.size).toBe(0);
    expect(useAi.getState().kept).toBe(false);
  });

  it('remembered in the page by an earlier version, moves into the key store', async () => {
    localStorage.setItem('heat3d.ai.key', 'sk-old');
    const a = fakeApp({ status: 200, pieces: [] });
    vi.stubGlobal('__TAURI_INTERNALS__', a.app);
    const { useAi, lookHere } = await import('./settings');
    await lookHere();
    expect([...a.keys.values()]).toEqual(['sk-old']);
    expect(stored()).not.toContain('sk-old');
    expect(useAi.getState().key).toBe('');
  });

  it('typed for one service never goes to another', async () => {
    const { useAi } = await import('./settings');
    useAi.getState().set({ key: 'sk-one' });
    useAi.getState().set({ baseUrl: 'https://elsewhere.example/v1' });
    expect(useAi.getState().key).toBe('');
  });
});
