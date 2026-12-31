/**
 * The environment of a 3DHeat app started by a script: everything it writes goes into the script's own folder,
 * nothing into the user's (`%LOCALAPPDATA%\3DHeat`: extractors, cache, workspace, library, crash reports; and
 * `%APPDATA%\io.github.holdi601.heat3d`: its settings and the session it keeps for the next start). It asks
 * for no updates, never looks for new maps by itself (that starts the user's extractors on the user's games), and
 * its page cannot reach the report relay. Every script that starts the app uses it (`own-app-env.test.mjs`).
 *
 *   spawn(exe, [], { env: { ...ownAppEnv(dir), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} ...` } })
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Browser argument: the page's error reports go nowhere. The last such rule wins, so give no other. */
export const NO_REPORTS = '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND';
/** The same in WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS, one string for all arguments. */
export const RELAY_OFF = `"${NO_REPORTS}"`;

/** Not a first start: without this, "Which games do you play?" lies over the app in a data folder just made. */
export function welcomed(data) {
  const file = join(data, 'extractors', 'manager.json');
  if (existsSync(file)) return;
  mkdirSync(join(data, 'extractors'), { recursive: true });
  writeFileSync(file, JSON.stringify({ welcomed: true, autoExtractNew: false }));
}

export function ownAppEnv(dir) {
  welcomed(join(dir, 'data'));
  welcomed(join(dir, 'localappdata', '3DHeat')); // where an earlier version looks
  // The app asks Windows for its settings folder, which goes by USERPROFILE, not by APPDATA; and only where these exist
  // (2026-12-31: test copies kept a session alive in the user's folder, and the user's own app took it up).
  const home = join(dir, 'home');
  for (const d of ['Roaming', 'Local']) mkdirSync(join(home, 'AppData', d), { recursive: true });
  return {
    ...process.env,
    HEAT3D_DATA_DIR: join(dir, 'data'),
    WEBVIEW2_USER_DATA_FOLDER: join(dir, 'webview2'),
    APPDATA: join(dir, 'appdata'),
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    // Also what an app or extractor of an earlier version, which does not know HEAT3D_DATA_DIR everywhere, goes by.
    LOCALAPPDATA: join(dir, 'localappdata'),
    XDG_DATA_HOME: join(dir, 'localappdata'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: RELAY_OFF,
    HEAT3D_NO_UPDATE: '1',
    // Its problem reports are kept in that folder and never sent (`crash.rs`, `test_run`).
    HEAT3D_NO_REPORTS: '1',
    HEAT3D_NO_CONTENT_WATCH: '1',
  };
}
