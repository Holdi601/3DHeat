/**
 * The app's levels folder and unit models, as a first-time user meets them (native/crates/server/src/levels.rs,
 * packs.rs; src/ui/levels/LevelsFolder.tsx):
 *
 *   first   a fresh app (its own data folder) with `HEAT3D_LEVELS` on a synthetic levels folder: the welcome asks
 *           "Where are your maps?", lists that folder with its maps and unit models, "Use this folder" keeps it
 *           (the window starts again), "Maps from" names it in the Map panel, its map is listed, the unit models
 *           and unit catalogue routes answer (a unit's model as `model/gltf-binary`, made into its figure by the
 *           page), a second start asks nothing and keeps the window's origin (a value the page saved is there);
 *           an empty folder picked: the panel says where it looked and offers "Find my maps".
 *   real    (`--levels DIR --match FILE`) the user's levels folder and a real match: the match dropped on the
 *           view, team mode with figures, "Unit models" says game models are in use, frame times while it plays
 *           (median, p99, max of the page's frames), and a close-up of the unit whose vehicle matches `--closeup`
 *           (default Leopard 2A6) at 9 and 14 m, saved as pictures.
 *
 *   node tools/smoke-app-levels.mjs [--exe <target>/release/3dheat-app.exe] [--out DIR] [--only first,real]
 *        [--levels DIR --match FILE] [--closeup REGEX] [--seconds 20] [--shown]
 *
 * The window is hidden and never takes the focus (`HEAT3D_HIDDEN_WINDOW`) unless `--shown`: frame times count only
 * from a shown window with no game running. Windows; hold the GPU lock (agent rules) while it runs.
 */
