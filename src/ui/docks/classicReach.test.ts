import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sourceFiles } from '../../../tools/source-files.mjs';

/**
 * Step 9 of DESIGN.md (the new layout as the default): everything the classic layout has must be reachable in the new
 * one. Every place that draws something only in the classic layout (`!docks &&`, `!docks ?`) is listed here with its
 * home in the new layout, and that home is checked to exist in the code. A new classic-only control fails this test
 * until its home in the new layout is named.
 */
const SRC = new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

/** `file|what is guarded` -> [the home in the new layout, a file and a snippet that proves the home is there]. */
const HOMES: Record<string, [string, string, string]> = {
  'App.tsx|<SourceInWaiting />': ['The Data window (Data, map, memory) on every tab', 'App.tsx', '<DataWindow>\n            <SourcePanel />'],
  'App.tsx|<SourcePanel />': ['The Data window on every tab', 'App.tsx', '<DataWindow>\n            <SourcePanel />'],
  'App.tsx|<LevelPanel />': ['The Data window on every tab', 'App.tsx', '<SourcePanel />\n            <LevelPanel />\n          </DataWindow>'],
  'App.tsx|(': ['The lens bar over the view: Players / Heat / Compare / By team / Paths and the heat shapes', 'ui/docks/Lens.tsx', 'data-testid="dock-lens"'],
  'App.tsx|<EffectScopeNote />': ['The caption row over the view says what is drawn', 'App.tsx', '<Caption />'],
  'App.tsx|<QuickBar />': ['The tool rail and the quick wheel', 'App.tsx', '{docks && <Rail />}'],
  'library/LibraryView.tsx|<LibrarySide />': ['The Library folds its side into the full window', 'library/LibraryView.tsx', '<LibrarySide folded />'],
  'ui/match/ObjectivesPanel.tsx|<LevelLayoutPicker />': ['The objectives part, new layout branch', 'ui/match/ObjectivesPanel.tsx', '{docks && any && <LevelLayoutPicker />}'],
  'ui/match/ObjectivesPanel.tsx|<SpawnControls />': ['The objectives part, new layout branch', 'ui/match/ObjectivesPanel.tsx', '{docks && any && on && <SpawnControls />}'],
  'ui/match/ObjectivesPanel.tsx|(': ['The objectives part, new layout branch', 'ui/match/ObjectivesPanel.tsx', '{docks && any && on && <SpawnControls />}'],
  'ui/panels/CatalogSection.tsx|models': ['The models stand in their own part of the Data window', 'ui/panels/CatalogSection.tsx', '{docks && ('],
  'ui/panels/DatasetPanel.tsx|(': ['The loaded row of the Data window names the data', 'ui/panels/DatasetPanel.tsx', '<LoadedRow name={dataset.name}'],
  'ui/panels/HeatDisplayBar.tsx|tipsRow': ['"Hide tips" beside "Find a setting" at the head of the Display page', 'ui/docks/Inspector.tsx', '<FindSetting'],
  'ui/panels/LevelPanel.tsx|offers': ['The level offers as their own rows of the Data window', 'ui/panels/LevelPanel.tsx', '{docks && (r6Offers.length > 0 || bfOffers.length > 0) && ('],
  'ui/panels/SourcePanel.tsx|(': ['Whole matches or the proposed stride in the Data window (WholeMatchesField)', 'ui/panels/SourcePanel.tsx', '<WholeMatchesField'],
  'ui/replay/DisplayPanel.tsx|<SmallMapControls />': ['The Small map part of the Display page', 'ui/replay/DisplayPanel.tsx', '<SmallMapControls />\n'],
  'ui/replay/DisplayPanel.tsx|(': ['Charts: the Analyse entry and the Charts bar under the view (DESIGN.md RA-22)', 'App.tsx', '<ChartsBar />'],
  'ui/replay/TacticalLookPanel.tsx|<LookColour />': ['The style part, new layout branch', 'ui/replay/TacticalLookPanel.tsx', '{docks && <LookColour />}'],
  'ui/replay/UnitCard.tsx|(': ['The fields of a label: the Labels part of the Display page', 'ui/replay/ReplayPanel.tsx', 'replay.labels.declutter'],
};

/** Each classic-only place: the file and the first word after the guard. */
function classicOnly(): string[] {
  const out = new Set<string>();
  for (const { rel, text } of sourceFiles()) {
    if (!rel.endsWith('.tsx')) continue;
    for (const line of text.split('\n')) {
      const m = /!docks (?:&&|\?)(?: [^&]*&&)? (<\w+ \/>|[\w!]+(?: && \()?|\(|matchView === 'heat')/.exec(line);
      if (m) out.add(`${rel}|${m[1].trim()}`);
    }
  }
  return [...out];
}

describe('everything of the classic layout is reachable in the new one (DESIGN.md step 9)', () => {
  it('names a home in the new layout for every classic-only place', () => {
    const unnamed = classicOnly().filter((k) => !(k in HOMES));
    expect(unnamed).toEqual([]);
  });
  it('lists no place that is gone', () => {
    const now = new Set(classicOnly());
    expect(Object.keys(HOMES).filter((k) => !now.has(k))).toEqual([]);
  });
  it('finds each named home in the code', () => {
    const missing = Object.entries(HOMES)
      .filter(([, [, file, snippet]]) => !readFileSync(join(SRC, file), 'utf8').replace(/\r\n/g, '\n').includes(snippet))
      .map(([k]) => k);
    expect(missing).toEqual([]);
  });
});
