import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sourceFiles } from './source-files.mjs';

const made = [];
afterEach(() => made.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('the source files the tests look through', () => {
  it('are always as they are on the disk now, though their texts are kept', () => {
    const top = mkdtempSync(join(tmpdir(), 'heat3d-sources-'));
    made.push(top);
    const o = { dir: join(top, 'src'), kept: join(top, 'kept') };
    mkdirSync(join(o.dir, 'ui'), { recursive: true });
    writeFileSync(join(o.dir, 'a.ts'), 'one');
    writeFileSync(join(o.dir, 'a.test.ts'), 'its test');
    writeFileSync(join(o.dir, 'words.json'), '{}');
    writeFileSync(join(o.dir, 'ui/b.tsx'), 'two');
    const texts = (more = {}) => Object.fromEntries(sourceFiles({ ...o, ...more }).map((f) => [f.rel, f.text]));
    expect(texts()).toEqual({ 'a.ts': 'one', 'ui/b.tsx': 'two' });
    expect(texts({ tests: true })['a.test.ts']).toBe('its test');
    // As long as before, only at another time.
    writeFileSync(join(o.dir, 'a.ts'), 'eno');
    utimesSync(join(o.dir, 'a.ts'), 1, 1);
    expect(texts()['a.ts']).toBe('eno');
    rmSync(join(o.dir, 'ui/b.tsx'));
    writeFileSync(join(o.dir, 'c.ts'), 'three');
    expect(texts()).toEqual({ 'a.ts': 'eno', 'c.ts': 'three' });
  });
});
