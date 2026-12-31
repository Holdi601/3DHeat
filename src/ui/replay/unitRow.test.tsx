import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Dataset } from '../../state/types';
import { UnitRow } from './UnitList';
import type { Unit } from './units';

// The list asks for its rows twice a second while a match plays: hundreds of them were built anew each time.
describe('a row of the unit list', () => {
  const u = { key: 'a', name: 'Anna', kind: 'player', team: 0, persons: [0], vehicles: ['T-34'], spans: [[0, 10]] } as unknown as Unit;
  const dataset = { personLabels: ['Anna', 'Ben'] } as unknown as Dataset;
  const row = (more: { live?: boolean; vehicle?: string } = {}) =>
    renderToStaticMarkup(
      <UnitRow u={u} dataset={dataset} colour="rgb(1, 2, 3)" side="Red" live shown followed={false} following={false} selected={false} target={false} me={false} vehicle="T-34" sign={null} only={null} language="en" {...more} />,
    );

  it('says who, in what, and whether they are there', () => {
    expect(row()).toContain('>Anna<');
    expect(row()).toContain('>T-34<');
    expect(row()).not.toContain(' gone');
    expect(row({ live: false, vehicle: '' })).toContain(' gone');
    expect(row({ live: false, vehicle: '' })).not.toContain('class="veh"');
  });

  it('is drawn again only when something in it changes', () => {
    // React's own comparison: every value handed in as it is, none of them made anew for each drawing.
    const memoed = UnitRow as unknown as { $$typeof: symbol; compare: unknown };
    expect(memoed.$$typeof).toBe(Symbol.for('react.memo'));
    expect(memoed.compare).toBeNull();
    const list = readFileSync(join(__dirname, 'UnitList.tsx'), 'utf8');
    const call = list.slice(list.indexOf('<UnitRow'), list.indexOf('/>', list.indexOf('<UnitRow')));
    expect(call).not.toMatch(/=>|\{\{|=\{\[|now=/);
  });

  it("the time panel does not follow the playhead: it asks for it where a button is pressed", () => {
    const tools = readFileSync(join(__dirname, 'ToolsPanel.tsx'), 'utf8');
    expect(tools).not.toContain('usePlayhead');
  });
});
