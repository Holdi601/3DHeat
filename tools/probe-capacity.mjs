/**
 * Capacity benchmark: how many rows each heat mode draws in real time on this machine (docs/capacity-benchmark.md).
 *
 *   node tools/probe-capacity.mjs --dir <folder for the data> --out <results folder> --map cs2|open
 *        --rows 1,10,100 (millions) [--modes heat3d,heat2d,teams,difference,lines,bars,cloud,figures] (paint needs a level: add it only with one loaded)
 *        [--seconds 30] [--target app|webgpu|webgl2] [--exe <3dheat-app.exe>] [--url http://127.0.0.1:5273/]
 *        [--size 2560x1440] [--refresh <Hz, default: the primary display's>] [--min-free-gb 6] [--cpu-profile] [--strict]
 *        [--labels] [--hidden] [--at x,y] [--gpu-tracks on|off] [--overlay-core off] [--keep-times] [--browser-args "<WebView2 arguments>"] [--gc-trace]
 *   node tools/probe-capacity.mjs --dir <folder> --write cs2|open --rows 1,10     (only the synthetic files)
 *
 * Data: synthetic and reproducible (a fixed seed). `cs2`: 100 players (10 matches of 10, two sides) walking
 * between 28 places on a 5,000 x 5,000-unit map on three floors, 16 samples a second, some standing still a
 * while (a CS2-sized map). `open`: 160 units on a 64 x 64 km map, 60 % on the ground (12 m/s over hills) and
 * 40 % in the air (230 m/s, 800-7,000 m), 10 samples a second (a large open map). A load of under 10 million
 * rows is a file of its own; larger loads are 10-million-row files, the first repeated by hard links (the same
 * rows again: one file of disk however large the load). `--per-file <rows>` makes the files that size instead: each
 * file is a match of its own to the figure overlay (100 or 160 units each), so `--per-file 100000 --rows 1` overlays
 * 1,000 figures from a million rows (the page work per figure measured without the memory of 100 million rows).
 *
 * Per load, the app (or a browser tab) is started once, the files are picked as a person picks them, and every
 * mode in `--modes` is measured in turn under scripted camera motion: a third of `--seconds` orbiting the
 * map, a third panning over it closer in, a third zooming in to 8 % of the framing distance and out again
 * (2D: the parallel view from above, turning, panning and zooming). Settings are the app's defaults (every
 * row each frame, adaptive heat resolution); the timeline shows everything (figures: playing).
 *
 *   frames   p50 / p99 / max of the page's frame time (each is a new heat frame), and the share of frames
 *            later than 1.5 and 2.5 refreshes of a `--refresh` Hz display
 *   work     the engine's own CPU work a frame (p99) and, in the app, the native viewport's GPU time
 *            (p50 / p99) and its presents (p50 / p99 / max)
 *   drawn    the least share of the rows in view a moving frame drew (1: every row, every frame)
 *   gpu      NVIDIA utilisation (p50) and memory (max) over the motion, from nvidia-smi
 *   memory   the app's and its page's private bytes and the machine's free memory
 *
 *   screen   (app, DX12) what the screen showed, from DXGI's frame statistics read after each present: the time
 *            between pictures shown (p99 / max), refreshes without a new picture, pictures never shown; and each
 *            late present laid on its packet's way (page clock, page work, transit, viewport). `--keep-times` keeps
 *            the raw times in the results.
 *
 * Verdicts: `60 fps` when what reaches the screen - in the app the pictures the screen showed (DX12; without its
 * statistics the native viewport's presents and the page's frames, the worse of the two) - has its p99 within 2.5 ms of 1000/60 ms (under 1 % of frames
 * missed a refresh of a 60 Hz display) and the viewport's GPU p99 fits as well, judged with the whole map in
 * view (orbit, pan; close zoom apart as `zoom60`/`zoom30`); `30 fps` the same within 2.5 ms of 1000/30 ms;
 * `work60`/`work30` the same on the work time
 * (viewport GPU p99 and engine CPU p99, whichever is larger), free of the display's pacing.
 *
 * The app's window is shown without ever taking the focus (a hidden window's frames are paced by WebView2,
 * not the display); the browser runs headless (WebGPU on the real GPU). Before each load and each mode, a
 * game started by path stops the run (exit 3); a GPU lock (`--lock <file> --lock-task <name>`) that changed
 * hands stops it too (exit 4). A load whose app log shows the GPU device lost, or a frame's GPU work, a pass or a
 * submit over `--max-frame-ms` (default 250: Windows resets the card past ~2 s) fails the run (exit 6, `HANG` lines).
 * Results: one JSON a load and a line a mode in `capacity.csv`, in `--out`.
 *
 * `--cpu-profile`: the page's JavaScript is sampled while each mode is timed (DevTools profiler), written as
 * `<target>-<map>-<rows>M-<mode>.cpuprofile` next to the results, and its heaviest functions (self time) are
 * printed: where the page's own time goes. `--labels`: the figure overlay with its units' labels on, turned on as the
 * timed motion starts (their first frames are timed: glyphs, looks, layout), with the label layer's counts (labels
 * placed, kept visuals, labels that waited for a later frame; where the GPU places the figures, the units placed on the
 * CPU for the labels and its milliseconds a frame). `--gpu-tracks on|off`: the figures placed by the GPU, or on the
 * CPU, whatever their number (the app's own choice otherwise: 1,000 figures for an overlay). `--hidden`: the app's window is never shown (frames
 * paced by WebView2, not the display: the page's work and the viewport's GPU time are measured, the presents are
 * not the screen's). `--strict`: exit 5 when any mode failed or drew nothing (the figure
 * overlay emptying the loaded data, capacity benchmark 2026-12-13, is checked by `--modes figures,heat3d`).
 */
import { execFile, execFileSync, spawn } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { HANG_MS, hangOf, held, heldAt, lateOf, limiterOf, midway, partOf, seenOf, shownAll, shownOf } from './capacity-limiter.mjs';
import { ownAppEnv, RELAY_OFF } from './own-app-env.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const DIR = arg('dir', null);
if (!DIR) throw new Error('--dir is required');
mkdirSync(DIR, { recursive: true });
const MAP = arg('write', arg('map', 'cs2'));
const ROWS = String(arg('rows', '1'))
  .split(',')
  .map((r) => Math.round(Number(r) * 1e6));
/** Rows a file of a load (`--per-file`): smaller files are more matches, so more figures in the overlay for the rows. */
const PER_FILE = Number(arg('per-file', 10_000_000));

// ---- synthetic data

/** mulberry32: the same rows on every machine. */
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A generator of `map`'s rows: `next(n)` fills the next n rows (persons interleaved, time ascending). */
function walker(map) {
  const rnd = prng(map === 'cs2' ? 2026_12_13 : 64_000);
  if (map === 'cs2') {
    const P = 100;
    const DT = 1 / 16;
    const places = Array.from({ length: 28 }, () => ({
      x: (rnd() * 2 - 1) * 2300,
      y: (rnd() * 2 - 1) * 2300,
      z: Math.floor(rnd() * 3) * 160,
    }));
    const near = places.map((p) =>
      places
        .map((q, j) => [j, Math.hypot(p.x - q.x, p.y - q.y)])
        .sort((a, b) => a[1] - b[1])
        .slice(1, 5)
        .map(([j]) => j),
    );
    const ps = Array.from({ length: P }, (_, i) => {
      const at = Math.floor(rnd() * places.length);
      return { x: places[at].x, y: places[at].y, z: places[at].z, from: places[at].z, to: near[at][0], hold: 0, d0: 1 };
    });
    const names = Array.from({ length: P }, (_, i) => `m${Math.floor(i / 10)}_p${i % 10}`);
    const teams = Array.from({ length: P }, (_, i) => (i % 10 < 5 ? 'T' : 'CT'));
    let r = 0;
    return {
      names,
      teams,
      next(x, y, z, t, pl, tm) {
        for (let i = 0; i < x.length; i++, r++) {
          const k = r % P;
          const p = ps[k];
          const g = places[p.to];
          if (p.hold > 0) {
            p.hold--;
            p.x += (rnd() - 0.5) * 3;
            p.y += (rnd() - 0.5) * 3;
          } else {
            const dx = g.x - p.x;
            const dy = g.y - p.y;
            const d = Math.hypot(dx, dy);
            if (d < 40) {
              p.from = g.z;
              const nb = near[p.to];
              p.to = rnd() < 0.85 ? nb[Math.floor(rnd() * nb.length)] : Math.floor(rnd() * places.length);
              p.d0 = Math.max(1, Math.hypot(places[p.to].x - p.x, places[p.to].y - p.y));
              if (rnd() < 0.2) p.hold = Math.floor(rnd() * 160);
            } else {
              const step = 15.6 + (rnd() - 0.5) * 4;
              p.x += (dx / d) * step + (dy / d) * (rnd() - 0.5) * 6;
              p.y += (dy / d) * step - (dx / d) * (rnd() - 0.5) * 6;
              const f = Math.min(1, Math.max(0, 1 - d / p.d0));
              p.z = p.from + (g.z - p.from) * f;
            }
          }
          x[i] = p.x;
          y[i] = p.y;
          z[i] = p.z + 64;
          t[i] = Math.floor(r / P) * DT;
          pl[i] = names[k];
          tm[i] = teams[k];
        }
      },
    };
  }
  const P = 160;
  const DT = 0.1;
  const H = 31_000;
  const towns = Array.from({ length: 60 }, () => ({ x: (rnd() * 2 - 1) * 30_000, y: (rnd() * 2 - 1) * 30_000 }));
  const near = towns.map((p) =>
    towns
      .map((q, j) => [j, Math.hypot(p.x - q.x, p.y - q.y)])
      .sort((a, b) => a[1] - b[1])
      .slice(1, 6)
      .map(([j]) => j),
  );
  const ground = (x, y) => 150 + 120 * Math.sin(x / 4000) * Math.cos(y / 5000) + 60 * Math.sin(x / 900 + y / 1300);
  const ps = Array.from({ length: P }, (_, i) => {
    const air = i % 5 >= 3;
    const at = Math.floor(rnd() * towns.length);
    return {
      air,
      x: towns[at].x,
      y: towns[at].y,
      z: air ? 800 + rnd() * 6000 : 0,
      to: near[at][0],
      hdg: rnd() * Math.PI * 2,
      turn: 0,
      climb: 0,
    };
  });
  const names = Array.from({ length: P }, (_, i) => `${ps[i].air ? 'air' : 'gnd'}${i}`);
  const teams = Array.from({ length: P }, (_, i) => (i % 2 ? 'blue' : 'red'));
  let r = 0;
  return {
    names,
    teams,
    next(x, y, z, t, pl, tm) {
      for (let i = 0; i < x.length; i++, r++) {
        const k = r % P;
        const p = ps[k];
        if (p.air) {
          p.turn = Math.max(-0.03, Math.min(0.03, p.turn + (rnd() - 0.5) * 0.004));
          p.hdg += p.turn;
          p.climb = Math.max(-15, Math.min(15, p.climb + (rnd() - 0.5) * 2));
          p.x += Math.cos(p.hdg) * 23;
          p.y += Math.sin(p.hdg) * 23;
          p.z = Math.max(800, Math.min(7000, p.z + p.climb * DT * 10));
          if (Math.abs(p.x) > H || Math.abs(p.y) > H) p.hdg = Math.atan2(-p.y, -p.x) + (rnd() - 0.5);
        } else {
          const g = towns[p.to];
          const dx = g.x - p.x;
          const dy = g.y - p.y;
          const d = Math.hypot(dx, dy);
          if (d < 30) {
            const nb = near[p.to];
            p.to = nb[Math.floor(rnd() * nb.length)];
          } else {
            p.x += (dx / d) * 1.2 + (rnd() - 0.5) * 0.4;
            p.y += (dy / d) * 1.2 + (rnd() - 0.5) * 0.4;
          }
          p.z = ground(p.x, p.y) + 2;
        }
        x[i] = p.x;
        y[i] = p.y;
        z[i] = p.z;
        t[i] = Math.floor(r / P) * DT;
        pl[i] = names[k];
        tm[i] = teams[k];
      }
    },
  };
}

