// The search's steps over the core's protocol: progress and waiting told while a step runs, a payload cut out as the
// answer says, and a closed search answering nobody.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CoreEndpoint } from '../../data/native/core';

const call = vi.fn();
vi.mock('../../data/native/core', () => ({ call: (...a: unknown[]) => call(...a) }));
const { coreSearch } = await import('./transport');

type Asked = { case: string; value: { token: string; stop?: boolean; step?: string; json?: string; handle?: bigint } };
const at = { url: 'http://core.test/v1', key: '' } as CoreEndpoint;
let answer: (r: unknown) => void;
let status = { fraction: 0, waiting: false };
const stopped: string[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  stopped.length = 0;
  status = { fraction: 0, waiting: false };
  call.mockReset().mockImplementation((_at: CoreEndpoint, q: Asked) => {
    if (q.case === 'search') return new Promise((ok) => (answer = ok));
    if (q.value.stop) stopped.push(q.value.token);
    return Promise.resolve({ body: status });
  });
});
afterEach(() => vi.useRealTimers());

const reply = () => ({ body: { head: '[["rows","u32",0,1]]', data: { offset: 8n, length: 4n } }, frame: new Uint8Array(32).fill(7, 24, 28).buffer, payloadAt: 16 });

it('tells progress and waiting, and hands over the bytes the answer names', async () => {
  const waits: boolean[] = [];
  const done: number[] = [];
  const s = coreSearch(at, 5, (w) => waits.push(w));
  const got = s.count({ plan: 1 } as never, (f) => done.push(f));
  status = { fraction: 0.25, waiting: true };
  await vi.advanceTimersByTimeAsync(260);
  status = { fraction: 0.5, waiting: false };
  await vi.advanceTimersByTimeAsync(260);
  answer(reply());
  const b = await got;
  expect(waits).toEqual([true, false]);
  expect(done).toEqual([0.25, 0.5]);
  expect(b.head).toEqual([['rows', 'u32', 0, 1]]);
  expect([...new Uint8Array(b.bytes)]).toEqual([7, 7, 7, 7]);
  const q = (call.mock.calls[0][1] as Asked).value;
  expect([q.step, q.handle, q.json]).toEqual(['count', 5n, '{"plan":1}']);
  // Nothing goes on asking after the answer.
  const asked = call.mock.calls.length;
  await vi.advanceTimersByTimeAsync(2000);
  expect(call.mock.calls.length).toBe(asked);
});

it('closed while a step runs: the core is told, and the step ends as aborted', async () => {
  const s = coreSearch(at, 5, () => {});
  const got = s.keep({} as never, () => {});
  s.close();
  s.close();
  expect(stopped).toEqual([(call.mock.calls[0][1] as Asked).value.token]);
  answer(reply());
  await expect(got).rejects.toMatchObject({ name: 'AbortError' });
  await expect(s.gather(['@px'], false)).rejects.toMatchObject({ name: 'AbortError' });
});
