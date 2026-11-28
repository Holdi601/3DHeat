import { describe, expect, it } from 'vitest';
import { INDEX } from '../extractors/manager';
import { MANIFESTS, pluginProgress, pluginStatus, welcomeDue, welcomeGames, type Plugin, type PluginsState } from './plugins';

const plugin = (over: Partial<Plugin> = {}): Plugin => ({
  id: 'x',
  name: 'X',
  kind: 'game',
  what: '',
  games: [],
  platforms: ['windows-x64'],
  available: true,
  caps: ['maps'],
  main: 'heat3d-x',
  icon: false,
  detected: null,
  replayFolders: [],
  installed: false,
  partial: false,
  version: null,
  programs: [],
  needed: ['heat3d-x'],
  missing: ['heat3d-x'],
  updates: [],
  retired: [],
  maps: null,
  setup: null,
  replays: null,
  ...over,
});

describe('game plugins, as the Games page sees them', () => {
  it('build in one manifest per game, every program one of the pinned index', () => {
    expect(MANIFESTS.length).toBeGreaterThanOrEqual(20);
    const ids = new Set(INDEX.map((e) => e.id));
    for (const m of MANIFESTS) {
      expect(m.format).toBe('3dheat-plugin');
      for (const p of m.programs) {
        expect(ids.has(p.id), `${m.id}: ${p.id}`).toBe(true);
        expect(INDEX.find((e) => e.id === p.id)!.repo).toBe(p.repo);
      }
    }
    // Every program of the index has a plugin, and games come before the tools for many games.
    const named = new Set(MANIFESTS.flatMap((m) => m.programs.map((p) => p.id)));
    for (const e of INDEX) expect(named.has(e.id), e.id).toBe(true);
    expect(MANIFESTS.findIndex((m) => m.kind === 'tool')).toBeGreaterThan(MANIFESTS.filter((m) => m.kind === 'game').length - 1);
    // Never a tool that stays on this machine.
    expect(JSON.stringify(MANIFESTS)).not.toMatch(/fetch/);
  });

  it('says what a plugin is doing, most urgent first', () => {
    expect(pluginStatus(plugin())).toBe('missing');
    expect(pluginStatus(plugin({ detected: 'C:/Games/X' }))).toBe('found');
    expect(pluginStatus(plugin({ available: false }))).toBe('unavailable');
    const job = {
      version: '1.0.0',
      phase: 'download' as const,
      done: 50,
      total: 200,
      error: null,
    };
    const prog = {
      id: 'heat3d-x',
      role: 'main' as const,
      needed: true,
      name: 'X',
      installed: null,
      latest: '1.0.0',
      latestError: null,
      latestSize: 200,
      job,
      check: null,
      running: false,
      skipped: false,
      notes: null,
      published: null,
    };
    const busy = plugin({ programs: [prog] });
    expect(pluginStatus(busy)).toBe('busy');
    expect(pluginProgress(busy)).toBe(0.25);
    const upd = plugin({
      installed: true,
      version: '1.0.0',
      updates: [
        {
          id: 'heat3d-x',
          from: '1.0.0',
          to: '1.1.0',
          notes: null,
          published: null,
        },
      ],
    });
    expect(pluginStatus(upd)).toBe('update');
    expect(
      pluginStatus(
        plugin({
          setup: { phase: 'extracting', error: null, extract: true },
          installed: true,
        }),
      ),
    ).toBe('extracting');
    expect(pluginStatus(plugin({ setup: { phase: 'failed', error: 'no', extract: true } }))).toBe('failed');
  });

  it('welcomes a fresh install once, games found on this computer first', () => {
    const state = (plugins: Plugin[], welcomed = false): PluginsState => ({
      format: '3dheat-plugins-state',
      platform: 'windows-x64',
      data: '',
      levels: '',
      free: null,
      settings: { autoUpdate: false, skip: {}, welcomed },
      plugins,
    });
    const a = plugin({ id: 'a', name: 'Alpha' });
    const b = plugin({ id: 'b', name: 'Beta', detected: 'D:/b' });
    const tool = plugin({ id: 't', kind: 'tool' });
    expect(welcomeDue(state([a, b]))).toBe(true);
    expect(welcomeDue(state([a, b], true))).toBe(false);
    expect(welcomeDue(state([a, { ...b, installed: true }]))).toBe(false);
    expect(welcomeGames(state([a, b, tool])).map((p) => p.id)).toEqual(['b', 'a']);
  });
});
