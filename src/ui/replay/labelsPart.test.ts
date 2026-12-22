import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { everydayValues } from './ReplayPanel';

describe('the Labels part of the new layout', () => {
  it('offers name, vehicle, health and one speed, where the data has them', () => {
    expect(everydayValues(['name', 'team', 'vehicle', 'health', 'gs', 'tas'])).toEqual(['name', 'vehicle', 'health', 'gs']);
    expect(everydayValues(['name', 'tas'])).toEqual(['name', 'tas']);
    expect(everydayValues(['team'])).toEqual([]);
  });

  it('keeps every control of the classic panel: the values in their window, the rest folded, units in Settings', () => {
    const src = readFileSync(new URL('./ReplayPanel.tsx', import.meta.url), 'utf8');
    const docks = src.slice(src.indexOf('if (docks)'), src.indexOf('<UnitsSettings />'));
    for (const part of ['<LabelValues', "t('replay.labels.show')", '<LabelSize />', "t('replay.labels.declutter')", '<LabelSubtitles />', 'setSettings(true)']) expect(docks).toContain(part);
    expect(docks).not.toContain('UnitsSettings');
  });
});