async function writeFile(map, rows, path) {
  if (existsSync(path) && statSync(path).size > 0) return;
  const { ParquetWriter, fileWriter } = await import('hyparquet-writer');
  const cols = [
    { name: 'x', type: 'FLOAT' },
    { name: 'y', type: 'FLOAT' },
    { name: 'z', type: 'FLOAT' },
    { name: 'time', type: 'DOUBLE' },
    { name: 'player', type: 'BYTE_ARRAY', converted_type: 'UTF8' },
    { name: 'team', type: 'BYTE_ARRAY', converted_type: 'UTF8' },
  ];
  const schema = [
    { name: 'root', num_children: cols.length },
    ...cols.map((c) => ({ ...c, repetition_type: 'REQUIRED' })),
  ];
  const part = `${path}.part`;
  const w = new ParquetWriter({ writer: fileWriter(part), schema, kvMetadata: [], statistics: true });
  const gen = walker(map);
  const G = 1_000_000;
  for (let row = 0; row < rows; row += G) {
    const n = Math.min(G, rows - row);
    const x = new Float32Array(n);
    const y = new Float32Array(n);
    const z = new Float32Array(n);
    const t = new Float64Array(n);
    const pl = new Array(n);
    const tm = new Array(n);
    gen.next(x, y, z, t, pl, tm);
    w.write({
      columnData: [
        { name: 'x', data: x },
        { name: 'y', data: y },
        { name: 'z', data: z },
        { name: 'time', data: t },
        { name: 'player', data: pl },
        { name: 'team', data: tm },
      ],
      rowGroupSize: G,
    });
  }
  w.finish();
  renameSync(part, path);
}

/** The files of a load of `rows`: one file under 10M, else 10M-row files (hard links of the first). */
async function filesFor(map, rows) {
  if (rows < PER_FILE) {
    const p = join(DIR, `cap-${map}-${rows}.parquet`);
    await writeFile(map, rows, p);
    return [p];
  }
  const base = join(DIR, `cap-${map}-${PER_FILE}.parquet`);
  await writeFile(map, PER_FILE, base);
  const out = [];
  for (let i = 0; i < Math.ceil(rows / PER_FILE); i++) {
    const p = i === 0 ? base : join(DIR, `cap-${map}-${PER_FILE}-${i}.parquet`);
    if (!existsSync(p)) linkSync(base, p);
    out.push(p);
  }
  return out;
}

