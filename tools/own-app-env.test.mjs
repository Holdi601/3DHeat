import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ownAppEnv } from './own-app-env.mjs';

const ROOT = join(import.meta.dirname, '..');
const scripts = ['tools', 'native/tools'].flatMap((d) =>
  readdirSync(join(ROOT, d))
    .filter((f) => /\.(mjs|js|ts|py|ps1|sh)$/.test(f) && !f.startsWith('own-app-env'))
    .map((f) => ({ file: `${d}/${f}`, text: readFileSync(join(ROOT, d, f), 'utf8') })),
);

describe('an app started by a script', () => {
  it('writes only into the script\'s own folder and starts none of the user\'s extractors', () => {
    const own = mkdtempSync(join(tmpdir(), 'heat3d-own-'));
    const e = ownAppEnv(own);
    expect(JSON.parse(readFileSync(join(own, 'data', 'extractors', 'manager.json'), 'utf8')).welcomed).toBe(true);
    rmSync(own, { recursive: true });
    for (const k of ['HEAT3D_DATA_DIR', 'WEBVIEW2_USER_DATA_FOLDER', 'APPDATA', 'LOCALAPPDATA', 'XDG_DATA_HOME']) expect(e[k], k).toContain(own);
    expect(e.HEAT3D_NO_CONTENT_WATCH).toBe('1');
    expect(e.HEAT3D_NO_UPDATE).toBe('1');
    expect(e.HEAT3D_NO_REPORTS).toBe('1');
    expect(e.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS).toContain('workers.dev');
  });

  it('gets that environment in every script that starts one', () => {
    const starters = scripts.filter((s) => s.text.includes('WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS') || (s.text.includes('3dheat-app') && /\bspawn\(/.test(s.text)));
    expect(starters.length).toBeGreaterThan(20);
    for (const s of starters) {
      expect(s.text, `${s.file}: spawn the app with ownAppEnv(<its folder>)`).toContain('...ownAppEnv(');
      // Its browser arguments replace the helper's: they have to name the relay again.
      for (const m of s.text.matchAll(/WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:\s*(.{0,20})/g)) expect(m[1], `${s.file}: begin the browser arguments with RELAY_OFF`).toMatch(/^[`'"]?\$\{RELAY_OFF\}/);
      expect(s.text.match(/host-resolver-rules=/g) ?? [], `${s.file}: one resolver rule only`).toEqual([]);
    }
  });
});
