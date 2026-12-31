/**
 * The shared layers: documents every member of a session sees the same -
 * the tactics board, the marks, the notes, whatever registers itself here.
 * A document is named collections of entities with an `id` plus its own
 * fields, changed by operations (`tactics/ops.ts`: add, set fields, delete,
 * the document's own fields); the last writer wins per field.
 *
 * In a session the host sequences every batch of operations, and each
 * viewer keeps two states per document: the confirmed one (every batch the
 * host numbered, in its order) and its own, the confirmed one with its own
 * batches not yet confirmed on top. A batch from someone else lands on the
 * confirmed state and the viewer's own are put back on top, so everyone ends
 * at the same state, and a batch the host refused simply falls away.
 *
 * Edits are gathered for a tenth of a second and sent as the difference
 * since the last send, so dragging a figure sends ten small batches a
 * second, not one per mouse move.
 *
 * Outside a session the documents are just the viewer's own state; the
 * session file (`sessionFile.ts`) reads and writes them through the same
 * registry.
 */

import { asTold } from './outRules';
import { hashText } from './viewSync';
import { applyDocOps, diffDocs, type DocOp } from '../tactics/ops';
import { applySplice, readSplice, spliceOf, textHash } from './textMerge';
import { ownDocs, registerSharedDoc as registerInApp, setOwnDocs, sharedDoc as appDoc, sharedDocs as appDocs, type OwnDocs, type SharedDoc as AppSharedDoc } from '../state/sharedDocs';

type Fields = Record<string, unknown>;

/** A document as it travels and is saved: its own fields, and its collections. */
export interface DocState {
  meta: Fields;
  colls: Record<string, Fields[]>;
}

/**
 * A shared document (`state/sharedDocs.ts` is where the viewer's modules
 * register theirs: the tactics board, marks, notes, chart signs, ...).
 */
export type SharedDoc = AppSharedDoc;

/** The documents a viewer shares; one per viewer (tests make several). */
export class DocRegistry {
  private docs = new Map<string, SharedDoc>();
  private listeners = new Set<() => void>();

  /** Adds a document (once per key; again replaces it). */
  register(d: SharedDoc): void {
    this.docs.set(d.key, d);
    for (const l of this.listeners) l();
  }

  all(): SharedDoc[] {
    return [...this.docs.values()];
  }

  get(key: string): SharedDoc | undefined {
    return this.docs.get(key);
  }

  /** Calls back when a document registers (a module loaded late joins a session already running). */
  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
}

/** The viewer's own registry (`state/sharedDocs.ts`), seen through the same interface. */
class AppRegistry extends DocRegistry {
  register(d: SharedDoc): void {
    registerInApp(d);
  }
  all(): SharedDoc[] {
    return appDocs();
  }
  get(key: string): SharedDoc | undefined {
    return appDoc(key);
  }
}

export const registry: DocRegistry = new AppRegistry();

/**
 * What of the viewer's own documents goes to the others and how what comes back is put into them (`outGate.ts`): with
 * the viewer's registry nothing goes without it.
 */
export interface DocGate {
  out: (d: SharedDoc, own: object, shared?: object) => object;
  /** `had`: the document as the others had it just before `now`; not known, as one joins. */
  in: (d: SharedDoc, now: object, own: object, had?: object) => object;
}
let appGate: DocGate = { out: (d) => d.empty(), in: (_d, now) => now };
export function setDocGate(g: DocGate): void {
  appGate = g;
}
const OPEN: DocGate = { out: (_d, own) => own, in: (_d, now) => now };

/** Adds a document to the shared layers (once per key; again replaces it). */
export function registerSharedDoc(d: SharedDoc): void {
  registry.register(d);
}

export function sharedDocs(): SharedDoc[] {
  return registry.all();
}

export function sharedDoc(key: string): SharedDoc | undefined {
  return registry.get(key);
}

