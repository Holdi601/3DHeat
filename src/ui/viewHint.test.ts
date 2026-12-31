import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const locales = join(__dirname, '../i18n/locales');

describe('the key hint under the view', () => {
  // The flying speed moved to Ctrl+wheel on 2026-12-20 (render/wheelOneAction.test.ts); the hint said Shift+wheel until 2026-12-31.
  it('names Ctrl+wheel for the flying speed, in every language', () => {
    for (const lang of readdirSync(locales)) {
      const fly = JSON.parse(readFileSync(join(locales, lang, 'shell.json'), 'utf8'))['shell.hint.fly'] as string | undefined;
      if (!fly) continue;
      expect(fly, lang).toContain('<kbd>Ctrl</kbd>+');
      expect(fly, lang).not.toContain('<kbd>Shift</kbd>+');
    }
  });
});
