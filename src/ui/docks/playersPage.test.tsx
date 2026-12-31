import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('the Players page speaks of the match (DESIGN.md RA-18)', () => {
  it('leaves out the figure replay lesson and the model count in the new layout; models on their way are a ring', () => {
    expect(src('../match/MatchPicker.tsx')).toContain('replay && !docks && <div className="hint">{t(\'match.picker.sessionHint\')}</div>');
    const note = src('../panels/UnitModels.tsx');
    expect(note).toContain('if (docks) return packModelsStatus().loading ? <span className="models-ring"');
    expect(src('./docks.css')).toContain('.models-ring {');
  });
});