/** A document's state as it travels. */
export function toDocState(state: object, colls: readonly string[]): DocState {
  const meta: Fields = {};
  const out: Record<string, Fields[]> = {};
  const isColl = new Set(colls);
  for (const [k, v] of Object.entries(state)) {
    if (isColl.has(k)) out[k] = (Array.isArray(v) ? v : []) as Fields[];
    else if (v !== undefined) meta[k] = v;
  }
  for (const c of colls) out[c] ??= [];
  return { meta, colls: out };
}

/** The viewer's state of a document from how it travels. */
export function fromDocState(ds: DocState, d: SharedDoc): object {
  const out: Fields = { ...(d.empty() as Fields), ...(ds.meta ?? {}) };
  // A collection the state does not name keeps the empty document's (a board's base layer).
  for (const c of d.colls) out[c] = Array.isArray(ds.colls?.[c]) ? ds.colls[c] : ((out[c] as Fields[] | undefined) ?? []);
  return out;
}

/**
 * A document as text, the same for everyone who holds the same document. The host builds its copy from the edits,
 * a member reads it from the server's snapshot, and `JSON.stringify` of the two differed while nothing did: a field
 * taken out and set again stood last here and first there, a field the document never set was missing here and the
 * empty document's there, and the server read some decimals back one digit off. The member then asked twice for a
 * fresh copy, its line dropping each time (2026-12-20, a real session). So: keys sorted, a field never
 * set as the empty document has it, empty lists left out, numbers to twelve digits.
 */
export function docText(doc: object, empty: object): string {
  const canon = (v: unknown): unknown => {
    if (typeof v === 'number') return Number.isFinite(v) ? Number(v.toPrecision(12)) + 0 : null;
    if (Array.isArray(v)) return v.map(canon);
    if (!v || typeof v !== 'object') return v;
    const o = v as Fields;
    return Object.fromEntries(
      Object.keys(o)
        .filter((k) => o[k] !== undefined)
        .sort()
        .map((k) => [k, canon(o[k])]),
    );
  };
  const all = canon({ ...empty, ...doc }) as Fields;
  return JSON.stringify(Object.fromEntries(Object.entries(all).filter(([, v]) => !(Array.isArray(v) && !v.length))));
}

/** The host's digest names its hashes by how they are made (`docText`): `docs` was the way before, which differed between equal documents. */
export const HASHES = 'docs2';

/** The hashes a host's digest holds: none to compare from a host of an older build, null when it names no documents at all. */
export function hashesIn(x: Record<string, unknown>): Record<string, unknown> | null {
  const h = x[HASHES];
  if (h && typeof h === 'object') return h as Record<string, unknown>;
  return x.docs && typeof x.docs === 'object' ? {} : null;
}

/** Whether a document is under fog of war now (`fog: {on, reveal}` in its own fields): the server sends it to each member as their side sees it. */
export function underFog(doc: unknown): boolean {
  const f = doc && typeof doc === 'object' ? (doc as { fog?: { on?: unknown; reveal?: unknown } }).fog : undefined;
  return !!f && typeof f === 'object' && f.on === true && f.reveal !== true;
}

/** A document's state checked as it arrives: an object of an object and arrays of entities with ids. */
export function readDocState(v: unknown): DocState | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as { meta?: unknown; colls?: unknown };
  const meta = o.meta && typeof o.meta === 'object' && !Array.isArray(o.meta) ? (o.meta as Fields) : {};
  const colls: Record<string, Fields[]> = {};
  if (o.colls && typeof o.colls === 'object') {
    for (const [k, xs] of Object.entries(o.colls as Record<string, unknown>)) {
      if (!Array.isArray(xs)) return null;
      colls[k] = xs.filter((x): x is Fields => !!x && typeof x === 'object' && typeof (x as Fields).id === 'string');
    }
  }
  return { meta, colls };
}

// ---------------------------------------------------------------- the sync

export interface OutBatch {
  doc: string;
  id: string;
  ops: DocOp[];
}

/** A batch's operations, at most per message. */
const MAX_OPS = 400;
/** A batch's JSON, at most per message (the server takes 64 KiB a message). */
const MAX_BYTES = 40_000;