if (process.argv.includes('--write')) {
  for (const rows of ROWS) {
    const t0 = Date.now();
    const f = await filesFor(MAP, rows);
    console.log(`${MAP} ${rows / 1e6}M: ${f.length} file(s), ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
  process.exit(0);
}

// ---- the run

const TARGET = arg('target', 'app');
const OUT = resolve(arg('out', join(DIR, 'results')));
mkdirSync(OUT, { recursive: true });
/** Seconds the figure overlay's build may take before the mode counts as failed. */
const BUILD_WAIT_S = Number(arg('build-wait', 300));
const MODES = String(arg('modes', 'heat3d,heat2d,teams,difference,lines,bars,cloud,figures')).split(',');
const SECONDS = Number(arg('seconds', 30));
const [W, H] = String(arg('size', '2560x1440')).split('x').map(Number);
const MIN_FREE = Number(arg('min-free-gb', 6)) * 2 ** 30;
const PORT = Number(arg('port', 9341));
const target = process.env.CARGO_TARGET_DIR ?? resolve(import.meta.dirname, '..', 'native', 'target');
const EXE = arg('exe', join(target, 'release', '3dheat-app.exe'));
const URL = arg('url', 'http://127.0.0.1:5273/');
const LOCK = arg('lock', null);
const LOCK_TASK = arg('lock-task', null);
const CPU_PROFILE = process.argv.includes('--cpu-profile');
/** `--gc-trace`: a trace of the page's garbage collections while each mode is timed (app only), written as
 *  `<name>.gc.json`, with the collections' kinds, reasons and time printed. */
const GC_TRACE = process.argv.includes('--gc-trace');
const LABELS = process.argv.includes('--labels');
/** `--gpu-tracks on|off`: the figures placed by the GPU (or on the CPU) whatever their number; default: the viewer's choice. */
const GPU_TRACKS = arg('gpu-tracks', null);
/** `--overlay-core off`: the figure overlay built on the page and in its worker, as before 2026-12-14 (for comparing). */
const OVERLAY_CORE = arg('overlay-core', null);
/** The app's window never shown. */
const HIDDEN = process.argv.includes('--hidden');
/** `--browser-args "<args>"`: more WebView2 browser arguments for the app's page (e.g. `--js-flags=...`). */
const BROWSER_ARGS = arg('browser-args', '');
/** `--at x,y`: where the shown window goes (screen pixels; default 0,0 = the primary screen). Off every screen (e.g. -3000,0) keeps it out of sight. */
const [AT_X, AT_Y] = String(arg('at', '0,0')).split(',').map((v) => Math.round(Number(v) || 0));
const STRICT = process.argv.includes('--strict');
/** `--max-frame-ms`: the most a frame's GPU work, a pass or a submit may take before the run fails (exit 6). */
const MAX_FRAME_MS = Number(arg('max-frame-ms', HANG_MS));
/** The presents' and packets' raw times kept in the results (`phases[].times`). */
const KEEP_TIMES = process.argv.includes('--keep-times');
const PASSES = !process.argv.includes('--no-passes');
// `--bisect 60|30`: after the ladder, loads between each mode's last pass and first miss until they are within 15 %.
const BISECT = Number(arg('bisect', 0)) || 0;
/** Seconds between the memory samples (a PowerShell each); 0 = only before and after the load. */
const MEM_EVERY = Number(arg('mem-every', 1));
const BISECT_ROUNDS = Number(arg('bisect-rounds', 3));
let failures = 0;
/** Loads whose log showed a GPU hang (`hangOf`): the run exits 6 when there are any. */
let hangs = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ps = (cmd) =>
  execFileSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8', windowsHide: true });
/** The display's refresh rate the frame times are judged by: `--refresh`, else the primary display's own. */
const REFRESH = Number(arg('refresh', 0)) || (TARGET === 'app' && primaryDisplay()?.hz) || 60;

/** A game, found by its process path (a name list misses games). */
const GAME =
  /steamapps\\common|C:\\Games\\|Wargaming|World_of_|Riot Games|Epic Games|EA Games|Ubisoft|Battle\.net|GOG Galaxy\\Games/i;
const NOT_GAME = /steamwebhelper|Launcher|launcher|Steam\.exe|EpicGamesLauncher|RiotClient|wgc|ErrorMonitor/;
function gameRunning() {
  const out = ps('Get-Process | ? { $_.Path } | % { $_.Name + "|" + $_.Path }');
  return (
    out
      .split(/\r?\n/)
      .map((l) => l.split('|'))
      .find(([, p]) => p && GAME.test(p) && !NOT_GAME.test(p)) ?? null
  );
}
function guard(where) {
  const g = gameRunning();
  if (g) {
    console.log(`STOP (${where}): a game runs: ${g[1]}`);
    process.exit(3);
  }
  if (LOCK && LOCK_TASK) {
    let cur = null;
    try {
      cur = JSON.parse(readFileSync(LOCK, 'utf8')).task;
    } catch {}
    if (cur !== LOCK_TASK) {
      console.log(`STOP (${where}): the GPU lock is ${cur ? `held by ${cur}` : 'gone'}`);
      process.exit(4);
    }
  }
}

function showWithoutFocus(pid) {
  return ps(`
Add-Type -Name W -Namespace S -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f); public delegate bool E(IntPtr h, IntPtr l); [DllImport("user32.dll")] public static extern bool EnumWindows(E e, IntPtr l); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint c);'
$n = 0
[S.W]::EnumWindows({ param($h, $l) $p = 0; [void][S.W]::GetWindowThreadProcessId($h, [ref]$p); if ($p -eq ${pid} -and [S.W]::GetWindow($h, 4) -eq [IntPtr]::Zero) { [void][S.W]::SetWindowPos($h, [IntPtr]::Zero, ${AT_X}, ${AT_Y}, ${W}, ${H}, 0x0014); [void][S.W]::ShowWindow($h, 4); $script:n++ }; $true }, [IntPtr]::Zero) | Out-Null
$n`).trim();
}

const MEMORY_PS = (appPid) => `
$all = Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe' OR ProcessId=${appPid}" | Select-Object ProcessId,ParentProcessId,PrivatePageCount,PeakPageFileUsage,CommandLine
$app = $all | Where-Object { $_.ProcessId -eq ${appPid} }
$browser = $all | Where-Object { $_.ParentProcessId -eq ${appPid} } | Select-Object -ExpandProperty ProcessId
$r = $all | Where-Object { $browser -contains $_.ParentProcessId -and $_.CommandLine -match 'type=renderer' } | Sort-Object PrivatePageCount -Descending | Select-Object -First 1
$free = [int64](Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory * 1024
@{ app = [int64]$app.PrivatePageCount; appPeak = [int64]$app.PeakPageFileUsage * 1024; page = [int64]$r.PrivatePageCount; free = $free } | ConvertTo-Json -Compress`;
/** The app's and its page's private bytes and the machine's free memory, without holding the event loop. */
function memory(appPid) {
  if (!appPid) return Promise.resolve(null);
  return new Promise((ok) =>
    execFile(
      'powershell',
      ['-NoProfile', '-Command', MEMORY_PS(appPid)],
      { encoding: 'utf8', windowsHide: true },
      (e, out) => {
        try {
          ok(e ? null : JSON.parse(out));
        } catch {
          ok(null);
        }
      },
    ),
  );
}

/** nvidia-smi sampling every 250 ms while `fn` runs: utilisation % and memory used MB. */
async function withGpuSamples(fn) {
  let text = '';
  let smi = null;
  try {
    smi = spawn(
      'nvidia-smi',
      ['--query-gpu=utilization.gpu,memory.used', '--format=csv,noheader,nounits', '-lms', '250'],
      { windowsHide: true },
    );
    smi.stdout.on('data', (d) => (text += d));
    smi.on('error', () => {});
  } catch {}
  try {
    const r = await fn();
    return {
      r,
      gpu: text
        .split(/\r?\n/)
        .filter(Boolean)
        .map((l) => l.split(',').map(Number)),
    };
  } finally {
    smi?.kill();
  }
}

const q = (a, p) => {
  const s = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null;
};

/** In the page: sets `mode` up, waits until it is drawn, then moves the camera for `secs` and times the frames. */
async function measure([mode, secs, refresh, BUILD_WAIT_MS, labels, gpuTracks, overlayCore]) {
  const eng = globalThis.__3dheat_engine;
  // `--gpu-tracks on|off`: the figures placed by the GPU, or on the CPU, whatever their number.
  if (gpuTracks === 'on' || gpuTracks === 'off') globalThis.__heat3dGpuTracks = gpuTracks === 'on';
  // `--overlay-core off`: the overlay built on the page (`match/overlayCore.ts` `overlayCoreOff`).
  if (overlayCore === 'off') localStorage.setItem('heat3d.overlayCore', 'off');
  else localStorage.removeItem('heat3d.overlayCore');
  const useStore = globalThis.__heat3dNative ? await globalThis.__heat3dNative.store() : globalThis.__3dheat.useStore;
  const st = useStore.getState();
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  const d = st.dataset;
  const b = d.bounds;
  const c = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2];
  const span = [b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ];
  const radius = Math.hypot(...span) / 2;
  const d0 = radius / Math.tan((65 * Math.PI) / 360);
  const twoD = mode === 'heat2d';
  // The figure overlay's build (figures): the page's long tasks while it runs, and whether its progress shows.
  const replay = globalThis.__heat3dNative ? await globalThis.__heat3dNative.replayStore() : globalThis.__3dheat_replay;
  const longTasks = [];
  const lto = mode === 'figures' && typeof PerformanceObserver !== 'undefined' ? new PerformanceObserver((l) => longTasks.push(...l.getEntries().map((e) => e.duration))) : null;
  try {
    lto?.observe({ type: 'longtask' });
  } catch {}
  // What the page says meanwhile (a build that failed says so in a warning), from before the mode is set.
  const said = [];
  const warn = console.warn;
  const error = console.error;
  const failed = (e) => said.push(String(e?.reason ?? e?.message ?? e).slice(0, 300));
  const states = [];
  const unsub = mode === 'figures' && replay ? replay.subscribe((s) => s.overlayBuild && states.length < 50 && states.push(s.overlayBuild)) : null;
  if (mode === 'figures') {
    console.warn = (...a) => (said.push(a.map(String).join(' ').slice(0, 300)), warn(...a));
    console.error = (...a) => (said.push(a.map(String).join(' ').slice(0, 300)), error(...a));
    addEventListener('error', failed);
    addEventListener('unhandledrejection', failed);
  }
  st.patchBudget({ adaptive: true, exact: true });
  st.patchHeat({
    display: mode === 'bars' ? 'bars' : mode === 'cloud' ? 'volume' : mode === 'paint' ? 'surface' : 'sprites',
    groundProjected: twoD,
  });
  st.setMode(
    mode === 'teams'
      ? 'heat-teams'
      : mode === 'difference'
        ? 'heat-difference'
        : mode === 'lines'
          ? 'heat-lines'
          : mode === 'figures'
            ? 'team'
            : 'heat-simple',
  );
  st.patchTimeline(mode === 'figures' ? { mode: 'play', playing: true } : { mode: 'all', playing: false });
  st.patchCamera({ projection: twoD ? 'orthographic' : 'perspective' });
  const cam = eng.camera;
  // A pose: looking at (tx, ty, tz) from `dist` along yaw/pitch (degrees); the parallel view keeps its height.
  let at = null;
  const apply = (p) => {
    cam.setOrientationDegrees(p.yaw, p.pitch);
    const f = cam.forward(cam.position.clone());
    cam.position.set(p.tx - f.x * p.dist, p.ty - f.y * p.dist, p.tz - f.z * p.dist);
    if (twoD) cam.orthoHeight = radius * 2.1 * p.zoom;
    cam.moved = true;
    at = p;
  };
  // Where the camera is at `u` (0..1) of a phase. 2D: the parallel view from above, turning, panning, zooming.
  const params = (u, phase) => {
    const s2 = Math.sin(2 * Math.PI * u * 2);
    const s3 = Math.sin(2 * Math.PI * u * 3);
    const inOut = 0.08 + 0.92 * (0.5 + 0.5 * Math.cos(2 * Math.PI * u * 2));
    if (twoD) {
      if (phase === 0) return { tx: c[0], ty: c[1], tz: c[2], dist: d0, yaw: u * 360, pitch: -89.5, zoom: 1 };
      if (phase === 1)
        return {
          tx: c[0] + 0.35 * span[0] * s2,
          ty: c[1],
          tz: c[2] + 0.35 * span[2] * s3,
          dist: d0,
          yaw: 0,
          pitch: -89.5,
          zoom: 0.45,
        };
      return { tx: c[0], ty: c[1], tz: c[2], dist: d0, yaw: u * 90, pitch: -89.5, zoom: inOut };
    }
    if (phase === 0) return { tx: c[0], ty: c[1], tz: c[2], dist: d0, yaw: u * 360, pitch: -35, zoom: 1 };
    if (phase === 1)
      return {
        tx: c[0] + 0.35 * span[0] * s2,
        ty: c[1],
        tz: c[2] + 0.35 * span[2] * s3,
        dist: 0.45 * d0,
        yaw: 30 + u * 60,
        pitch: -50,
        zoom: 1,
      };
    return { tx: c[0], ty: c[1], tz: c[2], dist: d0 * inOut, yaw: u * 90, pitch: -40, zoom: 1 };
  };
  const pose = (u, phase) => apply(params(u, phase));
  // A second and a half from where the camera is to a phase's start, untimed: the path never jumps.
  const glide = async (phase) => {
    const a = { ...at, yaw: ((((at.yaw + 180) % 360) + 360) % 360) - 180 };
    const b = params(0, phase);
    const t1 = performance.now();
    for (let k = 0; k < 1; k = (performance.now() - t1) / 1500) {
      const e = k * k * (3 - 2 * k);
      apply(Object.fromEntries(Object.keys(b).map((n) => [n, a[n] + (b[n] - a[n]) * e])));
      await raf();
    }
    apply(b);
  };
  // Ready: the mode drawn (paint, cloud and bars built from every row) while the camera already moves.
  const t0 = performance.now();
  let build = null;
  if (mode === 'figures' && replay) {
    // Until the overlay stands in for the loaded rows; the camera moves meanwhile, as a person's would.
    let progressSeen = false;
    let last = null;
    try {
      for (let k = 0; ; k++) {
        if (performance.now() - t0 > BUILD_WAIT_MS)
          throw new Error(`overlay not built after ${BUILD_WAIT_MS / 1000} s: build ${JSON.stringify(last)}, states ${states.length} (${JSON.stringify(states.slice(-2))}), said ${JSON.stringify(said.slice(-5))}`);
        pose(((performance.now() - t0) / 20_000) % 1, 0);
        await raf();
        const b = replay.getState().overlayBuild;
        if (b) last = b;
        if (b && document.querySelector('[data-testid="overlay-build"]')) progressSeen = true;
        // Built (the overlay stands in), or over with nothing to overlay (one match: the loaded rows play).
        if (!b && k > 2 && (useStore.getState().dataset !== d || states.length > 0)) break;
      }
    } finally {
      unsub?.();
      console.warn = warn;
      console.error = error;
      removeEventListener('error', failed);
      removeEventListener('unhandledrejection', failed);
      lto?.disconnect();
    }
    build = {
      ms: performance.now() - t0,
      longestTaskMs: longTasks.length ? Math.max(...longTasks) : 0,
      longTasks: longTasks.length,
      progressSeen,
      overlay: useStore.getState().dataset !== d,
      // Built by the app's core: where the time went (`match/overlayCore.ts`).
      core: globalThis.__heat3dOverlayCore ? { ...globalThis.__heat3dOverlayCore } : null,
    };
  }
  let readyMs = null;
  for (let k = 0; performance.now() - t0 < 300_000; k++) {
    pose(((performance.now() - t0) / 20_000) % 1, 0);
    await raf();
    const world = mode === 'bars' || mode === 'cloud' || mode === 'paint';
    const ok = world
      ? !!eng.live.worldHeat &&
        eng.live.worldHeat.kind === (mode === 'cloud' ? 'volume' : mode === 'paint' ? 'surface' : 'bars') &&
        !eng.worldBusy &&
        !eng.renderer.dataPending
      : !eng.renderer.dataPending;
    if (ok && k > 10) {
      readyMs = performance.now() - t0;
      break;
    }
  }
  // Motion before the timing (figures: 8 s, their models arrive): the heat's resolution settles as a person's would.
  for (const until = performance.now() + (mode === 'figures' ? 8000 : 2000); performance.now() < until;) {
    pose(((performance.now() - t0) / 20_000) % 1, 0);
    await raf();
  }
  // The figure overlay's memory on the page: the typed arrays its dataset holds (its own columns, or its copy of the
  // core's) and the GPU tracks' store the page built, per overlay row (the core's rows where the core holds them).
  let overlayMem = null;
  if (mode === 'figures') {
    const o = useStore.getState().dataset;
    if (o && o !== d) {
      const base = new Set();
      for (const v of Object.values(d)) if (ArrayBuffer.isView(v)) base.add(v.buffer);
      for (const a of d.attrs ?? []) base.add(a.data.buffer);
      const bytesOf = (root) => {
        const seen = new Set();
        let n = 0;
        const walk = (v, depth) => {
          if (!v || typeof v !== 'object' || depth > 4) return;
          if (ArrayBuffer.isView(v)) {
            if (!seen.has(v.buffer) && !base.has(v.buffer)) {
              seen.add(v.buffer);
              n += v.buffer.byteLength;
            }
            return;
          }
          if (v === d || v === o.said) return;
          for (const x of Array.isArray(v) ? v : Object.values(v)) walk(x, depth + 1);
        };
        walk(root, 0);
        return n;
      };
      const store = eng.lastGpuStore && eng.lastGpuStore.dataset === o ? eng.lastGpuStore : null;
      const rows = o.native?.rows ?? o.count;
      const datasetBytes = bytesOf({ ...o, said: null });
      const storeBytes = store ? bytesOf({ ...store, dataset: null }) : 0;
      overlayMem = {
        rows,
        pageRows: o.count,
        core: !!o.native,
        pageStep: o.native?.pageStep ?? 1,
        tolerance: o.native?.pageTolerance ?? null,
        datasetBytes,
        storeBytes,
        perRow: (datasetBytes + storeBytes) / rows,
        figures: o.personLabels.length,
      };
    }
  }
  // The viewport's present times (cleared by each call); a reply that never comes does not hold the run.
  const times = () =>
    eng.renderer.times
      ? Promise.race([eng.renderer.times(), new Promise((r) => setTimeout(() => r(null), 5000))])
      : Promise.resolve(null);
  const w = eng.frameWork;
  const n0 = w?.n ?? 0;
  // In a browser the GPU's own time a frame where the backend times it (WebGPU with ?gpuprof, WebGL2 with its frame
  // timer on), and by pass: the app's viewport has its own (`gpuFrameMs`, `times().passes`).
  eng.timeFrames?.(true);
  const ring = typeof eng.renderer.gpuFrameMs === 'number' ? null : eng.gpuFrames;
  let ringAt = ring?.n ?? 0;
  const passRing = eng.renderer.frameTimer?.passFrames ?? null;
  const passFrom = passRing?.n ?? 0;
  const dts = [];
  const gpu = [];
  const rt = [];
  const drawn = [];
  const levels = [];
  const presents = [];
  const phases = [];
  const qq = (a, p) => {
    const s = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
    return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null;
  };
  const third = (secs * 1000) / 3;
  // The frame packets' bytes by section over the timed motion (the app's viewport): what a frame costs the channel.
  const stats0 = eng.renderer.packetStats?.() ?? null;
  // The units' labels on as the timing starts: their first frames (looks, glyphs, layout) are timed too.
  const layer = globalThis.__3dheat_labels ?? null;
  if (labels && mode === 'figures' && replay) replay.setState({ overlayLabels: true, labels: true });
  let labelPeak = null;
  // Looks made over the timed motion (each a new id: words that changed, a label new or back after it was let go).
  const vid0 = layer?.nextVid ?? 0;
  let labelFrames = 0;
  // Where the GPU places the figures: the units placed on the CPU for the labels (`Engine.allTracksInfo`), a frame.
  const allMs = [];
  let allPeak = null;
  for (let phase = 0; phase < 3; phase++) {
    await glide(phase);
    await times();
    const from = dts.length;
    const gFrom = gpu.length;
    const summed = [];
    const sumLevels = new Set();
    let last = performance.now();
    const start = last;
    while (performance.now() - start < third) {
      pose((performance.now() - start) / third, phase);
      await raf();
      const now = performance.now();
      dts.push(now - last);
      last = now;
      const g = eng.renderer.gpuFrameMs;
      if (typeof g === 'number') gpu.push(g);
      else if (ring) for (; ringAt < ring.n; ringAt++) gpu.push(ring.ms[ringAt % ring.ms.length]);
      const r = eng.renderer.frameRoundTripMs;
      if (typeof r === 'number') rt.push(r);
      if (mode !== 'figures' && eng.live.candidates > 0) drawn.push(eng.live.splats / eng.live.candidates);
      if (labels && layer?.on) {
        const c = layer.counts;
        labelFrames++;
        if (!labelPeak || c.uses > labelPeak.uses) labelPeak = { ...c, atMs: Math.round(now - start), phase };
        const a = eng.allTracksInfo;
        if (a && a.count > 0) {
          allMs.push(a.ms);
          if (!allPeak || a.count > allPeak.count) allPeak = { ...a };
        }
      }
      levels.push(eng.live.heatScale ?? 1);
      // The desktop app's heat from its sums (cells) or from every row, this frame (lines: the line sums).
      const hs = mode === 'lines' ? eng.live.heatLineSums : eng.live.heatSums;
      if (hs) {
        summed.push(hs.drew ? 1 : 0);
        if (hs.drew) sumLevels.add(hs.active);
      }
    }
    const tt = await times();
    const pr = tt?.intervals ?? [];
    presents.push(...pr);
    const d = dts.slice(from);
    phases.push({
      phase: ['orbit', 'pan', 'zoom'][phase],
      p50: qq(d, 0.5),
      p99: qq(d, 0.99),
      max: Math.max(...d),
      gpuP99: qq(gpu.slice(gFrom), 0.99),
      presentP99: qq(pr, 0.99),
      presentMax: pr.length ? Math.max(...pr) : null,
      // The presents' and packets' times, laid on each other in the probe (`lateOf`) and then dropped.
      times: tt ? { intervals: tt.intervals, presentAt: tt.presentAt, transit: tt.transit, steps: tt.steps, shown: tt.shown } : null,
      // The viewport's passes (GPU) and phases (CPU) in this part, p50 / p99 / max / frames (profiling on).
      passes: tt?.passes ?? null,
      // The share of this part's frames whose heat came from the sums, and their levels.
      summed: summed.length ? summed.reduce((a, b) => a + b, 0) / summed.length : null,
      sumLevels: [...sumLevels].sort((a, b) => a - b),
    });
  }
  // The browser's passes over the whole motion: WebGL2 per frame (p50 / p99 / max), WebGPU averaged.
  let pagePasses = null;
  if (passRing && passRing.n > passFrom) {
    const fr = [];
    for (let i = Math.max(passFrom, passRing.n - 1024); i < passRing.n; i++) fr.push(passRing.frames[i % 1024]);
    pagePasses = {};
    for (const l of new Set(fr.flatMap((f) => Object.keys(f)))) {
      const xs = fr.map((f) => f[l] ?? 0);
      pagePasses[l] = { p50: qq(xs, 0.5), p99: qq(xs, 0.99), max: Math.max(...xs) };
    }
  } else if (!globalThis.__heat3dNative && eng.renderer.gpuPassMs) pagePasses = { ...eng.renderer.gpuPassMs };
  eng.timeFrames?.(false);
  const stats1 = eng.renderer.packetStats?.() ?? null;
  let packet = null;
  if (stats0 && stats1 && stats1.packets > stats0.packets) {
    const k = stats1.packets - stats0.packets;
    const bySection = {};
    let total = 0;
    for (const [name, b] of Object.entries(stats1.bytes)) {
      const per = (b - (stats0.bytes[name] ?? 0)) / k;
      total += per;
      if (per > 0) bySection[name] = Math.round(per);
    }
    packet = { packets: k, bytesPerPacket: Math.round(total), bySection };
  }
  const native = { intervals: presents };
  const cpu = [];
  for (let i = n0; w && i < w.n && cpu.length < w.cpu.length; i++) cpu.push(w.cpu[i % w.cpu.length]);
  const per = 1000 / refresh;
  st.patchTimeline({ playing: false });
  const labelsOut =
    labels && layer?.on
      ? {
          last: layer.counts,
          peak: labelPeak,
          looksPerFrame: labelFrames ? ((layer.nextVid ?? 0) - vid0) / labelFrames : null,
          // A few labels' words as given last: what changes when looks are made often.
          sample: [...(layer.texts?.values?.() ?? [])].slice(0, 6).map((t) => t.words),
          allTracks: allPeak ? { units: allPeak.count, exact: allPeak.exact, p50: qq(allMs, 0.5), p99: qq(allMs, 0.99) } : null,
        }
      : null;
  if (labels && replay) replay.setState({ overlayLabels: false });
  return {
    mode,
    labels: labelsOut,
    readyMs,
    phases,
    n: dts.length,
    p50: qq(dts, 0.5),
    p99: qq(dts, 0.99),
    max: Math.max(...dts),
    late15: dts.filter((x) => x > per * 1.5).length / dts.length,
    late25: dts.filter((x) => x > per * 2.5).length / dts.length,
    cpu: { p50: qq(cpu, 0.5), p99: qq(cpu, 0.99), max: cpu.length ? Math.max(...cpu) : null },
    viewportGpu: { p50: qq(gpu, 0.5), p99: qq(gpu, 0.99), max: gpu.length ? Math.max(...gpu) : null },
    roundTrip: { p50: qq(rt, 0.5), p99: qq(rt, 0.99) },
    pagePasses,
    present: native.intervals.length
      ? {
          n: native.intervals.length,
          p50: qq(native.intervals, 0.5),
          p99: qq(native.intervals, 0.99),
          max: Math.max(...native.intervals),
          late15: native.intervals.filter((x) => x > per * 1.5).length / native.intervals.length,
        }
      : null,
    drawnMin: drawn.length ? Math.min(...drawn) : null,
    drawnP50: qq(drawn, 0.5),
    heatScale: { min: Math.min(...levels), p50: qq(levels, 0.5) },
    live: {
      backend: eng.live.backend,
      residentRows: eng.live.residentRows,
      droppedRows: eng.live.droppedRows,
      gpuBytes: eng.live.gpuBytes,
      worldHeat: eng.live.worldHeat?.kind ?? null,
      worldBytes: eng.live.worldBytes ?? null,
      heatList: eng.live.heatList ?? null,
      heatSums: eng.live.heatSums ?? null,
      heatLineSums: eng.live.heatLineSums ?? null,
      candidates: eng.live.candidates,
      splats: eng.live.splats,
    },
    canvas: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, visible: document.visibilityState },
    packet,
    build,
    overlayMem,
    pageColumn: { rows: d.count, px: st.dataset?.px?.length ?? 0, handle: d.native?.handle ?? null },
  };
}

/** The browser's GPU passes (WebGL2: p99 a pass; WebGPU: averaged ms), for the console line. */
const passNote = (r) =>
  r.pagePasses
    ? ` | passes ${Object.entries(r.pagePasses)
        .map(([k, v]) => `${k} ${typeof v === 'number' ? v.toFixed(2) : `p99 ${v.p99.toFixed(2)}`}`)
        .join(', ')}`
    : '';

/** A frame packet's bytes, and its three largest sections, for the console line. */
const packetNote = (r) =>
  r.packet
    ? ` | packet ${(r.packet.bytesPerPacket / 1024).toFixed(1)} kB (${Object.entries(r.packet.bySection)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([k, v]) => `${k} ${(v / 1024).toFixed(1)}`)
        .join(', ')})`
    : '';
/** The figure overlay's build: how long, and the page's longest task meanwhile. */
const buildNote = (r) => (r.build ? ` | ${r.build.overlay ? '' : 'NO OVERLAY (one match), '}build ${f1(r.build.ms / 1000)} s, longest task ${f1(r.build.longestTaskMs)} ms (${r.build.longTasks} over 50 ms), progress ${r.build.progressSeen ? 'shown' : 'NOT shown'}${r.build.core ? ` (core: ${r.build.core.parts} parts ${f1(r.build.core.bytes / 2 ** 20)} MB, sending ${f1(r.build.core.sendMs / 1000)} s = upload ${f1(r.build.core.uploadMs / 1000)} + take ${f1(r.build.core.takeMs / 1000)} + append ${f1(r.build.core.appendMs / 1000)}, finish ${f1(r.build.core.finishMs / 1000)} s)` : ''}` : '');

/** The figure overlay's page memory: its dataset's arrays and the GPU tracks' store, bytes per overlay row. */
const overlayMemNote = (r) =>
  r.overlayMem
    ? ` | overlay ${f1(r.overlayMem.perRow)} B/row on the page (dataset ${f1(r.overlayMem.datasetBytes / r.overlayMem.rows)}, store ${f1(r.overlayMem.storeBytes / r.overlayMem.rows)}; ${r.overlayMem.core ? `core holds ${r.overlayMem.rows} rows, page ${r.overlayMem.pageRows}${r.overlayMem.tolerance != null ? ` by the keys within ${r.overlayMem.tolerance} m` : ''}` : 'page-built'}, ${r.overlayMem.figures} figures)`
    : '';

/** The units' labels (`--labels`): how many the viewport placed at most, kept visuals, labels that waited for a later frame. */
const labelsNote = (r) =>
  r.labels
    ? ` | labels ${r.labels.peak?.uses ?? 0} (${r.labels.last.kept} kept, ${r.labels.peak?.waited ?? 0} waited, ${r.labels.last.texts} given${r.labels.looksPerFrame != null ? `, ${f2(r.labels.looksPerFrame)} looks made a frame` : ''})` +
      (r.labels.allTracks ? `, ${r.labels.allTracks.units} units placed on the CPU for them (${r.labels.allTracks.exact} exactly) p50 ${f2(r.labels.allTracks.p50)} p99 ${f2(r.labels.allTracks.p99)} ms` : '')
    : '';

const MAPPING = {
  x: 'x',
  y: 'y',
  z: 'z',
  time: 'time',
  personId: 'player',
  teamId: 'team',
  extra: [],
  onDemand: [],
  extraNumeric: {},
  axes: { up: 'z', flipX: false, flipY: false, flipZ: false, scale: 1 },
};

/**
 * The app's DevTools connection without the Network domain. The page sends the viewport its frames over a WebSocket,
 * and with the Network domain on, DevTools sends every frame to the probe again (base64, in JSON): with the figures
 * on 20 million rows that was 1.1 MB a frame, about 100 MB a second, and the browser dropped the probe's connection
 * after half a minute ("Target page, context or browser has been closed") while the app ran on. The probe needs no
 * network events: `Network.enable` is answered here and never sent.
 */
async function quietCdp(port) {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise((ok, fail) => ((ws.onopen = ok), (ws.onerror = fail)));
  const t = {
    send(m) {
      if (m.method === 'Network.enable' || m.method === 'Network.disable') {
        queueMicrotask(() => t.onmessage?.({ id: m.id, ...(m.sessionId ? { sessionId: m.sessionId } : {}), result: {} }));
        return;
      }
      ws.send(JSON.stringify(m));
    },
    close: () => ws.close(),
  };
  ws.onmessage = (e) => t.onmessage?.(JSON.parse(e.data));
  ws.onclose = () => t.onclose?.();
  return t;
}

async function openApp() {
  // A fresh profile each load: nothing of the last run (its workspace, an unclean exit's report) comes back.
  const out = join(DIR, 'app-data');
  rmSync(out, { recursive: true, force: true });
  const app = spawn(EXE, [], {
    env: {
      ...ownAppEnv(out),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${PORT}${BROWSER_ARGS ? ` ${BROWSER_ARGS}` : ''}`,
      HEAT3D_HIDDEN_WINDOW: '1',
      // Each pass's GPU time and each CPU phase, read with the present times (`viewport_times` "passes").
      ...(PASSES ? { HEAT3D_VIEWPORT_PROFILE: '1' } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  app.stdout.on('data', (d) => (log += d));
  app.stderr.on('data', (d) => (log += d));
  const { chromium } = await import('playwright');
  let browser;
  for (const until = Date.now() + 120_000; !browser && Date.now() < until;) {
    try {
      browser = await chromium.connectOverCDP(await quietCdp(PORT));
    } catch {
      await sleep(200);
    }
  }
  if (!browser) throw new Error(`no DevTools port: ${log.slice(-2000)}`);
  let page;
  for (let i = 0; i < 300 && !page; i++) {
    page = browser
      .contexts()
      .flatMap((c) => c.pages())
      .find((p) => /tauri\.localhost|127\.0\.0\.1/.test(p.url()));
    if (!page) await sleep(100);
  }
  await page.waitForFunction(() => !!globalThis.__heat3dNative && !!globalThis.__3dheat_engine, null, {
    timeout: 90_000,
  });
  const shown = HIDDEN ? 'hidden' : showWithoutFocus(app.pid);
  return {
    page,
    browser,
    pid: app.pid,
    close: async () => (await browser.close().catch(() => {}), app.kill(), await sleep(3000)),
    shown,
    /** What the app wrote to stdout and stderr (the viewport's and the core's notes, a panic). */
    log: () => log,
    exited: () => app.exitCode,
  };
}

async function openBrowser() {
  const { chromium } = await import('playwright');
  const backend = TARGET;
  const browser = await chromium.launch({
    channel: 'chromium',
    args: [
      '--enable-unsafe-webgpu',
      '--ignore-gpu-blocklist',
      '--enable-gpu',
      ...(backend === 'webgl2' ? ['--use-angle=d3d11'] : []),
      '--renderer-process-limit=2',
      '--num-raster-threads=2',
      '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND',
    ],
  });
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.goto(`${URL}${URL.includes('?') ? '&' : '?'}backend=${backend}${backend === 'webgpu' ? '&gpuprof' : ''}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine) && Boolean(globalThis.__3dheat), null, {
    timeout: 120_000,
  });
  return { page, pid: null, close: async () => browser.close().catch(() => {}), shown: 'headless' };
}

async function load(page, files) {
  await page.evaluate(() => {
    const i = document.createElement('input');
    i.type = 'file';
    i.multiple = true;
    i.id = '__cap_files';
    i.style.display = 'none';
    document.body.appendChild(i);
  });
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#__cap_files' });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files });
  await cdp.detach().catch(() => {});
  return page.evaluate(async (m) => {
    const t0 = performance.now();
    const files = [...document.getElementById('__cap_files').files];
    try {
      let rows;
      if (globalThis.__heat3dNative) {
        rows = (await globalThis.__heat3dNative.loadFiles(files, 1, m, true)).rows;
      } else {
        // The browser: as the Source panel loads, under the RAM budget the page chose.
        const { loader } = await import('/src/data/loader.ts');
        const { emptyColumnMapping } = await import('/src/state/types.ts');
        const st = globalThis.__3dheat.useStore.getState();
        const size = await loader.measure(files);
        const ds = await loader.ingest(
          files,
          { ...emptyColumnMapping(), ...m },
          [],
          'capacity',
          1,
          size.rows,
          undefined,
          { ram: st.budgets.ram },
        );
        st.setDataset(ds);
        rows = ds.count;
      }
      const eng = globalThis.__3dheat_engine;
      const until = performance.now() + 1_200_000;
      await new Promise((r) => setTimeout(r, 200));
      while (
        performance.now() < until &&
        (eng.live.residentRows + eng.live.droppedRows < rows || eng.renderer.dataPending)
      )
        await new Promise((r) => setTimeout(r, 50));
      const ds = (
        globalThis.__heat3dNative ? await globalThis.__heat3dNative.store() : globalThis.__3dheat.useStore
      ).getState().dataset;
      // The page's copy of the rows: a column given back while still shown reads as empty (and draws nothing).
      const page = {
        rows: ds.count,
        px: ds.px.length,
        handle: ds.native?.handle ?? null,
        pageStep: ds.native?.pageStep ?? null,
        shared: ds.native?.shared ?? null,
      };
      return {
        ok: true,
        rows,
        loadMs: performance.now() - t0,
        resident: eng.live.residentRows,
        dropped: eng.live.droppedRows,
        gpuBytes: eng.live.gpuBytes,
        backend: eng.live.backend,
        gpuName: eng.live.gpuName,
        page,
      };
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e), loadMs: performance.now() - t0 };
    }
  }, MAPPING);
}

const GC_CATEGORIES = ['disabled-by-default-v8.gc', 'v8', 'blink_gc', 'devtools.timeline'];

/** Stops the GC trace, writes it as `<name>.gc.json` and prints the collections on the page's main thread by kind
 *  and reason (what starts them: an allocation, the memory reducer, external memory, Blink's own heap). */
async function gcOut(browser, name) {
  const buf = await browser.stopTracing();
  writeFileSync(join(OUT, `${name}.gc.json`), buf);
  const ev = JSON.parse(buf.toString('utf8')).traceEvents ?? [];
  const main = new Set(ev.filter((e) => e.name === 'thread_name' && e.args?.name === 'CrRendererMain').map((e) => `${e.pid}:${e.tid}`));
  // A loop, not Math.max(...): a trace holds millions of events (the spread overflowed the stack).
  let lo = Infinity;
  let hi = -Infinity;
  for (const e of ev) if (e.ts > 0) (lo = Math.min(lo, e.ts)), (hi = Math.max(hi, e.ts));
  const secs = hi > lo ? (hi - lo) / 1e6 : 0;
  const by = new Map();
  for (const e of ev) {
    if (e.ph !== 'X' || !main.has(`${e.pid}:${e.tid}`) || !/GC|gc|Scavenge|Mark|Sweep|Compact|Oilpan/.test(e.name)) continue;
    const why = e.args?.reason ?? e.args?.data?.reason ?? e.args?.type ?? e.args?.data?.type ?? e.args?.priority ?? '';
    const k = `${e.name}${why !== '' ? ` (${why})` : ''}`;
    const o = by.get(k) ?? { n: 0, ms: 0 };
    o.n++;
    o.ms += (e.dur ?? 0) / 1000;
    by.set(k, o);
  }
  console.log(`  gc trace ${name}: ${secs.toFixed(1)} s, page main thread`);
  for (const [k, o] of [...by].sort((a, b) => b[1].ms - a[1].ms).slice(0, 14)) console.log(`    ${o.ms.toFixed(0).padStart(6)} ms ${String(o.n).padStart(5)} x  ${k}`);
}

/** Stops the page's CPU profile, writes it as `<name>.cpuprofile` and prints its heaviest functions by self time. */
async function profileOut(cdp, name) {
  const { profile } = await cdp.send('Profiler.stop');
  await cdp.detach().catch(() => {});
  writeFileSync(join(OUT, `${name}.cpuprofile`), JSON.stringify(profile));
  const dt = new Map();
  const { samples, timeDeltas } = profile;
  for (let i = 0; i < samples.length; i++) dt.set(samples[i], (dt.get(samples[i]) ?? 0) + (timeDeltas[i] ?? 0));
  const self = new Map();
  let total = 0;
  for (const n of profile.nodes) {
    const us = dt.get(n.id) ?? 0;
    total += us;
    const f = n.callFrame;
    const key = `${f.functionName || '(anonymous)'} ${f.url.replace(/^.*\/(src|node_modules)\//, '$1/')}:${f.lineNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + us);
  }
  const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 15);
  console.log(`  cpu profile ${name}: ${(total / 1e6).toFixed(1)} s sampled`);
  for (const [k, us] of top) console.log(`    ${((100 * us) / Math.max(1, total)).toFixed(1).padStart(5)} %  ${k}`);
  // The page's long tasks: runs of samples without an idle one between, over 40 ms, and what took their time.
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const keyOf = (n) => `${n.callFrame.functionName || '(anonymous)'} ${n.callFrame.url.replace(/^.*\/(src|node_modules|assets)\//, '$1/')}:${n.callFrame.lineNumber + 1}`;
  const runs = [];
  let run = null;
  for (let i = 0; i < samples.length; i++) {
    const n = byId.get(samples[i]);
    const idle = !n || n.callFrame.functionName === '(idle)' || n.callFrame.functionName === '(program)';
    const us = timeDeltas[i + 1] ?? 0;
    if (idle) {
      if (run && run.us > 40_000) runs.push(run);
      run = null;
      continue;
    }
    run ??= { us: 0, self: new Map() };
    run.us += us;
    const k = keyOf(n);
    run.self.set(k, (run.self.get(k) ?? 0) + us);
  }
  if (run && run.us > 40_000) runs.push(run);
  runs.sort((a, b) => b.us - a.us);
  for (const r of runs.slice(0, 3)) {
    const parts = [...r.self].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, us]) => `${k} ${(us / 1000).toFixed(0)} ms`);
    console.log(`    long task ${(r.us / 1000).toFixed(0)} ms: ${parts.join('; ')}`);
  }
}

