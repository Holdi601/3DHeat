import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PickedFile } from './filePick';
import {
  keepHandlesOf,
  keptHandles,
  noteDropRoots,
  noteRoot,
  reopenKept,
  rootOfFile,
  rootsPermission,
  setHandleStore,
  walkHandle,
  type DirHandleLike,
  type FileHandleLike,
  type HandleLike,
  type KeptHandles,
} from './fileHandles';

function file(name: string, body = 'x'): File {
  return new File([body], name);
}

function fh(name: string, perm: { now: PermissionState; asked?: PermissionState } = { now: 'granted' }, gone = false): FileHandleLike & { asked: number } {
  const h = {
    kind: 'file' as const,
    name,
    asked: 0,
    getFile: async () => {
      if (gone) throw new Error('NotFoundError');
      return file(name);
    },
    queryPermission: async () => perm.now,
    requestPermission: async () => {
      h.asked++;
      perm.now = perm.asked ?? perm.now;
      return perm.now;
    },
  };
  return h;
}

function dh(name: string, children: HandleLike[], perm: { now: PermissionState; asked?: PermissionState } = { now: 'granted' }): DirHandleLike & { asked: number } {
  const h = {
    kind: 'directory' as const,
    name,
    asked: 0,
    async *values() {
      yield* children;
    },
    queryPermission: async () => perm.now,
    requestPermission: async () => {
      h.asked++;
      perm.now = perm.asked ?? perm.now;
      return perm.now;
    },
  };
  return h;
}

let kept: KeptHandles | null = null;
beforeEach(() => {
  kept = null;
  setHandleStore({ get: async () => kept, put: async (v) => void (kept = v) });
});
afterEach(() => setHandleStore(null));

describe('file handles kept for the next page', () => {
  it('walks a folder handle with paths under its name', async () => {
    const root = dh('matches', [fh('a.parquet'), dh('sub', [fh('b.parquet')]), fh('c.csv')]);
    const got = await walkHandle(root);
    expect(got.map((f) => f.relativePath).sort()).toEqual(['matches/a.parquet', 'matches/c.csv', 'matches/sub/b.parquet']);
  });

  it('keeps the roots of the loaded files and only the paths loaded', async () => {
    const root = dh('matches', [fh('a.parquet'), fh('b.parquet')]);
    const files = await walkHandle(root);
    noteRoot(files, root);
    // Only a was loaded (b was filtered out by the data panel).
    const loaded = files.filter((f) => f.relativePath.endsWith('a.parquet'));
    expect(await keepHandlesOf(loaded)).toBe('whole');
    expect((await keptHandles())?.paths).toEqual(['matches/a.parquet']);
    expect((await keptHandles())?.roots).toEqual([root]);
  });

  it('keeps nothing for files without a handle (plain input), so an older pick never comes back instead', async () => {
    kept = { v: 1, savedAt: 1, roots: [fh('old.parquet')], paths: ['old.parquet'] };
    expect(await keepHandlesOf([{ file: file('x.parquet'), relativePath: 'x.parquet' }])).toBe('none');
    expect(await keptHandles()).toBeNull();
  });

  it('says "some" when only part of a pick has handles', async () => {
    const h = fh('a.parquet');
    const a: PickedFile = { file: file('a.parquet'), relativePath: 'a.parquet' };
    noteRoot([a], h);
    expect(await keepHandlesOf([a, { file: file('b.parquet'), relativePath: 'b.parquet' }])).toBe('some');
  });

  it('reads the kept files back by themselves where reading is still allowed, in the order loaded', async () => {
    const root = dh('m', [fh('b.parquet'), fh('a.parquet'), fh('other.parquet')]);
    const one = fh('solo.csv');
    kept = { v: 1, savedAt: 1, roots: [root, one], paths: ['m/b.parquet', 'solo.csv', 'm/a.parquet'] };
    expect(await rootsPermission(kept.roots)).toBe('granted');
    const { files, refused } = await reopenKept(kept, false);
    expect(refused).toBe(0);
    expect(files.map((f) => f.relativePath)).toEqual(['m/b.parquet', 'solo.csv', 'm/a.parquet']);
    // Kept again on the next load: the roots are known for the files read back.
    expect(rootOfFile(files[0].file)).toBe(root);
  });

  it('asks only with a click: without one a root the browser would ask about is left out', async () => {
    const root = dh('m', [fh('a.parquet')], { now: 'prompt', asked: 'granted' });
    kept = { v: 1, savedAt: 1, roots: [root], paths: ['m/a.parquet'] };
    expect(await rootsPermission(kept.roots)).toBe('prompt');
    const quiet = await reopenKept(kept, false);
    expect(quiet.files).toEqual([]);
    expect(quiet.refused).toBe(1);
    expect(root.asked).toBe(0);
    const asked = await reopenKept(kept, true);
    expect(root.asked).toBe(1);
    expect(asked.files.map((f) => f.relativePath)).toEqual(['m/a.parquet']);
  });

  it('a refused or vanished root is counted, the rest still comes back', async () => {
    const no = fh('no.csv', { now: 'prompt', asked: 'denied' });
    const gone = fh('gone.csv', { now: 'granted' }, true);
    const ok = fh('ok.csv');
    kept = { v: 1, savedAt: 1, roots: [no, gone, ok], paths: ['no.csv', 'gone.csv', 'ok.csv'] };
    expect(await rootsPermission([no, ok])).toBe('prompt');
    const r = await reopenKept(kept, true);
    expect(r.files.map((f) => f.relativePath)).toEqual(['ok.csv']);
    expect(r.refused).toBe(2);
  });

  it('matches a drop\'s handles to its files (folder by prefix, file by name)', async () => {
    const dir = dh('drop', []);
    const one = fh('x.csv');
    const files: PickedFile[] = [
      { file: file('a.parquet'), relativePath: 'drop/a.parquet' },
      { file: file('x.csv'), relativePath: 'x.csv' },
      { file: file('y.csv'), relativePath: 'y.csv' },
    ];
    await noteDropRoots(files, [Promise.resolve(dir), Promise.resolve(one), Promise.resolve(null)]);
    expect(rootOfFile(files[0].file)).toBe(dir);
    expect(rootOfFile(files[1].file)).toBe(one);
    expect(rootOfFile(files[2].file)).toBeUndefined();
  });
});
