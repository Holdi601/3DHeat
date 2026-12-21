/// <reference types="node" />
/** The app's version stands in four files: they must agree, or the app, the server and the release name different ones. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareVersions } from './extractors/manager';

const text = (p: string) => readFileSync(p, 'utf8');

describe('the app version', () => {
  const version = (JSON.parse(text('package.json')) as { version: string }).version;

  it('is the same everywhere', () => {
    const lock = JSON.parse(text('package-lock.json')) as { version: string; packages: Record<string, { version: string }> };
    expect([lock.version, lock.packages[''].version]).toEqual([version, version]);
    expect(/\[workspace\.package\][^[]*?\nversion = "([^"]+)"/.exec(text('native/Cargo.toml'))?.[1]).toBe(version);
    const crates = [...text('native/Cargo.lock').matchAll(/name = "((?:heat3d|3dheat)[^"]*)"\r?\nversion = "([^"]+)"/g)];
    expect(crates.length).toBeGreaterThan(5);
    expect(crates.filter((c) => c[2] !== version).map((c) => c[1])).toEqual([]);
    expect((JSON.parse(text('native/crates/app-tauri/tauri.conf.json')) as { version: string }).version).toBe('../../../package.json');
  });

  it('is at least 0.3.0 with the frame mark: converters that write the mark ask for that', () => {
    expect(text('src/data/frames.ts')).toContain('FRAME_MARK');
    expect(compareVersions(version, '0.3.0')).toBeGreaterThanOrEqual(0);
  });
});