const CSV = join(OUT, 'capacity.csv');
const HEAD =
  'when,target,map,rows_asked,rows_loaded,rows_gpu,rows_dropped,mode,ready_s,frames,p50_ms,p99_ms,max_ms,late_1.5_pct,late_2.5_pct,cpu_p99_ms,vp_gpu_p50_ms,vp_gpu_p99_ms,present_p50_ms,present_p99_ms,present_max_ms,drawn_min,heat_scale_min,gpu_util_p50,gpu_mem_max_mb,app_gb,page_gb,free_gb,fps60,fps30,work60,work30,canvas,limiter60,limiter30,zoom60,zoom30,shown_p99_ms,shown_max_ms,shown_repeats,shown_refreshes';
if (!existsSync(CSV)) writeFileSync(CSV, `${HEAD}\n`);
const f1 = (v) => (v === null || v === undefined || !Number.isFinite(v) ? '' : v.toFixed(1));
const f2 = (v) => (v === null || v === undefined || !Number.isFinite(v) ? '' : v.toFixed(2));
const gb = (b) => (b ? (b / 2 ** 30).toFixed(2) : '');

/**
 * The primary display (where the app's window is put, at 0,0): its size and refresh rate. At more than 60 Hz the
 * frame times say less than the presents and the viewport's GPU time (a frame is a refresh, not a 60th of a second).
 */
