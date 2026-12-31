import { describe, expect, it } from 'vitest';
import { INDEX } from '../extractors/manager';
import { contentAction, contentToGet, errorSentence, holdOf, MANIFESTS, notOutYet, pluginProgress, pluginStatus, welcomeDue, welcomeGames, type Plugin, type PluginContent, type PluginsState } from './plugins';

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

describe('the catalogue and models buttons', () => {
  const c = (entries: [string, string][], over: Partial<PluginContent> = {}): PluginContent => ({
    program: 'heat3d-x',
    manual: false,
    known: true,
    entries: entries.map(([id, state]) => ({ game: 'g', id, title: id, state })),
    extract: null,
    ...over,
  });
  it('offers get, update, ready or nothing', () => {
    expect(contentAction(null)).toBe('none');
    expect(contentAction(c([], { known: false }))).toBe('get');
    expect(contentAction(c([]))).toBe('none');
    expect(contentAction(c([['catalog', 'new']], { manual: true }))).toBe('none');
    expect(contentAction(c([['catalog', 'new'], ['cars', 'current']]))).toBe('get');
    expect(contentAction(c([['catalog', 'outdated']]))).toBe('update');
    expect(contentAction(c([['catalog', 'current'], ['x', 'missing']]))).toBe('ready');
    expect(contentAction(c([['x', 'missing']]))).toBe('none');
  });
  it('gets what is not up to date, else everything again', () => {
    expect(contentToGet(c([['catalog', 'new'], ['cars', 'current'], ['x', 'missing']]))).toEqual(['catalog']);
    expect(contentToGet(c([['catalog', 'current'], ['cars', 'current']]))).toEqual(['catalog', 'cars']);
  });
  it('a content extract counts as getting', () => {
    const run = { running: true, total: 1, ok: 0, failed: 0, maps: [], error: null, finished: false };
    expect(pluginStatus(plugin({ installed: true, catalogue: c([], { extract: run }) }))).toBe('extracting');
  });
});

/** 2026-12-31, the first hour of a new user: without internet "Add" went dead for ten minutes, with the program's own words. */
describe('what keeps a game from being added', () => {
  const lacks = (latestError: string | null) => plugin({ programs: [{ id: 'heat3d-x', needed: true, installed: false, latestError }] as unknown as Plugin['programs'] });

  it('knows no internet from a part that is not out', () => {
    expect(holdOf('GitHub could not be reached (error sending request)')).toBe('noNet');
    expect(holdOf('heat3d-x: the download broke off (timed out)')).toBe('noNet');
    expect(holdOf('no release published yet')).toBe('notOut');
    expect(holdOf('the disk is full')).toBe(null);
    expect(holdOf(null)).toBe(null);
  });

  it('says it without the program that failed', () => {
    for (const e of ['heat3d-x: GitHub could not be reached (dns error)', 'heat3d-x: no release published yet', 'heat3d-x: the disk is full; heat3d-y: the disk is full']) {
      expect(errorSentence(e)).not.toMatch(/heat3d-|GitHub|dns|release published/);
    }
    expect(errorSentence('heat3d-x: the disk is full')).toMatch(/the disk is full/);
  });

  it('marks a game as not out yet only by what was looked up', () => {
    expect(notOutYet(lacks('no release published yet'))).toBe(true);
    expect(notOutYet(lacks('GitHub could not be reached (dns error)'))).toBe(false);
    expect(notOutYet(lacks(null))).toBe(false);
    expect(notOutYet({ ...lacks('no release published yet'), installed: true })).toBe(false);
  });
});
