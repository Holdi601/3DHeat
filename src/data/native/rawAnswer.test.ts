import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { rawAnswer } from './rawAnswer';

describe('the bytes of a desktop command', () => {
  it('are the same as a buffer and as the list of numbers the text channel gives', () => {
    const bytes = new Uint8Array(new Uint32Array([1264, 864, 0xffffffff]).buffer);
    expect(rawAnswer(bytes.buffer)).toBe(bytes.buffer);
    const got = rawAnswer(JSON.parse(JSON.stringify(Array.from(bytes))));
    expect(got).toBeInstanceOf(ArrayBuffer);
    expect(Array.from(new Uint32Array(got))).toEqual([1264, 864, 0xffffffff]);
    expect(rawAnswer(null)).toBeNull();
  });

  // After one failed request the desktop app's pictures and exposure were read from such a list.
  it('are read through it wherever a command answers with bytes', () => {
    for (const [file, commands] of [
      ['src/render/native/nativeRenderer.ts', ['viewport_read_heat', 'viewport_capture']],
      ['src/reports/kit.ts', ['report_dump']],
      ['src/reports/vault.ts', ['reports_zip_read']],
    ] as const) {
      const src = readFileSync(file, 'utf8');
      for (const c of commands) expect(src, `${file}: ${c}`).toMatch(new RegExp(`rawAnswer\\(await [^;]*'${c}'`));
    }
  });
});