import { execFile, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "./browser-guard.mjs";
import { ownAppEnv, RELAY_OFF, welcomed } from './own-app-env.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const target =
  process.env.CARGO_TARGET_DIR ??
  resolve(import.meta.dirname, "..", "native", "target");
const EXE = resolve(arg("exe", join(target, "release", "3dheat-app.exe")));
const OUT = resolve(
  arg("out", join(process.env.TEMP ?? ".", "heat3d-app-levels")),
);
const ONLY = arg("only", "first,real").split(",");
const SHOWN = process.argv.includes("--shown");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` - ${detail}` : ""}`);
};

// ---------------------------------------------------------------- synthetic levels folder

/** A glTF binary of one box (`w` m), as a level or (`unit`) a pack model with its `unit/lod0..2/hull` nodes. */
function glbBox(w, unit = false) {
  const p = [
    -w,
    0,
    -w,
    w,
    0,
    -w,
    w,
    w,
    -w,
    -w,
    w,
    -w,
    -w,
    0,
    w,
    w,
    0,
    w,
    w,
    w,
    w,
    -w,
    w,
    w,
  ].map((v) => v / 2);
  const idx = [
    0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 1,
    5, 6, 1, 6, 2, 0, 3, 7, 0, 7, 4,
  ];
  const pos = Buffer.from(new Float32Array(p).buffer);
  const ind = Buffer.from(new Uint16Array(idx).buffer);
  const bin = Buffer.concat([
    pos,
    ind,
    Buffer.alloc((4 - ((pos.length + ind.length) % 4)) % 4),
  ]);
  const mesh = { primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] };
  const nodes = unit
    ? [
        { name: "unit", children: [1, 3, 5] },
        { name: "lod0", children: [2] },
        { name: "hull", mesh: 0 },
        { name: "lod1", children: [4] },
        { name: "hull", mesh: 0 },
        { name: "lod2", children: [6] },
        { name: "hull", mesh: 0 },
      ]
    : [{ name: "level", mesh: 0 }];
  const json = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes,
    meshes: [mesh],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: pos.length },
      { buffer: 0, byteOffset: pos.length, byteLength: ind.length },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 8,
        type: "VEC3",
        min: [-w / 2, 0, -w / 2],
        max: [w / 2, w, w / 2],
      },
      { bufferView: 1, componentType: 5123, count: idx.length, type: "SCALAR" },
    ],
  };
  let js = Buffer.from(JSON.stringify(json));
  js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const chunk = (len, type) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(len, 0);
    b.writeUInt32LE(type, 4);
    return b;
  };
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
  return Buffer.concat([
    head,
    chunk(js.length, 0x4e4f534a),
    js,
    chunk(bin.length, 0x004e4942),
    bin,
  ]);
}

const LEVELS = join(OUT, "levels");
const EMPTY = join(OUT, "empty-levels");
function makeLevels() {
  rmSync(OUT, {
    recursive: true,
    force: true,
    maxRetries: 20,
    retryDelay: 500,
  });
  const put = (rel, body) => {
    const f = join(LEVELS, rel);
    mkdirSync(join(f, ".."), { recursive: true });
    writeFileSync(f, body);
  };
  put("synthgame/synthmap/synthmap.glb", glbBox(1600));
  put(
    "synthgame/catalog.json",
    JSON.stringify({
      format: "3dheat-catalog",
      version: 1,
      game: "synthgame",
      items: [
        {
          id: "tank_a",
          name: "Tank A",
          kind: "tank",
          class: "mbt",
          domain: "ground",
        },
      ],
    }),
  );
  put(
    "model-packs/synthgame/model-pack.json",
    JSON.stringify({
      format: "3dheat-model-pack",
      version: 1,
      game: "synthgame",
      units: {
        tank_a: {
          file: "tank_a.glb",
          name: "Tank A",
          domain: "ground",
          kind: "mbt",
        },
      },
    }),
  );
  put("model-packs/synthgame/tank_a.glb", glbBox(3, true));
  mkdirSync(EMPTY, { recursive: true });
}

// ---------------------------------------------------------------- the app

const started = [];
async function startApp(label, env) {
  const cdp = 9480 + Math.floor(Math.random() * 40);
  const proc = spawn(EXE, [], {
    env: {
      ...ownAppEnv(join(OUT, 'app')),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${cdp} --disable-features=CalculateNativeWinOcclusion --disable-renderer-backgrounding --disable-background-timer-throttling --renderer-process-limit=2 --num-raster-threads=2`,
      ...(SHOWN ? {} : { HEAT3D_HIDDEN_WINDOW: "1" }),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const app = { label, proc, log: "", cdp };
  started.push(() =>
    new Promise((r) =>
      execFile("taskkill", ["/PID", String(proc.pid), "/T", "/F"], () => r()),
    ).then(endWebviews),
  );
  proc.stdout.on("data", (d) => (app.log += d));
  proc.stderr.on("data", (d) => (app.log += d));
  proc.on("exit", (code) => {
    if (!app.stopping)
      console.log(
        `  ${label}: the app ended (${code}): ${app.log.slice(-1500)}`,
      );
  });
  for (
    const until = Date.now() + 120_000;
    !app.browser && Date.now() < until;
  ) {
    try {
      app.browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
    } catch {
      await sleep(300);
    }
  }
  if (!app.browser)
    throw new Error(`${label}: the DevTools port did not open: ${app.log}`);
  app.page = await pageOf(app);
  app.page.on("pageerror", (e) =>
    console.log(`  ${label} pageerror: ${e.message}`),
  );
  await app.page.waitForFunction(() => !!globalThis.__3dheat_engine, null, {
    timeout: 120_000,
  });
  return app;
}

async function pageOf(app) {
  for (let i = 0; i < 600; i++) {
    const p = app.browser
      .contexts()
      .flatMap((c) => c.pages())
      .find((x) =>
        // The window's own server, or the page built into the app (a copy without `dist` beside it).
        /^http:\/\/(127\.0\.0\.1:\d+|tauri\.localhost)\/(\?.*)?$/.test(x.url()),
      );
    if (p) return p;
    await sleep(100);
  }
  throw new Error(
    `${app.label}: no viewer page (${app.browser
      .contexts()
      .flatMap((c) => c.pages())
      .map((x) => x.url())})`,
  );
}

async function stopApp(app) {
  app.stopping = true;
  await app.browser.close().catch(() => {});
  await new Promise((r) =>
    execFile("taskkill", ["/PID", String(app.proc.pid), "/T", "/F"], () => r()),
  );
  await endWebviews();
  await sleep(1500);
}

/** The probe's WebView2 processes: CPU seconds so far, by kind (a page stuck in a loop keeps one busy). */
function webviewCpu() {
  return new Promise((r) =>
    execFile(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -like '*${OUT.replace(/'/g, "''")}*' } | ForEach-Object { $k = if ($_.CommandLine -match '--type=([a-z-]+)') { $matches[1] } else { 'browser' }; '{0}:{1:N0}s' -f $k, ((Get-Process -Id $_.ProcessId).CPU) }`,
      ],
      { windowsHide: true },
      (e, out) =>
        r(
          String(out ?? "")
            .trim()
            .replace(/\s+/g, " "),
        ),
    ),
  );
}

