// The tools' windows put converted matches where the library lists them: the extractor kit's
// `converted_dir` (tools/extractor-kit/app/paths.py) follows the library's settings, and where there are none
// its default (native/crates/library/src/settings.rs `Settings::new`, `matches_of`). If one side changes, this fails.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(file, 'utf8').replace(/\s+/g, ' ');

describe('converted matches folder', () => {
  const lib = read('native/crates/library/src/lib.rs');
  const settings = read('native/crates/library/src/settings.rs');
  const jobs = read('native/crates/library/src/jobs.rs');
  const kit = read('tools/extractor-kit/app/paths.py');
  const fn = kit.slice(kit.indexOf('def converted_dir'), kit.indexOf('def settings_file'));

  it('the library: <levels parent or data folder>/converted/<game>', () => {
    const def = settings.slice(settings.indexOf('pub fn new(data_dir: &Path) -> Settings'), settings.indexOf('pub const MATCHES'));
    expect(def).toContain('var_os("HEAT3D_LEVELS")');
    expect(def).toContain('l.parent()');
    expect(def).toContain('unwrap_or_else(|| data_dir.to_path_buf())');
    expect(def).toContain('output_dir: base.join("converted")');
    expect(lib).toContain('var_os("HEAT3D_DATA_DIR")');
    expect(jobs).toContain('matches_of(&game)');
    expect(settings).toContain('self.output_dir.join(self.game_folder(game))');
  });

  it('the extractor kit: the settings, then the same rule', () => {
    expect(fn).toContain('library.matches_dir(game)');
    expect(fn).toContain('os.environ.get("HEAT3D_LEVELS"');
    expect(fn).toContain('os.environ.get("HEAT3D_DATA_DIR"');
    expect(fn).toContain('Path(given).parent if given else Path(data) if data else data_dir()');
    expect(fn).toContain('return base / "converted" / game');
  });
});
