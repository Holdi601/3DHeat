/**
 * The app's own line to a model service (native/crates/app-tauri/src/ai.rs):
 * the app makes the request, so a server in the home network need not allow
 * web pages, and puts in the key the system's key store holds, which the page
 * never sees again once it is kept. Null in a browser.
 */

import type { AiConfig } from './provider';

interface Tauri {
  invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown>;
  transformCallback(f: (x: unknown) => void, once?: boolean): number;
}

type Piece = { kind: 'status'; status: number } | { kind: 'text'; text: string } | { kind: 'end' };

export interface AiHere {
  /** The system has a key store the app can use. */
  store: boolean;
  /** A key is kept there for the address asked about. */
  kept: boolean;
  /** The model server set up for this computer: address and model. */
  local: [string, string] | null;
}

const NOWHERE: AiHere = { store: false, kept: false, local: null };
let next = 1;

/** The app's messages in their order, whatever order they come in. */
export function ordered(take: (p: Piece) => void): (x: unknown) => void {
  const wait = new Map<number, Piece>();
  let at = 0;
  return (x) => {
    const m = x as { index: number; message?: Piece };
    if (m.message) wait.set(m.index, m.message);
    for (let p = wait.get(at); p; p = wait.get(at)) {
      wait.delete(at++);
      take(p);
    }
  };
}

async function send(t: Tauri, cfg: AiConfig, beta: string | undefined, url: string, init: RequestInit): Promise<Response> {
  const { signal } = init;
  if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
  const id = next++;
  const enc = new TextEncoder();
  let body!: ReadableStreamDefaultController<Uint8Array>;
  let over = false;
  const stream = new ReadableStream<Uint8Array>({ start: (c) => void (body = c), cancel: () => void ((over = true), t.invoke('ai_stop', { id })) });
  return new Promise<Response>((resolve, reject) => {
    const fail = (e: Error) => {
      if (over) return;
      over = true;
      body.error(e);
      reject(e);
    };
    signal?.addEventListener(
      'abort',
      () => {
        void t.invoke('ai_stop', { id });
        fail(new DOMException('aborted', 'AbortError'));
      },
      { once: true },
    );
    const channel = t.transformCallback(
      ordered((p) => {
        if (over) return;
        if (p.kind === 'status') resolve(new Response(stream, { status: p.status }));
        else if (p.kind === 'text') body.enqueue(enc.encode(p.text));
        else {
          over = true;
          body.close();
        }
      }),
    );
    const what = /\/messages$/.test(url) ? 'messages' : /\/chat\/completions$/.test(url) ? 'chat' : 'models';
    t.invoke('ai_send', {
      ask: { id, address: cfg.baseUrl, anthropic: cfg.kind === 'anthropic', beta: beta ?? null, what, body: typeof init.body === 'string' ? init.body : null, key: cfg.key || null },
      on: `__CHANNEL__:${channel}`,
    }).catch((e) => fail(new Error(String((e as Error)?.message ?? e))));
  });
}

export function appLine() {
  const t = (globalThis as unknown as { __TAURI_INTERNALS__?: Tauri }).__TAURI_INTERNALS__;
  if (!t) return null;
  return {
    send: (cfg: AiConfig, beta: string | undefined, url: string, init: RequestInit) => send(t, cfg, beta, url, init),
    here: (address: string) =>
      t.invoke('ai_here', { address }).then(
        (x) => x as AiHere,
        () => NOWHERE,
      ),
    keep: (address: string, key: string) => t.invoke('ai_key_keep', { address, key }).then(() => {}),
    forget: (address: string) => t.invoke('ai_key_forget', { address }).then(() => {}),
  };
}
