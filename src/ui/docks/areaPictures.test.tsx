import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AreaShowButtons, ShapeIcon } from './AreaPictures';

describe('the area page gives before it asks (DESIGN.md RA-25)', () => {
  it('shows what the areas do as three picture buttons, the chosen one lit', () => {
    const html = renderToStaticMarkup(<AreaShowButtons value="inside" onChange={() => {}} />);
    for (const f of ['off', 'inside', 'outside']) expect(html).toContain(`data-testid="area-show-${f}"`);
    expect(html.match(/<svg/g)?.length).toBe(3);
    expect(html).toMatch(/aria-checked="true"[^>]*data-testid="area-show-inside"/);
  });

  it('draws every shape as an icon, and the new layout uses them, with the lines on the level behind More', () => {
    for (const k of ['box', 'ngon', 'polygon', 'cylinder', 'sphere'] as const) expect(renderToStaticMarkup(<ShapeIcon kind={k} />)).toContain('<path d="M');
    const panel = readFileSync(new URL('../panels/VolumePanel.tsx', import.meta.url), 'utf8');
    expect(panel).toContain('{docks ? <ShapeIcon kind={tool.kind} /> :');
    expect(panel).toContain('<AreaShowButtons value={filter} onChange={vs.setFilter} />');
    expect(panel).toContain('<details className="area-lines-more" data-testid="area-lines-more">');
  });
});
