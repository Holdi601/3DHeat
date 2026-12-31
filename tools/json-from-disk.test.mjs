import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { jsonFiles, rewrite } from './json-from-disk.mjs';

describe('JSON collections in test runs', () => {
  it('are what import.meta.glob gives: the same names, all at once or one by one', async () => {
    const d = mkdtempSync(join(tmpdir(), 'heat3d-json-'));
    try {
      for (const l of ['en', 'de']) {
        mkdirSync(join(d, 'texts', l), { recursive: true });
        for (const f of ['b', 'a']) writeFileSync(join(d, 'texts', l, `${f}.json`), JSON.stringify({ from: `${l}/${f}` }));
      }
      writeFileSync(join(d, 'texts', 'en', 'note.txt'), 'not a text');
      const url = pathToFileURL(join(d, 'index.ts')).href;
      expect(jsonFiles(url, './texts/en/*.json', { eager: true })).toEqual({ './texts/en/a.json': { from: 'en/a' }, './texts/en/b.json': { from: 'en/b' } });
      const others = jsonFiles(url, ['./texts/*/*.json', '!./texts/en/*.json'], {});
      expect(Object.keys(others)).toEqual(['./texts/de/a.json', './texts/de/b.json']);
      expect(await others['./texts/de/b.json']()).toEqual({ from: 'de/b' });
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('are found in the source; every other collection stays with Vite', () => {
    const json = "const a = import.meta.glob<Record<string, string>>(['../x/*.json', '!../x/b.json'], { eager: true, import: 'default' });";
    expect(rewrite(json)).toBe("const a = globalThis.__heat3dJsonFiles(import.meta.url, ['../x/*.json', '!../x/b.json'], { eager: true, import: 'default' });");
    expect(rewrite("import.meta.glob('./x/*.ts', { import: 'default' })")).toBeNull();
    expect(rewrite("import.meta.glob('./x/*.json')")).toBeNull();
    expect(rewrite("import.meta.glob('./**/*.json', { import: 'default' })")).toBeNull();
  });

  it('the English texts are not loaded as modules', async () => {
    const { t } = await import('../src/i18n/index.ts');
    expect(t('race.ui.coach.find.button')).not.toContain('race.ui');
    expect(typeof globalThis.__heat3dJsonFiles).toBe('function');
  });
});