/** WebView2's processes outlive the app's own: those of this probe's profiles are ended too. */
function endWebviews() {
  const like = `*${OUT.replace(/'/g, "''")}*`;
  return new Promise((r) =>
    execFile(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -like '${like}' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
      ],
      { windowsHide: true },
      () => r(),
    ),
  );
}

const shot = (app, name) =>
  app.page.screenshot({ path: join(OUT, `${name}.png`) }).catch(() => {});

/** Opens the Map panel (the sidebar section with the levels folder's maps). */
async function openMapPanel(page) {
  if (await page.locator("[data-catalog]").count()) return;
  const sec = page.locator('[data-section="heat.levelPanel.title"]').first();
  await sec.waitFor({ timeout: 20_000 }).catch(() => {});
  if (
    !(await sec.evaluate((e) => e.classList.contains("open")).catch(() => true))
  )
    await sec.locator("header").click();
  await page
    .waitForSelector("[data-catalog]", { timeout: 20_000 })
    .catch(() => {});
}

// ---------------------------------------------------------------- first start

async function first() {
  const data = join(OUT, "first-data");
  welcomed(data); // the welcome checked here is the levels folder's
  const env = {
    HEAT3D_DATA_DIR: data,
    // The window's own WebView2 profile: none of this PC's apps share it.
    WEBVIEW2_USER_DATA_FOLDER: join(OUT, "first-webview2"),
    HEAT3D_LEVELS: LEVELS,
    APPDATA: join(OUT, "first-appdata"),
  };
  let app = await startApp("first", env);
  const p = () => app.page;
  await p()
    .waitForSelector(".levels-dialog", { timeout: 30_000 })
    .catch(() => {});
  check(
    "welcome shown at the first start",
    (await p().locator(".levels-dialog").count()) === 1,
  );
  await p()
    .waitForSelector("[data-levels-choice]", { timeout: 60_000 })
    .catch(() => {});
  const choices = await p().$$eval("[data-levels-choice]", (els) =>
    els.map((e) => ({
      path: e.getAttribute("data-levels-choice"),
      text: e.textContent,
    })),
  );
  const mine = choices.find(
    (c) => c.path.toLowerCase() === LEVELS.toLowerCase(),
  );
  check(
    "welcome lists the HEAT3D_LEVELS folder with its maps and models",
    !!mine && /1 map/.test(mine.text) && /1 game/.test(mine.text),
    mine?.text ?? JSON.stringify(choices),
  );
  console.log(
    `  found: ${choices.map((c) => `${c.path} (${c.text.split("·").slice(1).join("·").trim()})`).join(" | ")}`,
  );
  await shot(app, "first-welcome");
  await p()
    .locator("[data-levels-choice]")
    .nth(Math.max(0, choices.indexOf(mine)))
    .locator("input")
    .check();
  const origin = new URL(p().url()).origin;
  await p().locator("[data-levels-use]").click();
  // The window starts again on the folder picked.
  await sleep(1500);
  app.page = await pageOf(app);
  await p().waitForFunction(() => !!globalThis.__3dheat_engine, null, {
    timeout: 120_000,
  });
  await sleep(1500);
  check(
    "no welcome after the pick",
    (await p().locator(".levels-dialog").count()) === 0,
  );
  await openMapPanel(p());
  await p()
    .waitForSelector("[data-maps-from]", { timeout: 20_000 })
    .catch(() => {});
  const from = await p()
    .locator("[data-catalog] [data-maps-from]")
    .first()
    .textContent()
    .catch(() => "");
  check(
    'Map panel says "Maps from" the folder',
    (from ?? "").toLowerCase().includes(LEVELS.toLowerCase()),
    from ?? "",
  );
  await p()
    .waitForSelector("[data-catalog-map]", { timeout: 20_000 })
    .catch(() => {});
  const maps = await p()
    .$$eval("[data-catalog-map] option", (o) => o.map((x) => x.textContent))
    .catch(() => []);
  check(
    "the folder's map is listed",
    maps.some((m) => /synthmap/i.test(m)),
    maps.join(", "),
  );
  await shot(app, "first-map-panel");
  const routes = await p().evaluate(async () => {
    const ix = await fetch("/__heat3d/model-pack", { cache: "no-cache" });
    const doc = ix.status === 200 ? await ix.json() : null;
    const tag = doc?.packs?.[0]?.units?.tank_a?.tag;
    const u = await fetch(`/__heat3d/model-pack/u/synthgame/tank_a?v=${tag}`);
    const cat = await fetch("/__heat3d/unit-catalogs");
    const cdoc = cat.status === 200 ? await cat.json() : null;
    const n = (await globalThis.__heat3dNative.models()).installed;
    return {
      index: ix.status,
      packs: doc?.packs?.map((x) => x.game),
      unit: u.status,
      type: u.headers.get("content-type"),
      cache: u.headers.get("cache-control"),
      catalogs: cdoc?.games?.map((g) => `${g.game}:${g.items.length}`),
      installed: n,
    };
  });
  check(
    "model-pack index has the folder's pack",
    routes.index === 200 && routes.packs?.includes("synthgame"),
    JSON.stringify(routes),
  );
  check(
    "a unit's model is served as glTF, kept by its tag",
    routes.unit === 200 &&
      /gltf-binary/.test(routes.type ?? "") &&
      /immutable/.test(routes.cache ?? ""),
  );
  check("unit catalogue served", routes.catalogs?.includes("synthgame:1"));
  check(
    "the page installed the pack's unit",
    routes.installed >= 1,
    `installed ${routes.installed}`,
  );
  // The pack's unit stands in the catalogue as a model variant (its figure built by the page from the model).
  const built = await p().evaluate(
    async () =>
      (await globalThis.__heat3dNative.models()).variants.find((n) =>
        n.includes("@model:synthgame:tank_a"),
      ) ?? null,
  );
  check(
    "the unit stands as a model variant in the catalogue",
    !!built,
    String(built),
  );
  await p().evaluate(() => localStorage.setItem("heat3d.smokeKeep", "kept"));
  // Given time to reach the disk, as a window closed by hand.
  await sleep(8000);
  await stopApp(app);

  // Second start: no welcome, same origin, what the page saved is there.
  app = await startApp("first-again", env);
  await sleep(4000);
  check(
    "second start asks nothing",
    (await p().locator(".levels-dialog").count()) === 0,
  );
  check(
    "the window keeps its origin",
    new URL(p().url()).origin === origin,
    `${origin} -> ${new URL(p().url()).origin}`,
  );
  check(
    "what the page saved is kept",
    (await p().evaluate(() => localStorage.getItem("heat3d.smokeKeep"))) ===
      "kept",
  );

  // An empty folder: the panel says where it looked and how to fix it.
  await p().evaluate(
    (path) =>
      globalThis.__TAURI_INTERNALS__
        .invoke("levels_choose", { path })
        .then(() => location.reload()),
    EMPTY,
  );
  await sleep(1500);
  app.page = await pageOf(app);
  await p().waitForFunction(() => !!globalThis.__3dheat_engine, null, {
    timeout: 120_000,
  });
  await openMapPanel(p());
  await p()
    .waitForSelector("[data-no-maps]", { timeout: 20_000 })
    .catch(() => {});
  const none = await p()
    .locator("[data-no-maps]")
    .first()
    .textContent()
    .catch(() => "");
  check(
    "an empty folder: says where it looked and how to fix it",
    (none ?? "").toLowerCase().includes(EMPTY.toLowerCase()) &&
      (await p().locator("[data-no-maps-change]").count()) > 0,
    none ?? "",
  );
  await shot(app, "first-empty");
  await p().locator("[data-no-maps-change]").first().click();
  await p()
    .waitForSelector("[data-levels-choice]", { timeout: 60_000 })
    .catch(() => {});
  check(
    '"Find my maps" lists the folders again',
    (await p().locator("[data-levels-choice]").count()) > 0,
  );
  await shot(app, "first-change");
  await stopApp(app);
}

