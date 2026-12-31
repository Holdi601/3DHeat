import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

// The app's core kept every load of a page that was reloaded or crashed: it cannot tell whose a dataset is unless each
// request says which page load asks.
it('names its page load to the app and every request to the core', async () => {
  const asked: { cmd: string; args?: Record<string, unknown> }[] = [];
  vi.stubGlobal('__TAURI_INTERNALS__', {
    invoke: async (cmd: string, args?: Record<string, unknown>) => {
      asked.push({ cmd, args });
      return { url: 'http://127.0.0.1:1/v1', key: 'k', page: 12 };
    },
  });
  const to: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    to.push(url);
    throw new Error('made up: nobody there');
  });
  const { call, coreEndpoint } = await import('./core');
  const { PAGE_LOAD } = await import('./pageLoad');
  const at = await coreEndpoint();
  expect(asked).toEqual([{ cmd: 'core_endpoint', args: { page: PAGE_LOAD } }]);
  // The address stays the bare one: others make theirs from it (`extractors/manager.ts`).
  expect(at.url).toBe('http://127.0.0.1:1/v1');
  await call(at, { case: 'hello', value: {} }, 'helloReply').catch(() => {});
  await call({ url: at.url, key: '' }, { case: 'hello', value: {} }, 'helloReply').catch(() => {});
  expect(to).toEqual(['http://127.0.0.1:1/v1?page=12', 'http://127.0.0.1:1/v1']);
});