let nextBatch = 0;
const batchId = () => `b${Date.now().toString(36)}${(nextBatch = (nextBatch + 1) % 1e6).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Operations cut into batches that each fit one message; an operation too big alone is left out (returned). */
export function chunkOps(ops: DocOp[]): { chunks: DocOp[][]; tooBig: DocOp[] } {
  const chunks: DocOp[][] = [];
  const tooBig: DocOp[] = [];
  let cur: DocOp[] = [];
  let bytes = 0;
  for (const o of ops) {
    const n = JSON.stringify(o).length;
    if (n > MAX_BYTES) {
      tooBig.push(o);
      continue;
    }
    if (cur.length && (cur.length >= MAX_OPS || bytes + n > MAX_BYTES)) {
      chunks.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(o);
    bytes += n;
  }
  if (cur.length) chunks.push(cur);
  return { chunks, tooBig };
}

interface DocSync {
  doc: SharedDoc | null;
  key: string;
  /** Every batch the host numbered, applied in its order; for a document no module here knows, its raw state. */
  confirmed: object;
  raw: DocState | null;
  /** This viewer's batches sent and not yet numbered, oldest first. */
  pending: OutBatch[];
  /** The viewer's state as of the last send or rebase, as its own store reads it (a newer version's fields it does not know left out): edits since are the next batch. */
  base: object;
  /** The document without its private entities, for the state it was read from. */
  memo?: { from: object; part: object };
  /** The host opened a session file: its own document from it, which the next state from the server goes into (`expect`). */
  own?: object;
  /** Corrections of merged text owed to the server (the host's, `correct`). */
  fixes?: DocOp[];
  /** The document as the server keeps it (text as sent), for a document with merging text. */
  server?: object;
  /** Corrections sent, by entity field: not sent again for the same text. */
  sent?: Map<string, string>;
}

/** Where a state comes in: this viewer's own document when it is not the one in the store, and what the others had before. */
interface From {
  own?: object;
  had?: object;
}

type Ent = Record<string, unknown>;

/** Fields an edit carries beside a text field: its splice (`sp_`), or that it only corrects the server (`fx_`). */
const SPLICE = 'sp_';
const FIX = 'fx_';

/** An entity this viewer keeps to itself (`private: true`): never sent, kept through what arrives. */
const isPrivate = (e: unknown) => !!e && typeof e === 'object' && (e as Ent).private === true;

type PrivateTest = (coll: string, e: Ent) => boolean;
const testOf = (d: Pick<SharedDoc, 'privacy'>, state: object): PrivateTest => d.privacy?.(state) ?? ((_c, e) => isPrivate(e));

/** A document without its private entities (the same object when it has none). */
export function sharedPart(state: object, colls: readonly string[], d: Pick<SharedDoc, 'privacy'> = {}): object {
  const st = state as Record<string, unknown>;
  const test = testOf(d, state);
  let out: Record<string, unknown> | null = null;
  for (const c of colls) {
    const xs = st[c];
    if (!Array.isArray(xs) || !xs.some((x) => test(c, x as Ent))) continue;
    out ??= { ...st };
    out[c] = xs.filter((x) => !test(c, x as Ent));
  }
  return out ?? state;
}

/** `state` with this viewer's private entities of `own` put back (where `state` has no entity of that id). */
function withPrivate(state: object, own: object, colls: readonly string[], d: Pick<SharedDoc, 'privacy'>): object {
  const mine = own as Record<string, unknown>;
  const test = testOf(d, own);
  let out: Record<string, unknown> | null = null;
  for (const c of colls) {
    const xs = mine[c];
    if (!Array.isArray(xs)) continue;
    const priv = (xs as Ent[]).filter((x) => test(c, x));
    if (!priv.length) continue;
    out ??= { ...(state as Record<string, unknown>) };
    const cur = (Array.isArray(out[c]) ? out[c] : []) as Ent[];
    const ids = new Set(cur.map((x) => x.id));
    out[c] = [...cur, ...priv.filter((x) => !ids.has(x.id))];
  }
  return out ?? state;
}

/** The viewer's `own` document with what is private of the one in the store `now`: theirs too, made or changed since. */
function withNewPrivate(own: object, now: object, colls: readonly string[], d: Pick<SharedDoc, 'privacy'>): object {
  const st = now as Record<string, unknown>;
  const test = testOf(d, now);
  let out: Record<string, unknown> | null = null;
  for (const c of colls) {
    const priv = Array.isArray(st[c]) ? (st[c] as Ent[]).filter((x) => test(c, x)) : [];
    if (!priv.length) continue;
    out ??= { ...(own as Record<string, unknown>) };
    const was = (Array.isArray(out[c]) ? out[c] : []) as Ent[];
    out[c] = [...was.map((x) => priv.find((y) => y.id === x.id) ?? x), ...priv.filter((x) => !was.some((y) => y.id === x.id))];
  }
  return out ?? own;
}

/** An entity without the fields that only travel (splices, corrections). */
function clean(e: Ent): Ent {
  let out: Ent | null = null;
  for (const k of Object.keys(e)) {
    if (!k.startsWith(SPLICE) && !k.startsWith(FIX)) continue;
    out ??= { ...e };
    delete out[k];
  }
  return out ?? e;
}

/**
 * The shared layers of one session. Built when the viewer joins, dropped
 * when it leaves; `send` hands a batch to the connection.
 */
export class SharedSync implements OwnDocs {
  private byKey = new Map<string, DocSync>();
  /** Each document's own state from before the session, put back when the viewer leaves (not the host's). */
  private backup = new Map<string, object>();
  private unsub: () => void;
  private started = false;
  private host = false;

  constructor(
    private send: (b: OutBatch) => void,
    private onTooBig: (n: number) => void = () => {},
    private reg: DocRegistry = registry,
    private given?: DocGate,
  ) {
    this.unsub = reg.onChange(() => this.adopt());
  }

  private get gate(): DocGate {
    return this.given ?? (this.reg === registry ? appGate : OPEN);
  }

  private adopt(): void {
    for (const d of this.reg.all()) {
      const s = this.byKey.get(d.key);
      if (!s) {
        if (this.started) this.attachNew(d);
      } else if (!s.doc) {
        // A module that registered after the snapshot: its document from the raw state.
        s.doc = d;
        if (!this.backup.has(d.key)) this.backup.set(d.key, d.get());
        s.confirmed = s.raw ? fromDocState(s.raw, d) : d.empty();
        s.raw = null;
        this.rebase(s);
      }
    }
  }

  /**
   * The whole state from the host (joining, or the host opened a session
   * file). As the host, a document the server lacks is seeded from this
   * viewer's own: everything in it goes out as the first batches.
   */
  snapshot(states: Record<string, DocState>, asHost: boolean): void {
    this.host = asHost;
    if (!asHost && !this.started && this.reg === registry) setOwnDocs(this);
    for (const s of this.byKey.values()) this.flush(s);
    const keys = new Set([...Object.keys(states), ...this.reg.all().map((d) => d.key)]);
    for (const key of keys) {
      const d = this.reg.get(key) ?? null;
      const st = states[key];
      let s = this.byKey.get(key);
      if (!s) {
        s = { doc: d, key, confirmed: {}, raw: null, pending: [], base: {} };
        this.byKey.set(key, s);
        if (d && !asHost && !this.started) this.backup.set(key, d.get());
      }
      if (!d) {
        s.raw = st ?? null;
        continue;
      }
      // Away for a while: what changed since is told from what was there.
      const had = this.started && Object.keys(s.confirmed).length ? this.local(s) : undefined;
      const empty = !st || Object.values(st.colls ?? {}).every((xs) => !xs.length) && !Object.keys(st.meta ?? {}).length;
      if (asHost && empty) {
        // The server has nothing: what this viewer has goes out, all of it
        // (from nothing, so every field is in it), onto an empty document here.
        s.confirmed = d.empty();
        s.base = {};
        continue;
      }
      s.confirmed = fromDocState(st ?? { meta: {}, colls: {} }, d);
      if (d.text || d.young) {
        s.server = s.confirmed;
        s.sent = undefined;
        const c = { ...(s.confirmed as Record<string, unknown>) };
        for (const coll of new Set([...Object.keys(d.text ?? {}), ...Object.keys(d.young ?? {})])) if (Array.isArray(c[coll])) c[coll] = (c[coll] as Ent[]).map(clean);
        s.confirmed = c;
      }
      const { own } = s;
      s.own = undefined;
      this.rebase(s, own ? { own } : { had });
    }
    this.started = true;
  }

  /** The host has sent these to the server (`statesOut`): they come back without what was held back, which stays here. */
  expect(states: Record<string, DocState>): void {
    for (const s of this.byKey.values()) s.own = s.doc && states[s.key] && !OF_NOW.has(s.key) ? fromDocState(states[s.key], s.doc) : undefined;
  }

  /** A batch the host numbered. */
  remote(doc: string, id: string, ops: DocOp[]): void {
    let s = this.byKey.get(doc);
    if (!s) {
      const d = this.reg.get(doc) ?? null;
      s = { doc: d, key: doc, confirmed: d ? d.empty() : {}, raw: d ? null : { meta: {}, colls: {} }, pending: [], base: d ? d.get() : {} };
      this.byKey.set(doc, s);
    }
    if (!s.doc) {
      // Kept raw for the session file; applied as plain data.
      const st = s.raw ?? { meta: {}, colls: {} };
      const colls = new Set<string>(Object.keys(st.colls));
      for (const o of ops) if (o.op !== 'meta') colls.add(o.coll);
      const obj = applyDocOps({ ...st.meta, ...st.colls } as object, ops, [...colls]);
      s.raw = toDocState(obj, [...colls]);
      return;
    }
    this.flush(s);
    const had = this.local(s);
    s.confirmed = this.applyOps(s, s.confirmed, ops);
    if (s.doc.text || s.doc.young) {
      s.server = applyDocOps(s.server ?? s.doc.empty(), ops, s.doc.colls);
      this.correct(s);
    }
    const i = s.pending.findIndex((b) => b.id === id);
    if (i >= 0) {
      const [mine] = s.pending.splice(i, 1);
      // Ours, whole (the host dropped none of it), and nothing of anyone else's came between: the viewer has this already.
      if (i === 0 && mine.ops.length === ops.length && !s.fixes?.length) return;
    }
    this.rebase(s, { had });
  }

  /** The host refused a batch of ours: it falls away. */
  refused(id: string): void {
    for (const s of this.byKey.values()) {
      const i = s.pending.findIndex((b) => b.id === id);
      if (i < 0) continue;
      this.flush(s);
      s.pending.splice(i, 1);
      this.rebase(s, { fell: true });
    }
  }

  /**
   * The server took a batch of ours (its ack). Its numbered copy comes before
   * the ack, so it is normally gone from `pending` by now; still there, the
   * copy never reached this viewer (the connection dropped between the two
   * and a snapshot caught it up, which has it). It waits no longer: left
   * waiting it would be laid over every later state, and a mark erased by
   * someone else would come back here.
   */
  acked(id: string): void {
    for (const s of this.byKey.values()) {
      const i = s.pending.findIndex((b) => b.id === id);
      if (i < 0) continue;
      this.flush(s);
      s.pending.splice(i, 1);
      this.rebase(s, { fell: true });
    }
  }

  /** The batches not yet numbered, to send again after a reconnect (the host applies each once). */
  unconfirmed(): OutBatch[] {
    return [...this.byKey.values()].flatMap((s) => s.pending);
  }

  /** Each document as the server numbered it so far, hashed: the same for everyone at the same sequence number. */
  confirmedHashes(): Record<string, string> {
    const out: Record<string, string> = {};
    // A document under fog of war differs by design: each member has it as their side sees it (`fog.rs`).
    for (const [k, s] of this.byKey) if (s.doc && !underFog(s.confirmed)) out[k] = hashText(docText(s.confirmed, s.doc.empty()));
    return out;
  }

  pendingCount(): number {
    let n = 0;
    for (const s of this.byKey.values()) n += s.pending.length;
    return n;
  }

  /** Sends what was edited since the last send, for every document. Called ten times a second. */
  tick(): void {
    if (!this.started) return;
    for (const d of this.reg.all()) if (!this.byKey.has(d.key)) this.attachNew(d);
    if ([...this.byKey.values()].some((s) => !s.doc && this.reg.get(s.key))) this.adopt();
    for (const s of this.byKey.values()) this.flush(s);
  }

  /**
   * A document the session has not seen: the host's goes out whole (the
   * first batches seed it); a member's own is kept aside and the member
   * starts from the session's, empty.
   */
  private attachNew(d: SharedDoc): void {
    const s: DocSync = { doc: d, key: d.key, confirmed: d.empty(), raw: null, pending: [], base: this.host ? {} : d.empty() };
    this.byKey.set(d.key, s);
    if (this.host) return;
    this.backup.set(d.key, d.get());
    this.rebase(s);
  }

  /** The document as this viewer shares it: without its private entities. */
  private read(s: DocSync): object {
    const d = s.doc!;
    const cur = d.get();
    // What the others have of it already is what was read last.
    return this.gate.out(d, this.part(s, cur), s.base);
  }

  private part(s: DocSync, cur: object): object {
    if (s.memo?.from !== cur) s.memo = { from: cur, part: sharedPart(cur, s.doc!.colls, s.doc!) };
    return s.memo!.part;
  }

  /** Puts a state in, with this viewer's private entities kept. */
  private write(s: DocSync, state: object, from: From): void {
    const d = s.doc!;
    const own = from.own ?? d.get();
    const mine = this.part(s, own);
    const out = this.gate.out(d, mine, from.had);
    d.set(withPrivate(this.gate.in(d, state, mine, from.had), own, d.colls, d));
    // What the store made of it: a field of a newer version it leaves out, an entity it cannot read, is no edit of
    // this viewer's - said as one, everyone lost it.
    s.base = asTold(this.gate.out(d, this.part(s, d.get()), state), state, mine, out, this.host) as object;
  }

  /** The fields of a collection older versions do not know (`SharedDoc.young`). */
  private young(s: DocSync, coll: string): readonly string[] {
    return s.doc?.young?.[coll] ?? [];
  }

  /** Operations as they go out: a young field taken out is set to null, as only an older version says it is gone. */
  private outgoing(s: DocSync, ops: DocOp[]): DocOp[] {
    if (!s.doc?.young) return ops;
    return ops.map((o) => {
      const gone = o.op === 'set' && o.unset?.length ? o.unset.filter((k) => this.young(s, o.coll).includes(k)) : [];
      if (o.op !== 'set' || !gone.length) return o;
      const { unset, ...rest } = o;
      const left = unset!.filter((k) => !gone.includes(k));
      return { ...rest, fields: { ...o.fields, ...Object.fromEntries(gone.map((k) => [k, null])) }, ...(left.length ? { unset: left } : {}) };
    });
  }

  /** The text fields of a collection that merge (`SharedDoc.text`). */
  private textFields(s: DocSync, coll: string): readonly string[] {
    return s.doc?.text?.[coll] ?? [];
  }

  /**
   * Operations laid onto a state: a text field's edit laid onto the text as
   * it is now (its splice), not over it; a correction for the server left out,
   * and what an older version says is gone because it does not know it (`young`).
   * Every viewer does this in the session's order, so all end at the same text.
   */
  private applyOps(s: DocSync, state: object, ops: DocOp[]): object {
    const colls = s.doc!.colls;
    if (!s.doc?.text && !s.doc?.young) return applyDocOps(state, ops, colls);
    const out: DocOp[] = [];
    for (const raw of ops) {
      let o = raw;
      if (o.op === 'set' && o.unset?.length && s.doc.young) {
        const young = this.young(s, o.coll);
        const unset = o.unset.filter((k) => !young.includes(k));
        o = { ...o, unset };
        if (!unset.length && !Object.keys(o.fields).length) continue;
      }
      if (o.op === 'add') {
        out.push({ ...o, value: clean(o.value) });
        continue;
      }
      if (o.op !== 'set' || !Object.keys(o.fields).some((k) => k.startsWith(SPLICE) || k.startsWith(FIX))) {
        out.push(o);
        continue;
      }
      const fields: Ent = {};
      const cur = ((state as Record<string, Ent[]>)[o.coll] ?? []).find((e) => e.id === o.id);
      for (const [k, v] of Object.entries(o.fields)) {
        if (k.startsWith(SPLICE) || k.startsWith(FIX)) continue;
        if (o.fields[FIX + k] !== undefined) continue;
        const sp = readSplice(o.fields[SPLICE + k]);
        const now = cur?.[k];
        fields[k] = sp && typeof v === 'string' && typeof now === 'string' ? applySplice(now, sp, v) : v;
      }
      if (Object.keys(fields).length || o.unset?.length) out.push({ ...o, fields });
    }
    return applyDocOps(state, out, colls);
  }

  /** Each text field's edit with its splice, from what the field was at the last send. */
  private withSplices(s: DocSync, ops: DocOp[]): DocOp[] {
    if (!s.doc?.text) return ops;
    return ops.map((o) => {
      if (o.op !== 'set') return o;
      const tf = this.textFields(s, o.coll);
      if (!tf.length) return o;
      const was = ((s.base as Record<string, Ent[]>)[o.coll] ?? []).find((e) => e.id === o.id);
      let fields: Ent | null = null;
      for (const f of tf) {
        const v = o.fields[f];
        const before = was?.[f];
        if (typeof v !== 'string' || typeof before !== 'string') continue;
        const sp = spliceOf(before, v);
        if (!sp) continue;
        fields ??= { ...o.fields };
        fields[SPLICE + f] = sp;
      }
      return fields ? { ...o, fields } : o;
    });
  }

  /**
   * The server keeps a text field as it was sent; the viewers keep it merged
   * (`applyOps`). Where the two differ, the host sends the merged text as a
   * correction, which the viewers skip and the server stores - so whoever
   * joins later gets the merged text too. Checked again after every batch
   * until they agree (a correction overtaken by another edit is followed by
   * the next).
   */
  private correct(s: DocSync): void {
    if (!this.host || !s.server || !(s.doc?.text || s.doc?.young)) return;
    for (const coll of new Set([...Object.keys(s.doc.text ?? {}), ...Object.keys(s.doc.young ?? {})])) {
      const fieldsOf = this.textFields(s, coll);
      const raw = new Map(((((s.server as Record<string, Ent[]>)[coll] ?? []) as Ent[]).map((e) => [e.id, e])));
      for (const e of ((s.confirmed as Record<string, Ent[]>)[coll] ?? []) as Ent[]) {
        const r = raw.get(e.id);
        if (!r) continue;
        const fields: Ent = {};
        for (const f of fieldsOf) {
          if (typeof e[f] !== 'string' || r[f] === e[f]) continue;
          const key = `${coll}/${String(e.id)}/${f}`;
          if (s.sent?.get(key) === e[f]) continue;
          (s.sent ??= new Map()).set(key, e[f] as string);
          fields[f] = e[f];
          fields[FIX + f] = textHash(e[f] as string);
        }
        // Taken off the server's copy by an older version: put back there, for whoever joins later.
        for (const f of this.young(s, coll)) {
          const key = `${coll}/${String(e.id)}/${f}`;
          if (e[f] === undefined || e[f] === null || r[f] !== undefined) {
            s.sent?.delete(key);
            continue;
          }
          const text = JSON.stringify(e[f]);
          if (s.sent?.get(key) === text) continue;
          (s.sent ??= new Map()).set(key, text);
          fields[f] = e[f];
          fields[FIX + f] = textHash(text);
        }
        if (Object.keys(fields).length) (s.fixes ??= []).push({ op: 'set', coll, id: String(e.id), fields });
      }
    }
  }

  private flush(s: DocSync): void {
    if (!s.doc) return;
    // A drag under way: its places go to the others apart from the document (`boardLive.ts`), the end of it here.
    if (s.doc.holding?.()) return;
    const cur = this.read(s);
    if (cur === s.base && !s.fixes?.length) return;
    const ops = [...(cur === s.base ? [] : this.withSplices(s, this.outgoing(s, diffDocs(s.base, cur, s.doc.colls)))), ...(s.fixes ?? [])];
    s.fixes = undefined;
    s.base = cur;
    if (!ops.length) return;
    const { chunks, tooBig } = chunkOps(ops);
    if (tooBig.length) this.onTooBig(tooBig.length);
    for (const c of chunks) {
      const b: OutBatch = { doc: s.key, id: batchId(), ops: c };
      s.pending.push(b);
      this.send(b);
    }
  }

  /** The session's document with this viewer's batches on their way in it. */
  private local(s: DocSync): object {
    let local = s.confirmed;
    for (const b of s.pending) local = this.applyOps(s, local, b.ops);
    // Every collection there, even one nobody has added to yet.
    const missing = s.doc!.colls.filter((c) => !Array.isArray((local as Record<string, unknown>)[c]));
    return missing.length ? { ...local, ...Object.fromEntries(missing.map((c) => [c, []])) } : local;
  }

  /** `fell`: a batch of ours fell away, nobody changed anything. */
  private rebase(s: DocSync, from: From & { fell?: boolean } = {}): void {
    if (!s.doc) return;
    const local = this.local(s);
    this.write(s, local, from.fell ? { had: local } : from);
  }

  /** Every document as this viewer has it: for the session file, with those no module here knows. */
  states(): Record<string, DocState> {
    const out: Record<string, DocState> = {};
    for (const s of this.byKey.values()) {
      if (s.doc) out[s.key] = toDocState(this.part(s, s.doc.get()), s.doc.colls);
      else if (s.raw) out[s.key] = s.raw;
    }
    return out;
  }

  keptOwn(key: string, now: object): object {
    const own = this.backup.get(key);
    const d = this.reg.get(key);
    return own && d ? withNewPrivate(own, now, d.colls, d) : now;
  }

  readOwn(key: string, own: object, now: object): object {
    const d = this.reg.get(key);
    if (!d || !this.backup.has(key)) return own;
    this.backup.set(key, own);
    return withPrivate(sharedPart(now, d.colls, d), own, d.colls, d);
  }

  /** The session ended for this viewer: its own documents back (not for the host, whose they are). */
  close(restore: boolean): void {
    this.unsub();
    if (restore)
      for (const key of this.backup.keys()) {
        const d = this.reg.get(key);
        d?.set(this.keptOwn(key, d.get()));
      }
    if (ownDocs() === this) setOwnDocs(null);
    this.byKey.clear();
    this.backup.clear();
  }
}

/** What is said of the host's screen as it is now, never out of a file. */
const OF_NOW = new Set(['host-room', 'heattiles']);

/** Saved states as they go to the session's server (`sessionFile.ts`): what may go of them. */
export function statesOut(states: Record<string, DocState>): Record<string, DocState> {
  return Object.fromEntries(
    Object.entries(states).flatMap(([key, st]) => {
      const d = sharedDoc(key);
      return d && !OF_NOW.has(key) ? [[key, toDocState(appGate.out(d, sharedPart(fromDocState(st, d), d.colls, d)), d.colls)]] : [];
    }),
  );
}

/** Every registered document's state now (outside a session: the viewer's own). */
export function localStates(): Record<string, DocState> {
  const out: Record<string, DocState> = {};
  for (const d of sharedDocs()) out[d.key] = toDocState(d.get(), d.colls);
  return out;
}

/** Puts saved states into the registered documents; returns the keys no module here knows. */
export function loadLocalStates(states: Record<string, DocState>): string[] {
  const unknown: string[] = [];
  for (const [key, st] of Object.entries(states)) {
    const d = sharedDoc(key);
    if (!d) {
      unknown.push(key);
      continue;
    }
    d.set(fromDocState(st, d));
  }
  return unknown;
}