function primaryDisplay() {
  try {
    const out = ps(`Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class PD { [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Ansi)] public struct DM { [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string dmDeviceName; public short dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra; public int dmFields; public int dmPositionX, dmPositionY, dmDisplayOrientation, dmDisplayFixedOutput; public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate; [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string dmFormName; public short dmLogPixels; public int dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency; } [DllImport("user32.dll", CharSet=CharSet.Ansi)] public static extern bool EnumDisplaySettings(string dev, int mode, ref DM dm); }'; $m = New-Object PD+DM; $m.dmSize = [Runtime.InteropServices.Marshal]::SizeOf($m); Add-Type -AssemblyName System.Windows.Forms; [void][PD]::EnumDisplaySettings([System.Windows.Forms.Screen]::PrimaryScreen.DeviceName, -1, [ref]$m); "$($m.dmPelsWidth) $($m.dmPelsHeight) $($m.dmDisplayFrequency)"`);
    const [w, h, hz] = out.trim().split(/\s+/).map(Number);
    return { w, h, hz };
  } catch {
    return null;
  }
}

/** What the run is doing, for the memory timeline. */
let label = 'start';

/** The card's memory by buffer, the core's by column (the viewport's `times`) and the bytes of the page's copy. */
async function heldNow(page) {
  return page
    .evaluate(async () => {
      const eng = globalThis.__3dheat_engine;
      const t = eng.renderer.times
        ? await Promise.race([eng.renderer.times(), new Promise((r) => setTimeout(() => r(null), 5000))])
        : null;
      const st = (globalThis.__heat3dNative ? await globalThis.__heat3dNative.store() : globalThis.__3dheat.useStore).getState();
      const d = st.dataset;
      // Every typed array the page's dataset holds (its columns, shared with the core or its own copy).
      const pageArrays = {};
      for (const [k, v] of Object.entries(d ?? {})) if (ArrayBuffer.isView(v) && v.byteLength > 0) pageArrays[k] = v.byteLength;
      return { vram: t?.vram ?? null, core: t?.core ?? null, pageArrays, pageRows: d?.count ?? 0 };
    })
    .catch((e) => ({ error: String(e?.message ?? e).slice(0, 300) }));
}

