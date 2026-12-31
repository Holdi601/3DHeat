import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { KeysButton } from './KeysButton';
import { formatClock, TENTHS_BELOW } from '../Timeline';
import { useStore } from '../../state/store';

const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('pages without walls of keys, choices that cannot be set, a quiet clock (DESIGN.md RA-15, RA-16, RA-21)', () => {
  it('puts the key hints of Display and of the areas behind a small button that opens the key list (RA-15)', () => {
    const html = renderToStaticMarkup(<KeysButton id="aids" hint="B bookmark · M map" />);
    expect(html).toContain('title="B bookmark · M map"');
    expect(html).toContain('data-testid="keys-aids"');
    expect(src('../replay/DisplayPanel.tsx')).toContain('docks ? <KeysButton id="aids" hint={t(\'replay.aids.keys\')} />');
    expect(src('../panels/VolumePanel.tsx')).toContain('<KeysButton id="areas" hint={t(\'volumes.hint.edit\')} />');
  });

  it('greys what the recording lacks, says why in the tooltip and puts it last; Lock labels on its own row (RA-16)', () => {
    const d = src('../replay/DisplayPanel.tsx');
    expect(d).toContain('disabled={!!missing}');
    expect(d).toContain("value={missing ? 'off' : value}");
    expect(d).not.toContain('{detail && <div className="hint">{detail}</div>}');
    expect(d).toContain('<div className="aids-lock-row">');
    expect(src('./docks.css')).toMatch(/\[data-part-more='aids'\] > \.part-more-body > \.scope-field\.missing \{\n {2}order: 1;/);
  });

  it('reads 00:30 / 04:00, with tenths only while going frame by frame, and draws no axes unless asked (RA-21)', () => {
    expect(formatClock(30.46)).toBe('00:30');
    expect(formatClock(240)).toBe('04:00');
    expect(formatClock(30.46, true)).toBe('00:30.4');
    expect(formatClock(3725)).toBe('1:02:05');
    expect(TENTHS_BELOW).toBeLessThan(0.5);
    expect(src('../Timeline.tsx')).toContain('useStore.getState().timeline.speed < TENTHS_BELOW');
    expect(useStore.getInitialState().showAxes).toBe(false);
  });
});

describe('no map under the match (DESIGN.md RA-21)', () => {
  it('says so in one line with the way to one, only on the heat and match tabs, never while one is on its way', () => {
    const s = readFileSync(new URL('../panels/autoLevel.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(s).toContain("if (dataset && !levelName && status !== 'loading' && !reading && (tab === 'heat' || tab === 'match') && showsLevel(dataset))");
    expect(s).toContain("if (useShell.getState().layout === 'docks') openHomes('map');");
  });
});
