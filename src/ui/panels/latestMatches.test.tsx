import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Item } from '../../library/api';
import { LatestMatches, latestLine, LOOK_MS, watchLatest } from './LatestMatches';
import { lib } from '../../library/api';

const item = (id: number, title: string): Item => ({
  id,
  kind: 'match',
  format: '3dheat',
  name: `match-${id}.3dheat`,
  title,
  game: null,
  map: 'Demo valley',
  mode: 'Conquest',
  type: null,
  started: 1_800_000_000_000,
  duration: 840,
  players: 10,
  outcome: 'Won',
  size: 1,
  thumb: false,
  rating: 0,
  flag: 0,
  label: null,
  missing: false,
  conv: null,
  converter: null,
  converterVersion: null,
  event: null,
  teams: null,
  rows: null,
});

// DESIGN.md RA-2: a first-time user with nothing loaded sees what to do next and nothing technical.
describe('the start page with nothing loaded', () => {
  it('shows the latest matches as cards, "Watch now" on the first only', () => {
    const html = renderToStaticMarkup(<LatestMatches got={{ items: [item(1, 'Ridge assault'), item(2, 'Night run')], total: 23 }} />);
    expect(html.match(/data-testid="start-card"/g)).toHaveLength(2);
    expect(html.match(/data-testid="start-watch-now"/g)).toHaveLength(1);
    expect(html.indexOf('Ridge assault')).toBeLessThan(html.indexOf('start-watch-now'));
    expect(html).toContain('Demo valley › Conquest');
    expect(html).toContain('23');
  });
  it('shows nothing without a library or matches', () => {
    expect(renderToStaticMarkup(<LatestMatches got={null} />)).toBe('');
    expect(renderToStaticMarkup(<LatestMatches got={{ items: [], total: 0 }} />)).toBe('');
  });
  it('says when, how long and how it ended in one line', () => {
    expect(latestLine({ started: null, duration: 840, outcome: 'Won' })).toBe('14 min · Won');
  });
  it('says the year it was played in', () => {
    // The Library's times are milliseconds: read as seconds, the first card said the year 58968 (2026-12-31).
    expect(latestLine({ started: new Date(2026, 11, 31, 17, 54).getTime(), duration: null, outcome: null })).toMatch(/2026/);
  });
  it('calls a match by its map and mode, not by the name of its file', () => {
    const file = 'Gas-Station_Barricaded-Suspects_Single-Player_2026-12-31-155543-x';
    const html = renderToStaticMarkup(<LatestMatches got={{ items: [{ ...item(1, file), name: `${file}.3dheat`, game: 'readyornot', map: 'RoN_Gas', mode: 'Barricaded-Suspects', type: 'Single-Player' }], total: 1 }} />);
    expect(html).toContain('<b title="' + file);
    expect(html).toContain('>Gas Station, Barricaded-Suspects</b>');
  });
  it('hides the page, lens, rails, transport and read-outs around it', () => {
    const app = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
    expect(app).toContain("${startEmpty ? ' start-empty' : ''}");
    expect(app).toMatch(/const startEmpty = docks && \(tab === 'heat' \|\| tab === 'match'\) && !dataset/);
    const css = readFileSync(new URL('../docks/docks.css', import.meta.url), 'utf8');
    expect(css).toContain('.app.docks.start-empty > :is(.dock-lens, .dock-rail, .dock-strip, .sidebar, .timeline-bar)');
    expect(css).toMatch(/\.app\.docks\.start-empty :is\(\.speed-hud, \[data-testid='view-hint'\]/);
  });
  it('goes for a level opened alone and for a page asked for by name', async () => {
    const app = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
    expect(app).toMatch(/const startEmpty = [^;]*&& !levelOpen && !pageAsked/);
    const { useShell } = await import('../shell/shellStore');
    const { openPage } = await import('../docks/pages');
    const { showAsk } = await import('../docks/askPlace');
    expect(useShell.getState().pageAsked).toBe(false);
    openPage('filter');
    expect(useShell.getState().pageAsked).toBe(true);
    useShell.setState({ pageAsked: false });
    showAsk(true);
    expect(useShell.getState().pageAsked).toBe(true);
  });
  it("speaks the mock's Display words for the heat shape", () => {
    const en = JSON.parse(readFileSync(new URL('../../i18n/locales/en/heat.json', import.meta.url), 'utf8')) as Record<string, string>;
    expect(en['heat.heatPanel.radius']).toBe('Spot size');
    expect(en['heat.heatPanel.saturation']).toBe('Full brightness from');
    expect(en['heat.heatPanel.saturationHint']).not.toMatch(/composite|convergence/);
    const panel = readFileSync(new URL('./HeatPanel.tsx', import.meta.url), 'utf8');
    expect(panel.indexOf("heat.heatPanel.saturation')")).toBeLessThan(panel.indexOf('<PartFold on={docks} id="heat.shape">'));
    expect(panel.indexOf('<PartFold on={docks} id="heat.shape">')).toBeLessThan(panel.indexOf("heat.heatPanel.centreIntensity')"));
  });
});

// 2026-12-31: converted while the start page was open, and it showed the old ones until it was left.
describe('a match converted a moment ago', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const answer = (...items: Item[]) => ({ total: items.length, offset: 0, items });

  it('comes onto the start page by itself, and only what is new is drawn again', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('document', { hidden: false });
    const ask = vi.spyOn(lib, 'items').mockResolvedValueOnce(answer()).mockResolvedValueOnce(answer()).mockResolvedValue(answer(item(1, 'New')));
    const put = vi.fn();
    const stop = watchLatest(put);
    await vi.advanceTimersByTimeAsync(LOOK_MS * 4 + 10);
    expect(put.mock.calls.map(([l]) => l.total)).toEqual([0, 1]);
    stop();
    const n = ask.mock.calls.length;
    await vi.advanceTimersByTimeAsync(LOOK_MS * 3);
    expect(ask).toHaveBeenCalledTimes(n);
  });

  it('is not asked for for ever where there is no Library', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('document', { hidden: false });
    const ask = vi.spyOn(lib, 'items').mockRejectedValue(new Error('404'));
    watchLatest(() => {});
    await vi.advanceTimersByTimeAsync(LOOK_MS * 30);
    expect(ask).toHaveBeenCalledTimes(5);
  });
});
