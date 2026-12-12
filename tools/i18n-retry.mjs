// How tools/i18n-translate.mjs rides out a model server that is away for a while:
// a request that cannot reach the server (connection refused or timed out, a
// network gone, the server busy or restarting) waits and is asked again, longer
// each time, for hours if need be; an answer that is not usable is asked a few
// times and then left for a later run; a server that says no (a wrong token) stops.

/** Error codes of a request that never reached the server, or lost it on the way. */
export const CONNECTION_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'EHOSTDOWN',
  'ENETUNREACH',
  'ENETDOWN',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
]);

/**
 * What a failed request was: 'connection' (wait and ask again), 'answer' (the
 * server answered with something unusable) or 'fatal' (asking again cannot help).
 */
export function failureKind(e) {
  const code = e?.code ?? e?.cause?.code;
  if (code && CONNECTION_CODES.has(code)) return 'connection';
  const status = e?.statusCode;
  if (typeof status === 'number') {
    // 408 timeout, 429 busy, 5xx server trouble: worth waiting for. Other 4xx (a wrong token, a wrong model): not.
    return status === 408 || status === 429 || status >= 500 ? 'connection' : 'fatal';
  }
  const msg = String(e?.message ?? e);
  if (/socket hang up|no answer in|network|timed? ?out|aggregateerror/i.test(msg)) return 'connection';
  if (/set local_llm_url/.test(msg)) return 'fatal';
  return 'answer';
}

/** The wait before asking again after `attempt` failures in a row: 15 s, 30 s, 1 min ... at most `cap`. */
export function backoffMs(attempt, { base = 15_000, cap = 10 * 60_000 } = {}) {
  return Math.min(cap, base * 2 ** Math.max(0, attempt));
}

/**
 * Calls `fn` until it gives an answer.
 * - Connection trouble: waits (backoffMs) and asks again until the server has been away `maxWaitMs`, then throws.
 * - An unusable answer: asked `answerTries` times, then `{ ok: false, error }` so the caller can leave the batch.
 * - Fatal: throws at once.
 * `onWait(error, waitMs, awaySince)` before each wait on the connection; `onRecover()` when an answer comes after one.
 */
export async function withRetry(fn, opts = {}) {
  const {
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    now = Date.now,
    onWait = () => {},
    onRecover = () => {},
    onAnswerError = () => {},
    maxWaitMs = 24 * 3600_000,
    answerTries = 3,
    base,
    cap,
  } = opts;
  let away = null;
  let connAttempt = 0;
  let answerFails = 0;
  for (;;) {
    try {
      const value = await fn();
      if (away !== null) onRecover();
      return { ok: true, value };
    } catch (e) {
      const kind = failureKind(e);
      if (kind === 'fatal') throw e;
      if (kind === 'answer') {
        answerFails++;
        onAnswerError(e, answerFails);
        if (answerFails >= answerTries) return { ok: false, error: e };
        await sleep(backoffMs(answerFails - 1, { base: 5_000, cap: 60_000 }));
        continue;
      }
      if (away === null) away = now();
      if (now() - away >= maxWaitMs) {
        const err = new Error(`no model server for ${Math.round((now() - away) / 60_000)} minutes: ${e.message}`);
        err.cause = e;
        throw err;
      }
      const wait = backoffMs(connAttempt++, { base, cap });
      onWait(e, wait, away);
      await sleep(wait);
    }
  }
}