/** One load of `rows`, every mode of `modes` measured on it; null when there was not memory to start it. */
async function runLoad(rows, modes) {
  guard('before the load');
  const display = primaryDisplay();
  const free = Number(ps("(Get-Counter '\\Memory\\Available MBytes').CounterSamples.CookedValue").trim()) * 2 ** 20;
  if (free < MIN_FREE) {
    console.log(`${rows / 1e6}M: not started, ${(free / 2 ** 30).toFixed(1)} GB free`);
    return null;
  }
  const files = await filesFor(MAP, rows);
  const t0 = Date.now();
  const s = TARGET === 'app' ? await openApp() : await openBrowser();
  const result = {
    display,
    when: new Date().toISOString(),
    target: TARGET,
    map: MAP,
    rows,
    files: files.length,
    size: [W, H],
    shown: s.shown,
    refreshHz: REFRESH,
    asked: modes,
    modes: [],
  };
  // The card's size, for the limiter's "card memory full".
  try {
    result.gpuTotalMb = Number(execFileSync('nvidia-smi', ['--query-gpu=memory.total', '--format=csv,noheader,nounits'], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/)[0]);
  } catch {}
  let aborted = null;
  let peakApp = 0;
  let peakPage = 0;
  let minFree = Infinity;
  let busy = false;
  // The app's and the page's private bytes and the free memory each second, with what the run was doing.
  const timeline = [];
  const tl0 = Date.now();
  label = 'start';
  const watch = setInterval(async () => {
    if (busy || (!MEM_EVERY && label !== 'load')) return;
    busy = true;
    const m = await memory(s.pid);
    busy = false;
    if (!m) return;
    timeline.push([(Date.now() - tl0) / 1000, m.app, m.page, m.free, label]);
    peakApp = Math.max(peakApp, m.app);
    peakPage = Math.max(peakPage, m.page);
    minFree = Math.min(minFree, m.free);
    if (m.free < MIN_FREE && !aborted) {
      aborted = `free memory under ${MIN_FREE / 2 ** 30} GB`;
      s.close();
    }
  }, 1000 * (MEM_EVERY || 1));
  try {
    const errors = (result.errors = []);
    s.page.on('console', (m) => m.type() === 'error' && errors.length < 10 && errors.push(m.text().slice(0, 300)));
    s.page.on('crash', () => (aborted = 'page crashed'));
    // How a page went away, when it did: the page closed, the DevTools connection lost, the last words in its console.
    const t0 = Date.now();
    const last = [];
    s.page.on('console', (m) => (last.push(`${((Date.now() - t0) / 1000).toFixed(1)} ${m.type()}: ${m.text().slice(0, 200)}`), last.length > 30 && last.shift()));
    s.page.on('close', () => (result.gone ??= []).push(`${((Date.now() - t0) / 1000).toFixed(1)} s: page closed`));
    s.page.context().browser()?.on('disconnected', () => (result.gone ??= []).push(`${((Date.now() - t0) / 1000).toFixed(1)} s: DevTools connection lost`));
    result.lastConsole = last;
    label = 'load';
    result.load = await load(s.page, files);
    // What holds the memory once loaded: the card by buffer, the core by column, the page's copy.
    label = 'loaded';
    result.held = await heldNow(s.page);
    // Once loaded, settled: what the load keeps (the timeline's peak is the build's).
    await sleep(3000);
    const settled = await memory(s.pid);
    if (settled) timeline.push([(Date.now() - tl0) / 1000, settled.app, settled.page, settled.free, 'loaded']);
    // The most the app held (commit) until loaded, as Windows counts it: the build's peak, sampled or not.
    result.memory = { ...(result.memory ?? {}), loadPeak: settled?.appPeak ?? null, loaded: settled?.app ?? null };
    console.log(
      `${TARGET} ${MAP} ${rows / 1e6}M${display ? ` (display ${display.w}x${display.h} at ${display.hz} Hz)` : ''}: ${result.load.ok ? `loaded ${result.load.rows} rows in ${(result.load.loadMs / 1000).toFixed(1)} s, GPU ${result.load.resident} dropped ${result.load.dropped} (${result.load.backend}, ${result.load.gpuName})` : `FAILED ${result.load.error}`}`,
    );
    if (result.load.ok) {
      for (const mode of modes) {
        guard(`before ${mode}`);
        if (aborted) break;
        label = mode;
        let got;
        const cdp = CPU_PROFILE ? await s.page.context().newCDPSession(s.page) : null;
        const gcTrace = GC_TRACE && s.browser ? await s.browser.startTracing(s.page, { categories: GC_CATEGORIES }).then(() => true, () => false) : false;
        if (cdp) {
          await cdp.send('Profiler.enable');
          await cdp.send('Profiler.setSamplingInterval', { interval: 250 });
          await cdp.send('Profiler.start');
        }
        try {
          got = await withGpuSamples(() =>
            Promise.race([
              s.page.evaluate(measure, [mode, SECONDS, REFRESH, BUILD_WAIT_S * 1000, LABELS, GPU_TRACKS, OVERLAY_CORE]),
              sleep((SECONDS + 420) * 1000).then(() => Promise.reject(new Error(`no answer from the page`))),
            ]),
          );
        } catch (e) {
          let why = String(e?.message ?? e).slice(0, 500);
          // The page's workers then (a figure overlay waiting for its worker): which are there.
          try {
            const ws = [];
            for (const w of s.page.workers()) {
              const alive = await Promise.race([w.evaluate(() => 'answers').catch((x) => `error ${String(x).slice(0, 80)}`), sleep(3000).then(() => 'busy')]);
              ws.push(`${w.url().split('/').pop()} ${alive}`);
            }
            why += ` | workers: ${ws.join(', ') || 'none'}`;
          } catch {}
          result.modes.push({ mode, error: why });
          failures++;
          console.log(`  ${mode.padEnd(10)} FAILED ${why}`);
          if (aborted || /crash|closed|Target/.test(why)) break;
          continue;
        } finally {
          if (cdp) await profileOut(cdp, `${TARGET}-${MAP}-${rows / 1e6}M-${mode}`).catch(() => {});
          if (gcTrace) await gcOut(s.browser, `${TARGET}-${MAP}-${rows / 1e6}M-${mode}`).catch((e) => console.log(`  gc trace: ${e?.message ?? e}`));
        }
        const { r, gpu } = got;
        // The page's columns given back while shown: nothing is drawn, so the frames say nothing of the rows.
        if (r.pageColumn.rows > 0 && r.pageColumn.px === 0) {
          result.modes.push({
            mode,
            error: "the page's columns were released while shown: nothing drawn",
            live: r.live,
          });
          failures++;
          console.log(`  ${mode.padEnd(10)} DREW NOTHING: the page's columns were released while shown`);
          continue;
        }
        // A heat mode that drew no row of a load the GPU holds (after the figure overlay emptied the data).
        if (/^(heat3d|heat2d|teams|difference|lines)$/.test(mode) && r.live.residentRows > 0 && !(r.drawnP50 > 0)) {
          result.modes.push({ mode, error: 'drew no row', live: r.live });
          failures++;
          console.log(`  ${mode.padEnd(10)} DREW NOTHING: no row of ${r.live.residentRows} on the GPU`);
          continue;
        }
        r.gpuUtilP50 = q(
          gpu.map((g) => g[0]),
          0.5,
        );
        r.gpuMemMaxMb = gpu.length ? Math.max(...gpu.map((g) => g[1])) : null;
        const m = await memory(s.pid);
        r.memory = m;
        const per = 1000 / REFRESH;
        // Each late present laid on its packet's way (page clock, page work, transit, the viewport); the raw times
        // kept only with `--keep-times`.
        for (const ph of r.phases) {
          ph.late = ph.times ? lateOf(ph.times, per) : null;
          // What the screen showed (DX12): time between pictures shown, repeats, pictures never shown.
          ph.shown = ph.times ? shownOf(ph.times.shown, per) : null;
          if (!KEEP_TIMES) delete ph.times;
        }
        const work = Math.max(r.cpu?.p99 ?? 0, r.viewportGpu?.p99 ?? 0);
        // What reaches the screen: the page's frames and, in the app, the viewport's presents, the worse of the two.
        // The screen's own statistics where the viewport has them (DX12, `seenOf`), over the whole path.
        r.shown = shownAll(r.phases);
        const seen = seenOf(r);
        // Judged as the benchmark's page has it: 60 and 30 fps with the whole map in view (orbit, pan), close zoom
        // apart; `all60` / `all30` over the whole path.
        r.all60 = seen <= 1000 / 60 + 2.5;
        r.all30 = seen <= 1000 / 30 + 2.5;
        r.fps60 = heldAt(partOf(r, 'view'), 60);
        r.fps30 = heldAt(partOf(r, 'view'), 30);
        r.zoom60 = heldAt(partOf(r, 'zoom'), 60);
        r.zoom30 = heldAt(partOf(r, 'zoom'), 30);
        r.work60 = work <= 1000 / 60;
        r.work30 = work <= 1000 / 30;
        result.modes.push(r);
        appendFileSync(
          CSV,
          [
            result.when,
            TARGET,
            MAP,
            rows,
            result.load.rows,
            r.live.residentRows,
            r.live.droppedRows,
            mode,
            f1(r.readyMs / 1000),
            r.n,
            f1(r.p50),
            f1(r.p99),
            f1(r.max),
            f1(100 * r.late15),
            f1(100 * r.late25),
            f1(r.cpu?.p99),
            f1(r.viewportGpu?.p50),
            f1(r.viewportGpu?.p99),
            f1(r.present?.p50),
            f1(r.present?.p99),
            f1(r.present?.max),
            r.drawnMin === null ? '' : r.drawnMin.toFixed(3),
            r.heatScale.min?.toFixed(3) ?? '',
            f1(r.gpuUtilP50),
            r.gpuMemMaxMb ?? '',
            gb(m?.app),
            gb(m?.page),
            gb(m?.free),
            r.fps60 ? 1 : 0,
            r.fps30 ? 1 : 0,
            r.work60 ? 1 : 0,
            r.work30 ? 1 : 0,
            `${r.canvas.w}x${r.canvas.h}@${r.canvas.dpr}`,
            `"${limiterOf(result, partOf(r, 'view'), 60).kind}"`,
            `"${limiterOf(result, partOf(r, 'view'), 30).kind}"`,
            r.zoom60 ? 1 : 0,
            r.zoom30 ? 1 : 0,
            f1(r.shown?.p99),
            f1(r.shown?.max),
            r.shown?.repeats ?? '',
            r.shown?.refreshes ?? '',
          ].join(',') + '\n',
        );
        console.log(
          `  ${mode.padEnd(10)} ready ${f1(r.readyMs / 1000)} s | frames p50 ${f1(r.p50)} p99 ${f1(r.p99)} max ${f1(r.max)} ms, late ${f1(100 * r.late15)} % | cpu p99 ${f1(r.cpu?.p99)} | vp GPU p50 ${f1(r.viewportGpu?.p50)} p99 ${f1(r.viewportGpu?.p99)} | presents p99 ${f1(r.present?.p99)} max ${f1(r.present?.max)}${r.shown ? `, screen p99 ${f1(r.shown.p99)} max ${f1(r.shown.max)} (${r.shown.repeats}/${r.shown.refreshes} repeats)` : ''} | drawn ${r.drawnMin?.toFixed(3) ?? '-'} | ${r.phases.map((p) => `${p.phase} ${f1(p.p99)}/${f1(p.presentP99)}${p.summed != null ? ` sums ${Math.round(100 * p.summed)}%` : ''}`).join(' ')} | GPU ${f1(r.gpuUtilP50)} % ${r.gpuMemMaxMb} MB${packetNote(r)}${buildNote(r)}${overlayMemNote(r)}${labelsNote(r)}${passNote(r)} | ${r.fps60 ? '60' : r.fps30 ? '30' : '<30'} fps (work ${r.work60 ? '60' : r.work30 ? '30' : '<30'})`,
        );
        r.limiter60 = limiterOf(result, partOf(r, 'view'), 60);
        r.limiter30 = limiterOf(result, partOf(r, 'view'), 30);
        r.limiterZoom30 = limiterOf(result, partOf(r, 'zoom'), 30);
        console.log(`             limiter 60: ${r.limiter60.kind}: ${r.limiter60.text}`);
        const lates = r.phases.filter((p) => p.late?.late).map((p) => `${p.phase} ${p.late.late} (${Object.entries(p.late.by).map(([k, v]) => `${k} ${v}`).join(', ')})`);
        if (lates.length) console.log(`             late presents: ${lates.join('; ')}`);
        const shown = r.phases.filter((p) => p.shown).map((p) => `${p.phase} p99 ${f1(p.shown.p99)} max ${f1(p.shown.max)} repeats ${p.shown.repeats}/${p.shown.refreshes} unshown ${p.shown.dropped}`);
        if (shown.length) console.log(`             shown: ${shown.join('; ')}`);
      }
    }
    result.errors = errors;
  } catch (e) {
    result.error = String(e?.message ?? e).slice(0, 2000);
    console.log(`  ERROR ${result.error}`);
  } finally {
    clearInterval(watch);
    result.aborted = aborted;
    result.memory = { ...(result.memory ?? {}), peakApp, peakPage, minFree, freeBefore: free, timeline };
    result.wallS = (Date.now() - t0) / 1000;
    if (s.log) {
      result.appExit = s.exited();
      // The app's own reports of the run (a renderer that ended, a freeze, a panic): kept beside the results.
      const reports = join(DIR, 'app-data', 'data', 'crash-reports');
      try {
        result.crashReports = readdirSync(reports).map((f) => JSON.parse(readFileSync(join(reports, f), 'utf8')));
      } catch {}
      writeFileSync(join(OUT, `${TARGET}-${MAP}-${rows / 1e6}M-${result.when.replace(/[:.]/g, '-')}.log`), s.log());
      // No frame's GPU work, pass or submit past the hang limit, and the device never lost (`hangOf`).
      result.hang = hangOf(s.log(), MAX_FRAME_MS);
      if (result.hang.over) {
        hangs++;
        console.log(`  HANG ${result.hang.text}`);
      }
    }
    writeFileSync(
      join(OUT, `${TARGET}-${MAP}-${rows / 1e6}M-${result.when.replace(/[:.]/g, '-')}.json`),
      JSON.stringify(result, null, 1),
    );
    await s.close();
  }
  if (aborted) console.log(`  aborted: ${aborted}`);
  return result;
}

