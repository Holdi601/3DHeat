/**
 * Start-empty probe: the Source panel's Unload the data and New, the setting "When 3DHeat starts, put my last
 * level, data and session back" under the gear, and the note with Start empty after a start that put work back
 * (src/session/unload.ts, restorePref.ts, workspaceKeep.ts). Runs a generated sample in headless Chromium against
 * a development server already running, and exits 1 on the first thing that does not do what its button says.
 *
 *   node tools/check-start-empty.mjs http://127.0.0.1:5296/   against `npx vite --port 5296`
 *
 * Pictures go to the folder in HEAT3D_SHOTS (none when unset).
 */
import { chromium } from "./browser-guard.mjs";
const url = process.argv[2];
if (!url) {
  console.log("usage: node tools/check-start-empty.mjs <dev server address>");
  process.exit(2);
}
const dir = process.env.HEAT3D_SHOTS;
const shot = (p, name) =>
  dir ? p.screenshot({ path: `${dir}/${name}` }) : Promise.resolve();
const fail = (m) => {
  console.log("FAIL", m);
  process.exitCode = 1;
};
const b = await chromium.launch({
  headless: true,
  args: [
    "--renderer-process-limit=2",
    "--num-raster-threads=2",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
  ],
});
try {
  const ctx = await b.newContext({ viewport: { width: 1500, height: 950 } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => console.log("pageerror", e.message));
  await p.goto(url, { waitUntil: "load" });
  await p.waitForSelector('[data-testid="start-sample"]', { timeout: 60000 });
  await p.click('[data-testid="start-sample"]');
  await p.waitForSelector('[data-testid="workspace-actions"]', {
    timeout: 120000,
  });
  for (const id of ["unload-data", "start-new"])
    if (!(await p.$(`[data-testid="${id}"]`))) fail(`no ${id}`);
  await shot(p, "1-loaded.png");
  await p.click('[data-testid="unload-data"]');
  await p.waitForTimeout(500);
  if (await p.$('[data-testid="dataset-summary"]'))
    fail("dataset still shown after Unload");
  if (!(await p.$('[data-testid="start-screen"]')))
    console.log("note: no start screen after unload");
  await shot(p, "2-unloaded.png");
  // The setting under the gear.
  await p.click('button[data-usage="panel:settings"]');
  const box = await p.waitForSelector('[data-testid="restore-setting"]');
  if (!(await box.isChecked())) fail("restore setting not on by default");
  await shot(p, "3-setting.png");
  await box.uncheck();
  if (
    (await p.evaluate(() => localStorage.getItem("heat3d.restoreOnStart"))) !==
    "0"
  )
    fail("setting not kept");
  // A kept workspace worth restoring (the match tab), then a reload with the setting off: nothing back.
  await p.evaluate(() =>
    localStorage.setItem(
      "heat3d.workspace",
      JSON.stringify({
        v: 1,
        savedAt: Date.now(),
        tab: "match",
        file: {
          schema: "heat3d-session/1",
          savedAt: 1,
          name: "",
          docs: {},
          views: [],
          current: null,
          data: [],
          level: null,
          settings: {
            waitingRoom: true,
            follow: { mode: "off", leader: "" },
            invites: [],
            roles: [],
          },
        },
      }),
    ),
  );
  const schema = await p.evaluate(() =>
    import("/src/session/sessionFile.ts").then((m) => m.SESSION_SCHEMA),
  );
  await p.evaluate((sc) => {
    const w = JSON.parse(localStorage.getItem("heat3d.workspace"));
    w.file.schema = sc;
    localStorage.setItem("heat3d.workspace", JSON.stringify(w));
  }, schema);
  await p.reload({ waitUntil: "load" });
  await p.waitForSelector('[data-testid="start-sample"]', { timeout: 60000 });
  await p.waitForTimeout(13000);
  if (await p.$('[data-testid="restored-bar"]'))
    fail("restored with the setting off");
  // On again: the kept one (re-written: the empty start may have kept its own) comes back, with Start empty.
  await p.evaluate((sc) => {
    localStorage.removeItem("heat3d.restoreOnStart");
    localStorage.setItem(
      "heat3d.workspace",
      JSON.stringify({
        v: 1,
        savedAt: Date.now(),
        tab: "match",
        file: {
          schema: sc,
          savedAt: 1,
          name: "",
          docs: {},
          views: [],
          current: null,
          data: [],
          level: null,
          settings: {
            waitingRoom: true,
            follow: { mode: "off", leader: "" },
            invites: [],
            roles: [],
          },
        },
      }),
    );
  }, schema);
  await p.reload({ waitUntil: "load" });
  const bar = await p
    .waitForSelector('[data-testid="restored-bar"]', { timeout: 40000 })
    .catch(() => null);
  if (!bar) fail("no restored bar with the setting on");
  else {
    await shot(p, "4-restored.png");
    await p.click('[data-testid="start-empty"]');
    await p.waitForTimeout(500);
    if (await p.$('[data-testid="restored-bar"]'))
      fail("bar stays after Start empty");
    if (await p.evaluate(() => localStorage.getItem("heat3d.workspace")))
      console.log(
        "note: workspace kept again after Start empty (view/board only)",
      );
    await shot(p, "5-empty.png");
  }
  console.log(process.exitCode ? "SMOKE FAILED" : "SMOKE OK");
} finally {
  await b.close();
}
