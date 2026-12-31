/**
 * Your games against real GitHub: a fresh data folder, the manager as the app
 * makes it (shipped index, built-in manifests, api.github.com) served by
 * `cargo run --example serve-github`, and real plugins installed from their
 * published releases. For each plugin: the install finishes, every needed
 * program is at its latest release, the release brought its own plugin.json
 * (the manager reads it), and the program answers `--version`. Then the Games
 * page in a browser shows them installed.
 *
 *   node tools/smoke-plugins-github.mjs [plugin ...]   (default: wot assettocorsa r6)
 *
 * It downloads the releases (a few hundred MB at most). Port 5289 for the dev
 * server; screenshots and the scratch data in tools/.smoke/plugins-github/.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "./browser-guard.mjs";

const REPO = resolve(import.meta.dirname, "..");
const NATIVE = join(REPO, "native");
const TARGET = process.env.CARGO_TARGET_DIR ?? join(NATIVE, "target");
const PORT = 5289;
const URL_ = `http://127.0.0.1:${PORT}`;
const SCRATCH = join(REPO, "tools", ".smoke", "plugins-github");
const PIDS =
  process.argv.length > 2
    ? process.argv.slice(2)
    : ["wot", "assettocorsa", "r6"];
const EXE = process.platform === "win32" ? ".exe" : "";

let failed = 0;
async function step(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : e}`);
  }
}
const expect = (cond, what) => {
  if (!cond) throw new Error(what);
};

rmSync(SCRATCH, { recursive: true, force: true });
mkdirSync(join(SCRATCH, "levels"), { recursive: true });

const built = spawnSync(
  "cargo",
  ["build", "-q", "-p", "heat3d-extractors", "--examples"],
  { cwd: NATIVE, stdio: "inherit" },
);
if (built.status !== 0) throw new Error("cargo build of the examples failed");
const server = spawn(
  join(TARGET, "debug", "examples", `serve-github${EXE}`),
  [SCRATCH],
  { stdio: ["ignore", "pipe", "inherit"] },
);
const managerPort = await new Promise((res, rej) => {
  let out = "";
  server.stdout.on("data", (d) => {
    out += d;
    const m = /listening (\d+)/.exec(out);
    if (m) res(Number(m[1]));
  });
  server.once("exit", () => rej(new Error(`serve-github ended: ${out}`)));
});
const MANAGER = `http://127.0.0.1:${managerPort}/__heat3d/extractors`;
const plugins = async () =>
  (await (await fetch(`${MANAGER}/plugins`)).json()).plugins;
const latest = async (repo) => {
  const r = spawnSync(
    "gh",
    ["release", "view", "-R", repo, "--json", "tagName", "-q", ".tagName"],
    { encoding: "utf8" },
  );
  return r.status === 0 ? r.stdout.trim().replace(/^v/, "") : null;
};
const index = JSON.parse(
  readFileSync(join(REPO, "src", "extractors", "extractors.json"), "utf8"),
).extractors;

let vite;
let browser;
try {
  for (const pid of PIDS) {
    await step(
      `${pid}: installed from GitHub, at the latest release, with its own plugin.json`,
      async () => {
        const res = await fetch(`${MANAGER}/plugins/install/${pid}`, {
          method: "POST",
        });
        expect(
          res.status === 202,
          `install answered ${res.status}: ${await res.text()}`,
        );
        let p;
        for (const until = Date.now() + 15 * 60_000; ;) {
          p = (await plugins()).find((x) => x.id === pid);
          const errors = [
            p.setup?.error,
            ...p.programs.map((x) => x.job?.error),
          ].filter(Boolean);
          expect(
            errors.length === 0 && p.setup?.phase !== "failed",
            `install failed: ${errors.join("; ")}`,
          );
          if (
            p.installed &&
            !["installing", "extracting"].includes(p.setup?.phase)
          )
            break;
          expect(
            Date.now() < until,
            `not installed after 15 min: ${JSON.stringify(p.programs.map((x) => [x.id, x.installed, x.job]))}`,
          );
          await new Promise((r) => setTimeout(r, 2000));
        }
        for (const prog of p.programs.filter((x) => x.needed)) {
          const repo = index.find((e) => e.id === prog.id)?.repo;
          const want = await latest(repo);
          expect(
            prog.installed === want,
            `${prog.id} installed ${prog.installed}, GitHub's latest ${want}`,
          );
          const dir = join(
            SCRATCH,
            "data",
            "extractors",
            prog.id,
            prog.installed,
            prog.id,
          );
          const own = join(dir, "plugin.json");
          expect(
            existsSync(own),
            `${prog.id} ${prog.installed}: no plugin.json in the release archive`,
          );
          const exe = join(dir, `${prog.id}${EXE}`);
          const v = spawnSync(exe, ["--version"], {
            encoding: "utf8",
            timeout: 120_000,
            windowsHide: true,
          });
          expect(
            `${v.stdout}${v.stderr}`.includes(prog.installed),
            `${prog.id} --version said ${JSON.stringify(v.stdout + v.stderr)}`,
          );
          console.log(`     ${prog.id} ${prog.installed} (${repo})`);
        }
      },
    );
  }

  await step("the Games page shows them installed", async () => {
    await fetch(`${MANAGER}/plugins/welcome`, { method: "POST" });
    vite = spawn(
      process.execPath,
      [
        join(REPO, "node_modules", "vite", "bin", "vite.js"),
        "--port",
        String(PORT),
        "--strictPort",
        "--host",
        "127.0.0.1",
      ],
      {
        cwd: REPO,
        stdio: "ignore",
      },
    );
    for (const until = Date.now() + 300_000; ;) {
      try {
        if ((await fetch(URL_)).ok) break;
      } catch {
        // not up yet
      }
      expect(
        Date.now() < until && vite.exitCode === null,
        "dev server did not start",
      );
      await new Promise((r) => setTimeout(r, 500));
    }
    browser = await chromium.launch({
      args: [
        "--use-gl=angle",
        "--use-angle=swiftshader",
        "--enable-unsafe-swiftshader",
        "--renderer-process-limit=2",
        "--num-raster-threads=2",
      ],
    });
    const page = await browser.newPage({
      viewport: { width: 1280, height: 860 },
    });
    page.setDefaultTimeout(180_000);
    await page.route("**/__heat3d/extractors**", async (route) => {
      const u = new URL(route.request().url());
      try {
        const res = await route.fetch({
          url: `http://127.0.0.1:${managerPort}${u.pathname}${u.search}`,
          timeout: 0,
        });
        await route.fulfill({ response: res });
      } catch {
        await route.abort().catch(() => {});
      }
    });
    await page.goto(`${URL_}/`, { timeout: 300_000 });
    await page.getByTestId("start-games").click();
    for (const pid of PIDS)
      await page
        .locator(`[data-plugin="${pid}"][data-status="installed"]`)
        .waitFor();
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(SCRATCH, "games.png") });
  });
} finally {
  await browser?.close();
  vite?.kill();
  server.kill();
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
