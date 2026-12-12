/**
 * The session server (`3dheat`) the smokes run: always the one built from
 * this checkout, never a leftover from weeks ago (a server older than the
 * session code speaks an older protocol, and the smoke then fails in ways
 * that look like a bug in the change under test).
 *
 *   import { serveBin } from './serve-bin.mjs';
 *   const BIN = serveBin();
 *
 * HEAT3D_SERVE_BIN names a binary to use as it is (no build, no age check).
 * Otherwise `cargo build --release -p heat3d-server` runs in native/ (a no-op
 * when nothing changed) into CARGO_TARGET_DIR, else H:/cargo-targets/smoke-server
 * when there is an H: drive (builds stay off the system drive), else
 * native/target; that build's `3dheat` is used. Without cargo, the newest
 * binary of those places is used if it is not older than the last commit to
 * the session server; else the smoke stops and says what to do.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Where the build goes and which file is the server, from the environment (pure: tested). */
export function servePlan({ env = process.env, platform = process.platform, root = ROOT, exists = existsSync } = {}) {
  const exe = platform === 'win32' ? '3dheat.exe' : '3dheat';
  if (env.HEAT3D_SERVE_BIN) return { bin: env.HEAT3D_SERVE_BIN, build: false, targetDir: null };
  const targetDir = env.CARGO_TARGET_DIR || (platform === 'win32' && exists('H:/') ? 'H:/cargo-targets/smoke-server' : join(root, 'native', 'target'));
  return { bin: join(targetDir, 'release', exe), build: true, targetDir };
}

/** The last commit's time (ms) to the session server, its session code or protocol; 0 without git. */
export function sessionChangedMs(root = ROOT) {
  try {
    const s = execFileSync('git', ['log', '-1', '--format=%ct', '--', 'native/crates/session/src', 'native/crates/server/src', 'native/proto/heat3d/session'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
    return 1000 * Number(s || 0);
  } catch {
    return 0;
  }
}

/** Whether a binary is older than the last change to the session server (it would speak an older protocol). */
export function isStale(binMtimeMs, changedMs) {
  return changedMs > 0 && binMtimeMs < changedMs;
}

/** The server binary to run, built first when needed; throws with what to do when there is none. */
export function serveBin({ log = (m) => process.stderr.write(`${m}\n`) } = {}) {
  const plan = servePlan();
  if (!plan.build) {
    if (!existsSync(plan.bin)) throw new Error(`HEAT3D_SERVE_BIN=${plan.bin} does not exist`);
    return plan.bin;
  }
  log(`building the session server (cargo build --release -p heat3d-server, target ${plan.targetDir}) ...`);
  const r = spawnSync('cargo', ['build', '--release', '-j', '8', '-p', 'heat3d-server'], {
    cwd: join(ROOT, 'native'),
    env: { ...process.env, CARGO_TARGET_DIR: plan.targetDir },
    stdio: ['ignore', 'inherit', 'inherit'],
    windowsHide: true,
  });
  if (r.status === 0 && existsSync(plan.bin)) return plan.bin;
  if (r.error) log(`cargo could not run (${r.error.message}): looking for a built server`);
  else throw new Error(`cargo build of the session server failed (exit ${r.status}); fix it, or set HEAT3D_SERVE_BIN`);
  const changed = sessionChangedMs();
  if (existsSync(plan.bin) && !isStale(statSync(plan.bin).mtimeMs, changed)) return plan.bin;
  throw new Error(`no current session server at ${plan.bin}: install Rust (cargo), or set HEAT3D_SERVE_BIN to a 3dheat built after the last session change`);
}