// ---------------------------------------------------------------- the user's levels and a real match

async function real() {
  welcomed(join(OUT, "real-data"));
  const levels = arg("levels", "");
  const match = arg("match", "");
  if (!levels || !match)
    return console.log("real: give --levels DIR --match FILE");
  const env = {
    HEAT3D_DATA_DIR: join(OUT, "real-data"),
    WEBVIEW2_USER_DATA_FOLDER: join(OUT, "real-webview2"),
    // The page's calls into the app, counted every 5 s (`ipc_stats.rs`): shown with each beat.
    HEAT3D_IPC_STATS: "1",
    // `--no-packs`: the same run without unit models (to tell what they change).
    ...(process.argv.includes("--no-packs")
      ? { HEAT3D_MODEL_PACK: join(OUT, "no-packs") }
      : {}),
    HEAT3D_LEVELS: levels,
    APPDATA: join(OUT, "real-appdata"),
  };
  const app = await startApp("real", env);
  const page = app.page;
  await page.evaluate(
    (path) =>
      globalThis.__TAURI_INTERNALS__
        .invoke("levels_choose", { path })
        .then(() => location.reload()),
    levels,
  );
  await sleep(1500);
  app.page = await pageOf(app);
  let p = app.page;
  // WebView2's DevTools connection can drop while the app takes up a big match (the page itself
  // goes on, seen by connecting again): then connect again.
  const again = async () => {
    if (app.browser.isConnected()) return;
    console.log("  (DevTools connection dropped: connecting again)");
    for (let i = 0; i < 100; i++) {
      try {
        app.browser = await chromium.connectOverCDP(
          `http://127.0.0.1:${app.cdp}`,
        );
        break;
      } catch {
        await sleep(300);
      }
    }
    app.page = await pageOf(app);
    p = app.page;
  };
  // A step that the dropped connection cut off: done again on the new one.
  const retry = async (fn) => {
    for (let i = 0; ; i++) {
      try {
        return await fn();
      } catch (e) {
        if (i >= 3 || !/closed|disconnected/i.test(String(e))) throw e;
        await sleep(2000);
        await again();
      }
    }
  };
  p.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning")
      console.log(`  console ${m.type()}: ${m.text().slice(0, 300)}`);
  });
  await p.waitForFunction(() => !!globalThis.__3dheat_engine, null, {
    timeout: 120_000,
  });
  await p.evaluate(async () => {
    globalThis.__heat3dStore = await globalThis.__heat3dNative.store();
  });
  const packs = await p.evaluate(async () => {
    const r = await fetch("/__heat3d/model-pack", { cache: "no-cache" });
    const d = r.status === 200 ? await r.json() : null;
    return d
      ? d.packs.map((x) => `${x.game}:${Object.keys(x.units).length}`)
      : [];
  });
  check(
    "the user's model packs are served",
    packs.length > 0,
    packs.join(", "),
  );
  // The match, dropped on the view as a user drops it (its bytes handed to the page by the probe).
  const name = match.split(/[\\/]/).pop();
  await p.route(`**/__probe/${name}`, (r) =>
    r.fulfill({
      body: readFileSync(match),
      contentType: "application/octet-stream",
    }),
  );
  const t0 = Date.now();
  await p.evaluate(async (file) => {
    const blob = await (await fetch(`/__probe/${file}`)).blob();
    const dt = new DataTransfer();
    dt.items.add(new File([blob], file));
    document.querySelector(".stage").dispatchEvent(
      new DragEvent("drop", {
        dataTransfer: dt,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, name);
  // The probe's route off again: while any route is on, every request of the page goes through this
  // probe (the app's calls to its native side too, frame by frame), which floods the DevTools link.
  await p.unrouteAll({ behavior: "ignoreErrors" });
  // The file stands in the Source panel; Load reads it, as a user's click does.
  await p.waitForFunction(
    () => {
      const b = document.querySelector("[data-testid=load-card-go]");
      return b && !b.disabled;
    },
    null,
    { timeout: 300_000 },
  );
  await p.evaluate(() =>
    document.querySelector("[data-testid=load-card-go]").click(),
  );
  await p
    .waitForFunction(
      () => !!globalThis.__heat3dStore?.getState().dataset,
      null,
      { timeout: Number(arg("loadwait", "300")) * 1000 },
    )
    .catch(() => {});
  const rows = await p.evaluate(
    () => globalThis.__heat3dStore?.getState().dataset?.count ?? 0,
  );
  if (!rows) {
    // What the page shows instead (a question, an error).
    await shot(app, "real-noload");
    const text = await p.evaluate(() =>
      document.body.innerText.replace(/\s+/g, " ").slice(0, 600),
    );
    console.log(`  page: ${text}`);
  }
  check(
    "the match loads",
    rows > 0,
    `${rows} rows in ${((Date.now() - t0) / 1000).toFixed(1)} s`,
  );
  await p.evaluate(async () => {
    const st = globalThis.__heat3dStore;
    st.getState().setMode("team");
    st.getState().patchTeam({
      figures: true,
      trailSeconds: 0,
      modelDetail: "auto",
    });
    const d = st.getState().dataset;
    st.getState().seek(
      d.timeRange[0] + (d.timeRange[1] - d.timeRange[0]) * 0.4,
    );
  });
  // `--detach`: the probe lets go of the window for a minute (no DevTools link at all), to see what the app does
  // by itself (its WebView2 CPU, the page's calls into the app), then looks again.
  if (process.argv.includes("--detach")) {
    await app.browser.close().catch(() => {});
    for (let i = 0; i < 6; i++) {
      await sleep(10_000);
      console.log(
        `  detached ${new Date().toISOString().slice(11, 19)}: cpu ${await webviewCpu()}; ${app.log.match(/ipc 5 s: [^\n]*/g)?.pop() ?? "no ipc line"}`,
      );
    }
    await again();
  }
  // Whether the page answers while it takes up the match (`--beat`): a line every 10 s.
  let paused = false;
  const beat =
    process.argv.includes("--beat") &&
    setInterval(async () => {
      const t = Date.now();
      const ok = await Promise.race([
        p
          .evaluate(() => 1)
          .then(
            () => true,
            (e) => String(e).slice(0, 80),
          ),
        sleep(8000).then(() => false),
      ]);
      const cpu = await webviewCpu();
      console.log(
        `  beat ${new Date().toISOString().slice(11, 19)}: ${ok === true ? `answers in ${Date.now() - t} ms` : ok === false ? "no answer in 8 s" : ok}; cpu ${cpu}; ${app.log.match(/ipc 5 s: [^\n]*/g)?.pop() ?? "no ipc line"}`,
      );
      // A page that does not answer: where its script is, once (the debugger stops it where it runs).
      if (ok === false && !paused) {
        paused = true;
        try {
          const cdp = await p.context().newCDPSession(p);
          cdp.on("Debugger.paused", (e) => {
            console.log(
              `  stopped in: ${e.callFrames
                .slice(0, 14)
                .map(
                  (f) =>
                    `${f.functionName || "(anonymous)"} ${f.url.replace(/^.*\//, "")}:${f.location.lineNumber + 1}:${f.location.columnNumber + 1}`,
                )
                .join(" <- ")}`,
            );
            void cdp.send("Debugger.resume").catch(() => {});
          });
          await Promise.race([cdp.send("Debugger.enable"), sleep(15_000)]);
          await Promise.race([cdp.send("Debugger.pause"), sleep(15_000)]);
        } catch (e) {
          console.log(`  could not stop it: ${String(e).slice(0, 160)}`);
        }
      }
    }, 10_000);
  await sleep(5000);
  const status = await retry(async () => {
    await again();
    await openMapPanel(p);
    await p
      .waitForSelector("[data-unit-models-status], [data-unit-models-note]", {
        timeout: 20_000,
      })
      .catch(() => {});
    return p.evaluate(
      () =>
        document.querySelector(
          "[data-unit-models-status], [data-unit-models-note]",
        )?.textContent ?? "",
    );
  }).catch(() => "");
  check(
    '"Unit models" says game models are in use',
    /game model/i.test(status ?? ""),
    status ?? "",
  );
  // Frame times while it plays, models arriving and in place.
  const secs = Number(arg("seconds", 20));
  const frames = await retry(() =>
    p.evaluate(async (s) => {
      const st = globalThis.__heat3dStore;
      st.getState().patchTimeline({
        mode: "play",
        window: "cumulative",
        playing: true,
        speed: 4,
      });
      const gaps = [];
      let last = performance.now();
      const end = last + s * 1000;
      await new Promise((res) => {
        const tick = () => {
          const now = performance.now();
          gaps.push(now - last);
          last = now;
          if (now < end) requestAnimationFrame(tick);
          else res();
        };
        requestAnimationFrame(tick);
        // A hidden window may get no frames at all: the measurement ends anyway.
        setTimeout(res, s * 1000 + 3000);
      });
      st.getState().patchTimeline({ playing: false });
      // The native viewport's own frame times (it draws the view in the app).
      const native = await globalThis.__TAURI_INTERNALS__
        .invoke("viewport_times")
        .catch((e) => `none: ${e}`);
      const g = gaps.slice(5).sort((a, b) => a - b);
      const q = (x) => g[Math.min(g.length - 1, Math.floor(g.length * x))];
      let models = null;
      try {
        models = await globalThis.__heat3dNative.models();
        delete models.variants;
      } catch {
        models = null;
      }
      return {
        n: g.length,
        median: q(0.5),
        p99: q(0.99),
        max: g[g.length - 1],
        models,
        native: String(native).slice(0, 600),
      };
    }, secs),
  );
  console.log(
    `  frames (${SHOWN ? "shown window" : "hidden window: not a timing"}): page n ${frames.n}, median ${frames.median?.toFixed(1)} ms, p99 ${frames.p99?.toFixed(1)} ms, max ${frames.max?.toFixed(1)} ms; native viewport ${frames.native}; models ${JSON.stringify(frames.models)}`,
  );
  // A close-up of the unit asked for.
  const re = arg("closeup", "leopard.?2a6");
  const unit = await retry(() =>
    p.evaluate(async (src) => {
      const st = globalThis.__heat3dStore;
      const units = await globalThis.__heat3dNative.units();
      const hit = units.find(
        (x) =>
          x.vehicles.some((v) => new RegExp(src, "i").test(v)) ||
          new RegExp(src, "i").test(x.vehicle),
      );
      if (!hit) return null;
      const i = hit.vehicles.findIndex((v) => new RegExp(src, "i").test(v));
      const person = hit.persons[Math.max(0, i)];
      const [a, b] = hit.spans[Math.max(0, i)];
      st.getState().seek(a + (b - a) * 0.3);
      return {
        key: hit.key,
        vehicle: hit.vehicles[Math.max(0, i)] || hit.vehicle,
        person,
      };
    }, re),
  );
  check(`a unit of /${re}/ in the match`, !!unit, JSON.stringify(unit));
  if (unit) {
    for (const dist of [9, 14]) {
      await again();
      await retry(() =>
        p.evaluate(
          async ({ person, key, dist }) => {
            const r = await globalThis.__heat3dNative.replayStore();
            if (r.getState().follow !== person)
              r.getState().toggleFollow(person, key);
            r.setState({ followDistance: dist });
          },
          { ...unit, dist },
        ),
      );
      await sleep(6000);
      await shot(app, `real-closeup-${dist}m`);
      // The view itself: the app draws it on its native viewport, under the page (not in the page's picture).
      const png = await retry(() =>
        p.evaluate(async () => {
          const got = await globalThis.__TAURI_INTERNALS__.invoke(
            "viewport_capture",
            { after: 0, shared: null },
          );
          const [w, h] = new Uint32Array(got, 0, 2);
          const c = document.createElement("canvas");
          c.width = w;
          c.height = h;
          c.getContext("2d").putImageData(
            new ImageData(new Uint8ClampedArray(got, 8, w * h * 4), w, h),
            0,
            0,
          );
          return c.toDataURL("image/png").split(",")[1];
        }),
      ).catch(() => null);
      if (png)
        writeFileSync(
          join(OUT, `real-closeup-${dist}m-view.png`),
          Buffer.from(png, "base64"),
        );
    }
    console.log(
      `  close-ups: ${join(OUT, "real-closeup-9m-view.png")}, ${join(OUT, "real-closeup-14m-view.png")}`,
    );
  }
  if (beat) clearInterval(beat);
  await stopApp(app);
}

try {
  await endWebviews();
  await sleep(2000);
  makeLevels();
  if (ONLY.includes("first")) await first();
  if (ONLY.includes("real")) await real();
} catch (e) {
  check("ran through", false, String(e?.stack ?? e));
} finally {
  for (const s of started) await s().catch(() => {});
}
const failed = results.filter((r) => !r.ok);
console.log(
  `${results.length - failed.length}/${results.length} ok${failed.length ? `; failed: ${failed.map((f) => f.name).join("; ")}` : ""}`,
);
process.exit(failed.length ? 1 : 0);
