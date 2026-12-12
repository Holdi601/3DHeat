import { describe, expect, it } from 'vitest';
import { backoffMs, failureKind, withRetry } from './i18n-retry.mjs';

const err = (message, extra = {}) => Object.assign(new Error(message), extra);
const timedOut = () => err('connect ETIMEDOUT 10.0.0.1:8081', { code: 'ETIMEDOUT' });

/** A clock that only moves when the code sleeps. */
function fakeClock() {
  let t = 0;
  const sleeps = [];
  return { now: () => t, sleep: async (ms) => (sleeps.push(ms), (t += ms)), sleeps };
}

describe('i18n translator retry', () => {
  it('tells connection trouble, unusable answers and fatal answers apart', () => {
    for (const code of ['ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN']) {
      expect(failureKind(err(`x ${code}`, { code }))).toBe('connection');
    }
    expect(failureKind(err('fetch failed', { cause: { code: 'ECONNREFUSED' } }))).toBe('connection');
    expect(failureKind(err('socket hang up'))).toBe('connection');
    expect(failureKind(err('no answer in 20 minutes'))).toBe('connection');
    expect(failureKind(err('server said 503', { statusCode: 503 }))).toBe('connection');
    expect(failureKind(err('server said 429', { statusCode: 429 }))).toBe('connection');
    expect(failureKind(err('server said 401', { statusCode: 401 }))).toBe('fatal');
    expect(failureKind(err('set local_llm_url and local_llm_model (and local_llm_auth_token)'))).toBe('fatal');
    expect(failureKind(err('no JSON in the answer'))).toBe('answer');
    expect(failureKind(new SyntaxError('Unexpected end of JSON input'))).toBe('answer');
  });

  it('waits longer each time, never more than the cap', () => {
    expect([0, 1, 2, 3].map((a) => backoffMs(a))).toEqual([15_000, 30_000, 60_000, 120_000]);
    expect(backoffMs(30)).toBe(10 * 60_000);
  });

  it('rides out a server that is away for hours, then goes on', async () => {
    const clock = fakeClock();
    let calls = 0;
    const waits = [];
    let recovered = 0;
    const r = await withRetry(
      async () => {
        calls++;
        // Away for five hours.
        if (clock.now() < 5 * 3600_000) throw timedOut();
        return { a: 'b' };
      },
      { ...clock, onWait: (e, ms, since) => waits.push([e.code, ms, since]), onRecover: () => recovered++ },
    );
    expect(r).toEqual({ ok: true, value: { a: 'b' } });
    expect(calls).toBeGreaterThan(30);
    expect(recovered).toBe(1);
    expect(waits.every(([code, , since]) => code === 'ETIMEDOUT' && since === 0)).toBe(true);
    expect(Math.max(...clock.sleeps)).toBe(10 * 60_000);
  });

  it('stops after the longest wait, with the last error in the message', async () => {
    const clock = fakeClock();
    await expect(withRetry(async () => Promise.reject(timedOut()), { ...clock, maxWaitMs: 2 * 3600_000 })).rejects.toThrow(/no model server for 1\d\d minutes: connect ETIMEDOUT/);
    expect(clock.now()).toBeGreaterThanOrEqual(2 * 3600_000);
  });

  it('gives up on an unusable answer after a few tries without stopping the run', async () => {
    const clock = fakeClock();
    let calls = 0;
    const r = await withRetry(async () => (calls++, Promise.reject(err('no JSON in the answer'))), { ...clock, answerTries: 3 });
    expect(r.ok).toBe(false);
    expect(r.error.message).toBe('no JSON in the answer');
    expect(calls).toBe(3);
  });

  it('stops at once on a fatal answer', async () => {
    const clock = fakeClock();
    let calls = 0;
    await expect(withRetry(async () => (calls++, Promise.reject(err('server said 401', { statusCode: 401 }))), clock)).rejects.toThrow('server said 401');
    expect(calls).toBe(1);
    expect(clock.sleeps).toEqual([]);
  });

  it('a connection back after a wait calls onRecover once, a first answer does not', async () => {
    const clock = fakeClock();
    let recovered = 0;
    await withRetry(async () => 1, { ...clock, onRecover: () => recovered++ });
    expect(recovered).toBe(0);
    let n = 0;
    await withRetry(async () => (n++ < 2 ? Promise.reject(timedOut()) : 2), { ...clock, onRecover: () => recovered++ });
    expect(recovered).toBe(1);
  });
});
