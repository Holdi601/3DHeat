/**
 * The "Your games" pictures of docs/getting-started.md: the first-start
 * welcome and the Games page. No manager runs: the page's requests to it
 * (`/__heat3d/extractors`) are answered with a made-up state built from the
 * built-in plugin manifests (src/plugins/manifests), with made-up folders,
 * versions and counts. Loaded by tools/docs-shots.mjs:
 *   node tools/docs-shots.mjs --lang en --only gamesWelcome,gamesPage
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export default (ctx) => {
  const { page, wait, boot, shot, REPO } = ctx;
  const dir = join(REPO, 'src', 'plugins', 'manifests');
  const manifests = Object.fromEntries(
    readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')))
      .map((m) => [m.id, m]),
  );
  const CAPS = ['maps', 'replays', 'catalogue', 'models'];

  /** One plugin as the manager would list it; `over` sets what this picture needs. */
  function plugin(id, over = {}) {
    const m = manifests[id];
    const main = m.programs.find((p) => !p.legacy).id;
    const program = (installed) => ({
      id: main, role: 'main', needed: true, name: m.name, installed, latest: over.latest ?? installed ?? '1.0.0', latestError: null,
      latestSize: 48_000_000, job: null, check: null, running: false, skipped: false, notes: over.notes ?? null, published: null,
    });
    const installed = over.version ?? null;
    return {
      id: m.id, name: m.name, kind: m.kind, what: m.what, games: m.games, platforms: m.platforms, available: true,
      caps: CAPS.filter((c) => m.capabilities[c]), main, icon: false,
      detected: over.detected ?? null, replayFolders: over.folder ? [{ game: m.games[0]?.id ?? m.id, format: 'replay', path: over.folder }] : [],
      installed: !!installed, partial: false, version: installed, programs: [program(installed)], needed: [main], missing: installed ? [] : [main],
      updates: over.update ? [{ id: main, from: installed, to: over.update, notes: over.notes ?? null, published: null }] : [], retired: [],
      maps: m.capabilities.maps ? { program: main, manual: false, counts: installed ? { new: over.newMaps ?? 0, changed: 0, outdated: 0, current: 12, missing: 0 } : null, status: null, extract: null } : null,
      catalogue: m.capabilities.catalogue && installed ? { program: main, manual: false, known: true, entries: [{ game: id, id: 'catalog', title: 'catalog', state: over.catalogue ?? 'current' }], extract: null } : null,
      models: m.capabilities.models && installed ? { program: main, manual: false, known: true, entries: [{ game: id, id: 'models', title: 'models', state: over.models ?? 'new' }], extract: null } : null,
      setup: null, newContent: m.newContent ?? null, requirements: [],
      replays: m.capabilities.replays ? { program: main, live: !!m.capabilities.replays.live } : null,
    };
  }

  /** Answers the page's manager requests with `plugins` (welcomed or not). */
  async function manager(plugins, welcomed) {
    const settings = { autoUpdate: false, welcomed };
    const state = { format: '3dheat-extractors-state', platform: 'windows-x64', data: 'D:/3DHeat', levels: 'D:/3DHeat/levels', free: 180e9, settings, extractors: [] };
    const answer = { format: '3dheat-plugins-state', platform: 'windows-x64', data: 'D:/3DHeat', levels: 'D:/3DHeat/levels', free: 180e9, settings, plugins };
    await page.unroute('**/__heat3d/extractors**').catch(() => {});
    await page.route('**/__heat3d/extractors**', (route) => {
      const path = new URL(route.request().url()).pathname.replace(/^.*\/__heat3d\/extractors/, '');
      const body = path === '' || path === '/' ? state : path.startsWith('/plugins') ? answer : null;
      return body ? route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) }) : route.fulfill({ status: 404, body: '' });
    });
  }

  return {
    async gamesWelcome() {
      await manager(
        [
          plugin('warthunder', { detected: 'D:/Games/War Thunder' }),
          plugin('cs2', { detected: 'D:/Games/Counter-Strike Global Offensive' }),
          plugin('dcs'),
          plugin('arma3'),
          plugin('wows'),
          plugin('gamecapture'),
        ],
        false,
      );
      await boot();
      await page.getByTestId('welcome').waitFor({ timeout: 30_000 });
      await wait(800);
      await shot('games-welcome', '.games-welcome');
    },
    async gamesPage() {
      await manager(
        [
          plugin('warthunder', { version: '0.7.0', detected: 'D:/Games/War Thunder', folder: 'D:/Games/War Thunder/Replays', newMaps: 3 }),
          plugin('cs2', { version: '1.5.0', update: '1.5.1', detected: 'D:/Games/Counter-Strike Global Offensive', models: 'new' }),
          plugin('dcs', { detected: 'D:/Games/DCS World' }),
          plugin('arma3'),
          plugin('gamecapture'),
        ],
        true,
      );
      await boot();
      await page.evaluate(async () => {
        const seen = performance.getEntriesByType('resource').map((e) => e.name).filter((n) => new URL(n).pathname === '/src/plugins/gamesStore.ts');
        const m = await import(seen.length ? seen[seen.length - 1] : '/src/plugins/gamesStore.ts');
        m.openGames();
      });
      await page.getByTestId('games-page').waitFor({ timeout: 30_000 });
      await page.locator('[data-plugin="warthunder"][data-status="installed"]').waitFor({ timeout: 30_000 });
      await wait(800);
      await shot('games-page', '.games-page');
    },
  };
};
