import { describe, expect, it } from 'vitest';
import { mayLoadData, onceTrue, readWorkspace, worthRestoring, writeWorkspace, type KeptWorkspace } from './workspaceKeep';
import { SESSION_SCHEMA, type SessionFile } from './sessionFile';

// FB12-R2: a reload or a restart lost everything loaded; the workspace is kept and put back.
function memory(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
}

const file = (o: Partial<SessionFile> = {}): SessionFile => ({
  schema: SESSION_SCHEMA,
  savedAt: 1,
  name: '',
  docs: {},
  views: [],
  current: null,
  data: [],
  level: null,
  settings: { waitingRoom: true, follow: { mode: 'off', leader: '' }, invites: [], roles: [] },
  ...o,
});
const ws = (o: Partial<KeptWorkspace> = {}): KeptWorkspace => ({ v: 1, savedAt: Date.now(), tab: 'heat', file: file(), ...o });

describe('the kept workspace', () => {
  it('is written when it changed and read back as it was', () => {
    const s = memory();
    const last = { text: '' };
    const w = ws({ tab: 'match', file: file({ data: [{ name: 'a.parquet', size: 10, fingerprint: 'ab' }], level: { name: 'lvl' } }) });
    expect(writeWorkspace(w, s, last)).toBe(true);
    const back = readWorkspace(s)!;
    expect(back.tab).toBe('match');
    expect(back.file.data).toEqual(w.file.data);
    expect(back.file.level).toEqual({ name: 'lvl' });
    // Unchanged (only the time): not written again.
    s.setItem('heat3d.workspace', 'marker');
    expect(writeWorkspace({ ...w, savedAt: w.savedAt + 5000 }, s, last)).toBe(true);
    expect(s.getItem('heat3d.workspace')).toBe('marker');
  });

  it('reads nothing from garbage, and an unknown tab as the heat tab', () => {
    const s = memory();
    s.setItem('heat3d.workspace', '{nope');
    expect(readWorkspace(s)).toBeNull();
    s.setItem('heat3d.workspace', JSON.stringify({ ...ws(), tab: 'evil' }));
    expect(readWorkspace(s)!.tab).toBe('heat');
  });

  it('is worth putting back only when it holds something', () => {
    expect(worthRestoring(ws())).toBe(false);
    expect(worthRestoring(ws({ tab: 'plan' }))).toBe(true);
    expect(worthRestoring(ws({ file: file({ data: [{ name: 'a', size: 1, fingerprint: 'x' }] }) }))).toBe(true);
    expect(worthRestoring(ws({ file: file({ docs: { board: {} as never } }) }))).toBe(true);
  });

  it('does not load the data by itself again after a page died loading it (no crash loop)', () => {
    const s = memory();
    expect(mayLoadData(s)).toBe(true);
    s.setItem('heat3d.workspace.restoring', String(Date.now()));
    expect(mayLoadData(s)).toBe(false);
  });

  it('a workspace too big for the storage is not kept, and a full storage refuses quietly', () => {
    const s = memory();
    expect(writeWorkspace(ws({ file: file({ name: 'x'.repeat(4_100_000) }) }), s)).toBe(false);
    const full = { ...memory(), setItem: () => { throw new Error('QuotaExceededError'); } } as Storage;
    expect(writeWorkspace(ws({ tab: 'plan' }), full)).toBe(false);
  });
  // FB12-R2 (found by tools/smoke-app-stability.mjs): the "restoring" mark stayed 90 s after the data was back, so an
  // app closed within that time came back without its data. It goes once the data shows.
  it('notices the data once it shows, and stops listening', () => {
    let has = false;
    const fns = new Set<() => void>();
    const subscribe = (fn: () => void) => (fns.add(fn), () => fns.delete(fn));
    let done = 0;
    onceTrue(() => has, subscribe, () => done++);
    fns.forEach((f) => f());
    expect(done).toBe(0);
    has = true;
    [...fns].forEach((f) => f());
    [...fns].forEach((f) => f());
    expect(done).toBe(1);
    expect(fns.size).toBe(0);
    // Already there: at once, nothing to listen to; stopped before: never.
    onceTrue(() => true, subscribe, () => done++);
    expect(done).toBe(2);
    has = false;
    const stop = onceTrue(() => has, subscribe, () => done++);
    stop();
    has = true;
    [...fns].forEach((f) => f());
    expect(done).toBe(2);
  });
});
