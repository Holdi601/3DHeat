import { describe, expect, it } from 'vitest';
import { filterDataFiles, isDataFile, type PickedFile } from './filePick';

/**
 * Which files a dropped folder actually loads.
 *
 * A telemetry export is one movement table per environment plus dozens of
 * unrelated ones, and none of those carry a position. The rule has to drop them without also breaking the case of
 * a folder holding a single positions file under some other name.
 */

const pick = (relativePath: string, size = 1024): PickedFile => ({
  relativePath,
  file: { name: relativePath.split('/').pop() ?? relativePath, size } as File,
});

describe('isDataFile', () => {
  it('accepts the loadable extensions and nothing else', () => {
    // .json and .json.gz: OCAP recordings of Arma 3 missions.
    for (const n of ['a.parquet', 'a.pq', 'a.csv', 'a.tsv', 'a.txt', 'a.acmi', 'a.json', 'a.json.gz']) {
      expect(isDataFile(n)).toBe(true);
    }
    for (const n of ['a.gz', 'a.glb', 'a.png', 'a']) expect(isDataFile(n)).toBe(false);
    // A CS2 match summary beside its table is not a recording.
    for (const n of ['de_x.match.json', 'soni.course.json']) expect(isDataFile(n)).toBe(false);
  });
});

describe('filterDataFiles', () => {
  it('keeps only movement files when a folder has them', () => {
    const { accepted, skipped } = filterDataFiles([
      pick('13/eu_env/Movement/Logs/movement.parquet'),
      pick('13/eu_env/Other/logins.parquet'),
      pick('13/eu_env/Other/events.parquet'),
    ]);
    expect(accepted.map((f) => f.file.name)).toEqual(['movement.parquet']);
    expect(skipped).toHaveLength(2);
    expect(skipped[0].reason).toMatch(/movement/);
  });

  it('keeps a split movement table in all its parts', () => {
    // The same export arrives as movement.parquet, movement_1.parquet and so on
    // when a table is chunked, and every part is wanted.
    const { accepted } = filterDataFiles([
      pick('a/movement.parquet'),
      pick('a/movement_1.parquet'),
      pick('a/movement_2.parquet'),
      pick('a/results.parquet'),
    ]);
    expect(accepted).toHaveLength(3);
  });

  it('loads a folder that has no movement file at all', () => {
    // The rule is "prefer movement where it exists", not "require movement". One
    // CSV of positions under its own name has to still work, or the filter
    // becomes a wall in front of every dataset that is not this one export
    // format.
    const { accepted, skipped } = filterDataFiles([
      pick('positions.csv'),
      pick('more/points.parquet'),
    ]);
    expect(accepted).toHaveLength(2);
    expect(skipped).toHaveLength(0);
  });

  it('leaves converter sidecars out of a folder', () => {
    const { accepted, skipped } = filterDataFiles([
      pick('out/de_mirage/a.parquet'),
      pick('out/de_mirage/a.events.parquet'),
      pick('out/de_mirage/a.props.parquet'),
      pick('out/wt/b.messages.parquet'),
      pick('out/wt/b.flight.parquet'),
      pick('out/wt/b.parquet'),
      pick('sessions/dota/heat.parquet'),
      pick('sessions/dota/heat.raw.parquet'),
      pick('dota/123.combatlog.parquet'),
      pick('deadlock/123.effects.parquet'),
      pick('dota/123.units.parquet'),
    ]);
    expect(accepted.map((f) => f.file.name)).toEqual(['a.parquet', 'b.parquet', 'heat.parquet']);
    expect(skipped).toHaveLength(8);
    expect(skipped[0].reason).toMatch(/sidecar/);
  });

  it('opens sidecars chosen on their own', () => {
    const { accepted, skipped } = filterDataFiles([pick('b.messages.parquet'), pick('b.match.json')]);
    expect(accepted.map((f) => f.file.name)).toEqual(['b.messages.parquet']);
    expect(skipped).toHaveLength(1);
  });

  it('takes a level picked with the matches as their level, and its layouts as neither table nor skip', () => {
    const { accepted, skipped, levels } = filterDataFiles([
      pick('m/a.3dheat.parquet'),
      pick('m/b.parquet'),
      pick('m/Level.glb'),
      pick('m/Level.layouts.json'),
    ]);
    // The matches only: a whole-matches count of these is 2, not 4.
    expect(accepted.map((f) => f.relativePath)).toEqual(['m/a.3dheat.parquet', 'm/b.parquet']);
    expect(levels.map((f) => f.relativePath)).toEqual(['m/Level.glb']);
    expect(skipped).toEqual([]);
    expect(isDataFile('Level.layouts.json')).toBe(false);
  });

  it("takes a picked level's own .json as the level's, not as a recording (probe-level-replay 2026-12-13)", () => {
    // The extractors write `<level>.glb` + `<level>.json`: picked with a match, the .json was offered as an
    // OCAP mission and the load card's Load stayed disabled.
    const { accepted, skipped, levels } = filterDataFiles([
      pick('m/123.parquet'),
      pick('m/123.match.json'),
      pick('w/Some_Map.glb'),
      pick('w/Some_Map.json'),
    ]);
    expect(accepted.map((f) => f.relativePath)).toEqual(['m/123.parquet']);
    expect(levels.map((f) => f.relativePath)).toEqual(['w/Some_Map.glb']);
    expect(skipped.map((f) => f.name)).toEqual(['m/123.match.json']);
    // Without its level beside it, a .json is still offered as a recording.
    expect(filterDataFiles([pick('w/Some_Map.json')]).accepted).toHaveLength(1);
  });

  it('still drops empty files and non-data files', () => {
    const { accepted, skipped } = filterDataFiles([
      pick('a/movement.parquet'),
      pick('a/movement_empty.parquet', 0),
      pick('a/readme.md'),
    ]);
    expect(accepted).toHaveLength(1);
    expect(skipped.map((s) => s.reason).sort()).toEqual([
      'empty (0 bytes)',
      'not a csv/parquet file',
    ]);
  });

  it('orders accepted files deterministically', () => {
    // Directory order varies between runs, and a different order means a
    // different dataset id and a reshuffled roster — so team colours would move
    // between loads of the same data.
    const one = filterDataFiles([
      pick('z/movement.parquet'),
      pick('a/movement.parquet'),
      pick('m/movement.parquet'),
    ]);
    const two = filterDataFiles([
      pick('m/movement.parquet'),
      pick('z/movement.parquet'),
      pick('a/movement.parquet'),
    ]);
    expect(one.accepted.map((f) => f.relativePath)).toEqual(
      two.accepted.map((f) => f.relativePath),
    );
    expect(one.accepted[0].relativePath).toBe('a/movement.parquet');
  });

  it('is case-insensitive about the name', () => {
    const { accepted } = filterDataFiles([pick('a/Movement.PARQUET'), pick('a/logins.parquet')]);
    expect(accepted).toHaveLength(1);
  });
});

describe('a dropped folder of thousands of matches', () => {
  it('lists every file, past the 20,000 a count cap used to stop at (FB12-D2)', async () => {
    const { filesFromDataTransfer } = await import('./filePick');
    const FILES = 25_000;
    const file = (name: string) => ({ isFile: true, isDirectory: false, name, file: (ok: (f: File) => void) => ok(new File([''], name)) });
    // One folder, read back a hundred entries at a time as the browser does.
    const dir = {
      isFile: false,
      isDirectory: true,
      name: 'matches',
      createReader: () => {
        let at = 0;
        return {
          readEntries: (ok: (es: unknown[]) => void) => {
            const batch = [];
            for (let i = 0; i < 100 && at < FILES; i++, at++) batch.push(file(`m${at}.parquet`));
            ok(batch);
          },
        };
      },
    };
    const dt = { items: [{ kind: 'file', webkitGetAsEntry: () => dir, getAsFile: () => null }], files: [] } as unknown as DataTransfer;
    const got = await filesFromDataTransfer(dt);
    expect(got.length).toBe(FILES);
    expect(got[FILES - 1].relativePath).toBe(`matches/m${FILES - 1}.parquet`);
  }, 60_000);
});
