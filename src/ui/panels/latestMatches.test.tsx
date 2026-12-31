import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Item } from '../../library/api';
import { LatestMatches, latestLine } from './LatestMatches';

const item = (id: number, title: string): Item => ({
  id,
  kind: 'match',
  format: '3dheat',
  name: `${title}.3dheat`,
  title,
  game: null,
  map: 'Demo valley',
  mode: 'Conquest',
  type: null,
  started: 1_800_000_000,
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
