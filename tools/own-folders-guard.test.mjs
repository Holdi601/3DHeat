import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ownFolder, tried } from './own-folders-guard.mjs';

const local = process.platform === 'win32' ? join(homedir(), 'AppData', 'Local', '3DHeat') : join(homedir(), '.local', 'share', '3dheat');

test("no test can change the user's own folders", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'heat3d-guard-'));
  try {
    const mine = join(dir, 'mine.txt');
    writeFileSync(mine, 'x');
    const there = join(local, 'never-made-by-a-test');
    expect(() => writeFileSync(there, 'x')).toThrow(/own folder/);
    expect(() => mkdirSync(there, { recursive: true })).toThrow(/own folder/);
    expect(() => renameSync(mine, there)).toThrow(/own folder/);
    await expect((async () => writeFile(there, 'x'))()).rejects.toThrow(/own folder/);
    expect(tried).toHaveLength(4);
  } finally {
    tried.length = 0; // these were meant
    rmSync(dir, { recursive: true, force: true });
  }
});

test('other folders are as before', () => {
  expect(ownFolder(join(local, 'library', 'settings.json'))).toBe(true);
  expect(ownFolder(join(tmpdir(), '3DHeat', 'x'))).toBe(false);
  expect(ownFolder(3)).toBe(false);
});
