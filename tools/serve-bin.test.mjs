import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isStale, servePlan } from './serve-bin.mjs';

const here = dirname(fileURLToPath(import.meta.url));

describe('the session server the smokes run', () => {
  it('takes HEAT3D_SERVE_BIN as it is, without building', () => {
    expect(servePlan({ env: { HEAT3D_SERVE_BIN: 'X:/a/3dheat.exe' }, platform: 'win32' })).toEqual({ bin: 'X:/a/3dheat.exe', build: false, targetDir: null });
  });

  it('else builds this checkout: into CARGO_TARGET_DIR, else H: on Windows, else native/target', () => {
    const p = servePlan({ env: { CARGO_TARGET_DIR: 'Z:/t' }, platform: 'win32', root: '/r', exists: () => true });
    expect(p.build).toBe(true);
    expect(p.bin.replace(/\\/g, '/')).toBe('Z:/t/release/3dheat.exe');
    expect(servePlan({ env: {}, platform: 'win32', root: '/r', exists: () => true }).targetDir).toBe('H:/cargo-targets/smoke-server');
    const linux = servePlan({ env: {}, platform: 'linux', root: '/r', exists: () => true });
    expect(linux.bin.replace(/\\/g, '/')).toBe('/r/native/target/release/3dheat');
    expect(servePlan({ env: {}, platform: 'win32', root: '/r', exists: () => false }).targetDir?.replace(/\\/g, '/')).toBe('/r/native/target');
  });

  it('calls a binary older than the last session change stale (it speaks an older protocol)', () => {
    expect(isStale(1000, 2000)).toBe(true);
    expect(isStale(3000, 2000)).toBe(false);
    expect(isStale(1000, 0)).toBe(false);
  });

  it('every session smoke finds its server here, none from a fixed old build folder (was: a Nov 22 build)', () => {
    // The cross smoke runs the app and the server of one build it is told (--exe/--serve, CARGO_TARGET_DIR).
    // The app share smoke has no such server: the app it is told (--app) hosts.
    const smokes = readdirSync(here).filter((f) => /^smoke-session.*\.mjs$/.test(f) && !['smoke-session-cross.mjs', 'smoke-session-shareapp.mjs'].includes(f));
    expect(smokes.length).toBeGreaterThan(5);
    for (const f of smokes) {
      const src = readFileSync(join(here, f), 'utf8');
      expect(src, f).toMatch(/serveBin\(\)/);
      expect(src, f).not.toMatch(/cargo-targets\/3dheat\/(release|debug)/);
    }
  });

  it('the sync smoke expects full sync to ask nothing (no "ask before the host\'s changes" any more)', () => {
    const src = readFileSync(join(here, 'smoke-session-sync.mjs'), 'utf8');
    expect(src).not.toMatch(/askHost/);
    expect(src).toMatch(/full sync asks nobody anything/);
    expect(src).toMatch(/setSync\(\{ own: \['heat'\], ask: true \}\)/);
  });
});
