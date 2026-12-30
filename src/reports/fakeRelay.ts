/**
 * The report relay in memory, as the real one answers (its `src/threads.js`): for the tests and `tools/smoke-reports.mjs`.
 * `old`: one from before reports by hand; `down`: no answer at all.
 */

interface Issue {
  issue: number;
  who: string;
  body: Record<string, unknown>;
  thread: Array<{ id: number; at: string; who: 'you' | 'developer'; text: string }>;
  state: string;
  fixedIn?: string;
  cleaned?: boolean;
}
export interface FakeAnswer {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

export class FakeRelay {
  mode: 'ready' | 'old' | 'down' = 'ready';
  part = 50 << 20;
  max = 2 * 1024 ** 3;
  issues = new Map<number, Issue>();
  /** The parts kept, by `<zip>/<n>`: their bytes. */
  parts = new Map<string, Uint8Array>();
  calls: string[] = [];
  /** Answers to give first, by path: a failure in between. */
  next = new Map<string, FakeAnswer[]>();
  private ids = 100;
  private uploads = 0;

  answer(issue: number, text: string): void {
    const i = this.issues.get(issue)!;
    i.thread.push({ id: ++this.ids, at: new Date().toISOString(), who: 'developer', text });
    i.state = 'answered';
  }

  handle(method: string, path: string, headers: Record<string, string>, body: Uint8Array): FakeAnswer | null {
    if (this.mode === 'down') return null;
    this.calls.push(path);
    const given = this.next.get(path)?.shift();
    if (given) return given;
    const no = (status: number, error = 'no'): FakeAnswer => ({ status, body: { ok: false, error } });
    if (method !== 'POST') return no(405);
    if (this.mode === 'old') {
      // Its answers to a browser do not allow the header: such a request would fail there.
      if (headers['x-heat3d-reporter']) return null;
      return path === '/report' ? { status: 201, body: { ok: true, issue: 1 } } : no(404);
    }
    if (path === '/hello') return { status: 200, body: { ok: true, features: ['user', 'threads', 'bundles'], maxBundle: this.max, part: this.part } };
    const who = headers['x-heat3d-reporter'] ?? '';
    const proof = (n: number) => `${who.slice(0, 8)}:${n}`;
    if (path === '/upload-part') {
      const [id, size, parts, n, ticket] = (headers['x-heat3d-upload'] ?? '').split(';');
      if (ticket !== `t:${who.slice(0, 8)}:${id}`) return no(403);
      const want = Number(n) < Number(parts) - 1 ? this.part : Number(size) - this.part * (Number(parts) - 1);
      if (body.length !== want) return no(400);
      const key = `${id}/${n}`;
      const there = this.parts.has(key);
      this.parts.set(key, body);
      return { status: there ? 200 : 201, body: { ok: true, part: Number(n) } };
    }
    const b = JSON.parse(new TextDecoder().decode(body) || '{}') as Record<string, unknown>;
    if (path === '/upload-start') {
      const size = Number(b.size);
      if (size > this.max) return no(413);
      const id = `z-20261230-${String(++this.uploads).padStart(12, '0')}`;
      return { status: 201, body: { ok: true, id, size, parts: Math.ceil(size / this.part), part: this.part, ticket: `t:${who.slice(0, 8)}:${id}` } };
    }
    if (path === '/report') {
      const same = [...this.issues.values()].find((i) => i.who === who && i.body.localId === b.localId && b.localId);
      const n = same?.issue ?? ++this.ids;
      if (!same) this.issues.set(n, { issue: n, who, body: b, state: 'sent', thread: b.kind === 'user' ? [{ id: ++this.ids, at: new Date().toISOString(), who: 'you', text: String(b.description) }] : [] });
      return { status: 201, body: { ok: true, issue: n, ...(who ? { proof: proof(n) } : {}) } };
    }
    if (path === '/my-reports') {
      const asked = b.reports as Array<{ issue: number; proof: string }>;
      return {
        status: 200,
        body: {
          ok: true,
          reports: asked
            .filter((a) => a.proof === proof(a.issue))
            .map((a) => {
              const i = this.issues.get(a.issue);
              return i ? { issue: i.issue, state: i.state, fixedIn: i.fixedIn, cleaned: i.cleaned, thread: i.cleaned ? [] : i.thread } : { issue: a.issue, state: 'deleted', thread: [] };
            }),
        },
      };
    }
    const n = Number(b.issue);
    if (b.proof !== proof(n)) return no(403);
    const i = this.issues.get(n);
    if (path === '/delete') {
      this.issues.delete(n);
      const zip = (i?.body.bundle as { id?: string } | undefined)?.id;
      for (const k of [...this.parts.keys()]) if (zip && k.startsWith(`${zip}/`)) this.parts.delete(k);
      return { status: 200, body: { ok: true } };
    }
    if (path === '/reply') {
      if (!i || i.cleaned) return no(410);
      const said = { id: ++this.ids, at: new Date().toISOString(), who: 'you' as const, text: String(b.text) };
      i.thread.push(said);
      return { status: 201, body: { ok: true, comment: said } };
    }
    return no(404);
  }
}
