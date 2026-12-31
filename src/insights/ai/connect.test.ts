import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connect, pickModel, placeOf } from './connect';
import { inTheOpen, placeOfUrl } from './provider';
import { aiReady, useAi } from './settings';

const signal = () => new AbortController().signal;
const answer = (ids: string[]) => new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }));

beforeEach(() =>
  useAi.setState({ ...useAi.getInitialState(), enabled: false, preset: 'anthropic', kind: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-6', key: '', local: null }),
);
afterEach(() => vi.unstubAllGlobals());

describe('connecting an assistant', () => {
  it('finds the model server that runs here, and takes a model one can talk to', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (!url.startsWith('http://localhost:1234/')) throw new TypeError('refused');
      return answer(['nomic-embed-text', 'qwen3-8b']);
    });
    await connect('own', '', false, signal());
    expect(useAi.getState()).toMatchObject({ enabled: true, preset: 'lmstudio', baseUrl: 'http://localhost:1234/v1', model: 'qwen3-8b' });
    expect(aiReady(useAi.getState())).toBe(true);
  });
  it('says when none runs, and changes nothing', async () => {
    vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('refused')));
    const was = useAi.getState();
    await expect(connect('own', '', false, signal())).rejects.toMatchObject({ code: 'noneHere' });
    expect(useAi.getState()).toBe(was);
  });
  it('tries the key before it is set: a wrong one leaves the connection that was there', async () => {
    useAi.setState({ enabled: true, preset: 'ollama', kind: 'openai', baseUrl: 'http://localhost:11434/v1', model: 'a' });
    vi.stubGlobal('fetch', async () => new Response('{"error":{"message":"no"}}', { status: 401 }));
    await expect(connect('openai', 'made-up', false, signal())).rejects.toMatchObject({ code: 'auth' });
    expect(useAi.getState()).toMatchObject({ enabled: true, preset: 'ollama', model: 'a', key: '' });
  });
  it('sends a key to its own service only, and keeps it in memory unless asked', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      asked.push(`${url} ${(init.headers as Record<string, string>).authorization ?? ''}`);
      return answer(['gpt-5', 'gpt-5.5-mini', 'gpt-5.5-2026-04-01', 'gpt-5.5', 'gpt-5.5-realtime', 'whisper-1']);
    });
    await connect('openai', ' made-up ', false, signal());
    expect(asked).toEqual(['https://api.openai.com/v1/models Bearer made-up']);
    expect(useAi.getState()).toMatchObject({ enabled: true, preset: 'openai', model: 'gpt-5.5', key: 'made-up', remember: false });
  });
  it('knows an address that leaves the network, and one that goes there unencrypted', () => {
    const of = (u: string) => `${placeOfUrl(u)}${inTheOpen(u) ? ' open' : ''}`;
    for (const u of ['http://localhost:1234/v1', 'http://127.0.0.1:8000', 'http://[::1]:1']) expect(of(u), u).toBe('here');
    for (const u of ['http://192.168.1.5:8000', 'http://10.0.0.1', 'http://172.20.0.3', 'http://box.local', 'http://nas:8000', 'http://nas.lan', 'http://[fd00::1]']) expect(of(u), u).toBe('near');
    for (const u of ['http://100.64.0.1:8000/v1', 'http://8.8.8.8', 'http://172.32.0.1', 'http://ai.example.com', 'http://10.example.com', 'http://localhost.example.com', 'http://[2001:db8::1]']) expect(of(u), u).toBe('away open');
    expect(of('https://api.example.com/v1')).toBe('away');
  });
  it('knows the place of a setting, and picks nothing where nothing talks', () => {
    expect([placeOf('ollama'), placeOf('computer'), placeOf('anthropic'), placeOf('openrouter'), placeOf('custom')]).toEqual(['own', 'own', 'anthropic', null, null]);
    expect(pickModel('own', ['bge-embed'])).toBe('');
    expect(pickModel('anthropic', ['claude-sonnet-5-6', 'claude-opus-5-6'])).toBe('claude-opus-5-6');
  });
});
