import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { UiInventory } from '../../../tools/uiInventory.ts';
import { showLoadGroup } from '../panels/OpenData';
import { Section } from '../controls';
import { Movable, MOVABLES, placementOf, placeSection, registerHost, SectionScope, sectionThere, showInHost } from './placement';
import { useShell } from './shellStore';
import { TaskGroup } from './Shell';

const root = resolve(__dirname, '../../..');
const text = (f: string) => readFileSync(resolve(root, f), 'utf8');
const el = () => ({}) as HTMLElement;

afterEach(() => useShell.setState({ sidebarHidden: false }));

// On a real page, every section of every tab into a slot and back: tools/check-ui-parts.mjs.
describe('a section and its place', () => {
  it('is drawn in its own panel as ever: nothing around it, nothing changed', () => {
    const html = renderToStaticMarkup(
      <SectionScope className="tactics-panel">
        <Section title="Made up" defaultOpen right={<i>3</i>}>
          <b>inside</b>
        </Section>
        <Movable id="bar.matches">
          <u>bar</u>
        </Movable>
      </SectionScope>,
    );
    expect(html).toBe(
      '<div class="section open" data-section="Made up"><header role="button" tabindex="0" aria-expanded="true"><span><span class="chev" aria-hidden="true">▶</span> Made up</span><i>3</i></header><div class="body"><b>inside</b></div></div><u>bar</u>',
    );
    const group = renderToStaticMarkup(<TaskGroup task="load" className="vehicle-panel"><s /></TaskGroup>);
    expect(group).toMatch(/^<div class="task-group vehicle-panel" data-task="load" data-page="list"><div class="task-head".*<\/div><s><\/s><\/div>$/);
  });

  it('goes to the newest slot that asks for it, and back when the slot goes', () => {
    const [a, b] = [el(), el()];
    const endA = placeSection('x.title', a);
    expect(placementOf('x.title')).toEqual({ el: a, frame: 'fold' });
    const endB = placeSection('x.title', b, 'bare');
    expect(placementOf('x.title')).toEqual({ el: b, frame: 'bare' });
    endB();
    expect(placementOf('x.title')?.el).toBe(a);
    endA();
    expect(placementOf('x.title')).toBeNull();
    expect(sectionThere('x.title')).toBe(false);
  });

  it('is shown by the host that has it, before the side panel is asked', () => {
    const show = vi.fn();
    const gone = registerHost({ has: (id) => id === 'heat.sourcePanel.title', show });
    useShell.setState({ sidebarHidden: true });
    showLoadGroup();
    expect(show).toHaveBeenCalledWith('heat.sourcePanel.title', undefined);
    expect(useShell.getState().sidebarHidden).toBe(true);
    expect(showInHost('heat.filterPanel.title')).toBe(false);
    gone();
    showLoadGroup();
    expect(useShell.getState().sidebarHidden).toBe(false);
  });

  it('is a section of its own on every tab: a slot takes top-level ones, and only the developer tools nest', () => {
    const kept = JSON.parse(text('src/ui/shell/uiInventory.json')) as UiInventory;
    expect(Object.keys(kept.sections).filter((s) => s.includes(' > '))).toEqual(['shell.dev.title > shell.dev.perfData']);
  });

  it('names each bar of a tab that can move once per tab', () => {
    const src = text('src/App.tsx') + text('src/ui/tactics/TacticsPanel.tsx') + text('src/ui/panels/HeatDisplayBar.tsx');
    for (const id of MOVABLES) expect(src, id).toMatch(new RegExp(`<Movable id="${id.replace(".", "\\.")}"[ >]`));
  });

  it('is looked for by the page lookups wherever it is', () => {
    // A lookup in the side panel alone would lose a section shown elsewhere.
    expect(text('src/ui/shell/commands.ts')).not.toMatch(/querySelector(All)?(<[^>]*>)?\('\.sidebar/);
    for (const f of ['src/usage/track.ts', 'src/usage/features.ts', 'src/ui/help/HelpPanel.tsx']) expect(text(f), f).toContain('.section-slot');
  });
});