// ---- what limited each number

/** Loads between each mode's last pass and first miss at `BISECT` fps, until within 15 % (or `BISECT_ROUNDS`). */
async function bisect(results) {
  for (let round = 0; round < BISECT_ROUNDS; round++) {
    const want = new Map();
    for (const mode of MODES) {
      const done = results.filter(Boolean).sort((x, y) => x.rows - y.rows);
      const pass = done.filter((x) => held(x, mode, BISECT)).map((x) => x.rows);
      const lo = pass.length ? Math.max(...pass) : null;
      const fail = done.filter((x) => x.rows > (lo ?? 0) && !held(x, mode, BISECT)).map((x) => x.rows);
      const hi = fail.length ? Math.min(...fail) : null;
      if (lo === null || hi === null || hi / lo <= 1.15) continue;
      const mid = midway(lo, hi);
      if (mid) want.set(mid, [...(want.get(mid) ?? []), mode]);
    }
    if (!want.size) return;
    for (const [rows, modes] of [...want].sort((a, b) => a[0] - b[0])) {
      console.log(`bisect ${BISECT} fps, round ${round + 1}: ${rows / 1e6}M for ${modes.join(',')}`);
      results.push(await runLoad(rows, modes));
    }
  }
}

/** Per map and mode: the largest load that held 60 and 30 fps and what stopped the next one, as `limiters.md` / `.json`. */
function writeLimiters(all) {
  const rows = [];
  const modes = [...new Set(all.flatMap((x) => (x.modes ?? []).map((m) => m.mode)).concat(all.flatMap((x) => x.asked ?? [])))];
  for (const mode of modes) {
    const loads = all.filter((x) => (x.asked ?? []).includes(mode)).sort((a, b) => a.rows - b.rows);
    if (!loads.length) continue;
    const line = { map: loads[0].map, target: loads[0].target, mode };
    for (const [key, fps, part] of [['60', 60, 'view'], ['30', 30, 'view'], ['Zoom60', 60, 'zoom'], ['Zoom30', 30, 'zoom']]) {
      const ok = loads.filter((x) => held(x, mode, fps, part)).map((x) => x.rows);
      const best = ok.length ? Math.max(...ok) : null;
      const next = loads.find((x) => x.rows > (best ?? 0) && !held(x, mode, fps, part));
      line[`best${key}`] = best;
      line[`next${key}`] = next ? next.rows : null;
      const r = next?.modes?.find((m) => m.mode === mode);
      line[`limiter${key}`] = next ? limiterOf(next, r && partOf(r, part), fps) : { kind: 'untested', text: 'held at every load measured' };
    }
    rows.push(line);
  }
  // Memory a row at each load: the app's peak and once loaded, the core's columns, the card's rows, the page's copy.
  const mem = all.map((x) => {
    const loaded = x.memory?.timeline?.filter((t) => t[4] === 'loaded').at(-1);
    const vr = x.held?.vram?.buffers ?? {};
    const rowsVram = Object.entries(vr).filter(([k]) => /^chunk /.test(k)).reduce((a, [, v]) => a + v[0], 0);
    const pageBytes = Object.values(x.held?.pageArrays ?? {}).reduce((a, b) => a + b, 0);
    const shared = Object.entries(x.held?.core?.parts ?? {}).filter(([, v]) => v[1]).reduce((a, [, v]) => a + v[0], 0);
    return {
      rows: x.rows,
      freeBeforeGb: x.memory?.freeBefore ? x.memory.freeBefore / 2 ** 30 : null,
      // RAM the load took of the machine (free before less the least free): private bytes also count card memory.
      ramPerRow: x.memory?.freeBefore && Number.isFinite(x.memory?.minFree) ? (x.memory.freeBefore - x.memory.minFree) / x.rows : null,
      appPeakPerRow: x.memory?.peakApp ? x.memory.peakApp / x.rows : null,
      appLoadedPerRow: loaded ? loaded[1] / x.rows : null,
      // The app's commit peak until loaded (the build, the upload's card memory counted too).
      loadPeakPerRow: x.memory?.loadPeak ? x.memory.loadPeak / x.rows : null,
      corePerRow: x.held?.core ? x.held.core.held / x.rows : null,
      coreSharedPerRow: x.held?.core ? shared / x.rows : null,
      pagePerRow: pageBytes / x.rows,
      vramRowsPerRow: rowsVram / x.rows,
      vramAllocatedPerRow: x.held?.vram ? x.held.vram.allocated / x.rows : null,
      vramTop: Object.entries(vr).slice(0, 8).map(([k, v]) => `${k} ${(v[0] / 2 ** 20).toFixed(0)} MB`),
    };
  });
  writeFileSync(join(OUT, 'limiters.json'), JSON.stringify({ when: new Date().toISOString(), refresh: REFRESH, rows, mem }, null, 1));
  const M = (v) => (v === null ? 'none' : `${v / 1e6}M`);
  const B = (v) => (v === null || v === undefined ? '-' : v.toFixed(1));
  const md = [
    `Display ${REFRESH} Hz. Best = the largest load that held the mark (60 and 30 fps: the whole map in view; close zoom apart); limiter = what stopped the next load measured.`,
    '',
    '| target | map | mode | 60 fps | limiter at the next load (60) | 30 fps | limiter at the next load (30) | close zoom 60 / 30 | limiter at the next load (zoom 30) |',
    '|---|---|---|---|---|---|---|---|---|',
    ...rows.map(
      (l) =>
        `| ${l.target} | ${l.map} | ${l.mode} | ${M(l.best60)} | ${l.next60 ? `${M(l.next60)}: ` : ''}${l.limiter60.kind}: ${l.limiter60.text} | ${M(l.best30)} | ${l.next30 ? `${M(l.next30)}: ` : ''}${l.limiter30.kind}: ${l.limiter30.text} | ${M(l.bestZoom60)} / ${M(l.bestZoom30)} | ${l.nextZoom30 ? `${M(l.nextZoom30)}: ` : ''}${l.limiterZoom30.kind}: ${l.limiterZoom30.text} |`,
    ),
    '',
    'Bytes a row: RAM the load took of the machine (free before), app private bytes peak / once loaded (these include card memory), core columns (shared with the page), page copy, card: rows / all allocated:',
    '',
    ...mem.map((m) => `- ${m.rows / 1e6}M: RAM ${B(m.ramPerRow)} (${B(m.freeBeforeGb)} GB free), app ${B(m.appPeakPerRow)} / ${B(m.appLoadedPerRow)} (load peak ${B(m.loadPeakPerRow)}), core ${B(m.corePerRow)} (${B(m.coreSharedPerRow)} shared), page ${B(m.pagePerRow)}, card ${B(m.vramRowsPerRow)} / ${B(m.vramAllocatedPerRow)}; ${m.vramTop.join(', ')}`),
  ].join('\n');
  writeFileSync(join(OUT, 'limiters.md'), `${md}\n`);
  console.log(md);
}

const results = [];
for (const rows of ROWS) results.push(await runLoad(rows, MODES));
if (BISECT) await bisect(results);
writeLimiters(results.filter(Boolean));
// Playwright's connection or a sampler may hold the event loop: the run is over.
if (STRICT && failures > 0) {
  console.log(`STRICT: ${failures} mode(s) failed or drew nothing`);
  process.exit(5);
}
if (hangs > 0) {
  console.log(`HANG: ${hangs} load(s) with a frame's GPU work, a pass or a submit over ${MAX_FRAME_MS} ms, or a lost device`);
  process.exit(6);
}
process.exit(0);
