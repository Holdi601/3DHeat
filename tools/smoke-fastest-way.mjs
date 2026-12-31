/**
 * "Fastest way" on the tactics board (docs/movement-maps.md) in a real
 * browser against the dev server, as a first-time user goes through it: the
 * Tactics tab, the Fastest way section, Pick a movement map file… (the CS2
 * tool's made-up parity map, src/tactics/movemap/fixtures), T spawn, Click on
 * the map, a spot on the board, the answer (the map's time must be the tool's,
 * the replays' count and "too few" said plainly), the coloured bands on the
 * board, another weapon, a start picked on the map, Esc. Frames are timed
 * while the bands are shown. Screenshots go to tools/.smoke/. Fails on a
 * console error or a step that is not as it should be.
 *
 *   node tools/smoke-fastest-way.mjs [url]
 *
 * MOVEMAP=<a .movemap.bin> TO=x,y,z FROM=x,y,z uses a real map (local only).
 */
import { chromium } from "./browser-guard.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const url =
  process.argv.find((a) => a.startsWith("http")) ?? "http://127.0.0.1:5273/";
const OUT = process.env.SMOKE_OUT ?? path.join(ROOT, "tools/.smoke");
mkdirSync(OUT, { recursive: true });
const FIX = path.join(ROOT, "src/tactics/movemap/fixtures");
const MAP = process.env.MOVEMAP ?? path.join(FIX, "movemap-parity.movemap.bin");
const WANT = process.env.MOVEMAP
  ? null
  : JSON.parse(readFileSync(path.join(FIX, "movemap-parity.json"), "utf8"));
const vec = (s, d) => (s ? s.split(",").map(Number) : d);
const TO = vec(process.env.TO, WANT?.targets["past the door"].point);
const THIN = vec(process.env.THIN, [260, 0, 30]);
const FROM = vec(process.env.FROM, [30, 0, 450]);

const browser = await chromium.launch({
  args: [
    "--renderer-process-limit=2",
    "--num-raster-threads=2",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
  ],
});
const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(String(e)));
let failed = 0;
const results = [];
async function step(name, fn) {
  try {
    const r = await fn();
    results.push({ name, ok: true, r });
    console.log(
      `ok   ${name}${r ? `: ${typeof r === "string" ? r : JSON.stringify(r)}` : ""}`,
    );
  } catch (e) {
    failed++;
    results.push({ name, ok: false, error: String(e) });
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : e}`);
  }
}
const expect = (cond, what) => {
  if (!cond) throw new Error(what);
};
const shot = (name) =>
  page.screenshot({ path: path.join(OUT, `fastest-${name}.png`) });
const panel = () =>
  page
    .locator("section, .section")
    .filter({ has: page.getByRole("button", { name: "Fastest way", exact: true }) })
    .last();
const boardClick = (p) =>
  page.evaluate(async ([x, y, z]) => {
    const { usePlanStore } =
      await globalThis.__3dheat.modules["state/planStore"]();
    usePlanStore.getState().click({ x, y, z }, null);
  }, p);
const moveState = () =>
  page.evaluate(async () => {
    const { useMoveMap } =
      await globalThis.__3dheat.modules["tactics/movemap/store"]();
    const s = useMoveMap.getState();
    return {
      picking: s.picking,
      status: s.status,
      from: s.from,
      answer: s.answer && { ...s.answer, path: s.answer.path.length },
      quads: s.overlay ? s.overlay.tris.count / 6 : 0,
    };
  });
// Polled from here: waitForFunction does not wait for an async predicate (its promise counts as true at once).
const waitAnswer = async () => {
  for (const until = Date.now() + 30_000; Date.now() < until; ) {
    const ok = await page.evaluate(async () => {
      const { useMoveMap } =
        await globalThis.__3dheat.modules["tactics/movemap/store"]();
      const s = useMoveMap.getState();
      return s.status === "idle" && !!s.field && !!s.answer;
    });
    if (ok) return;
    await page.waitForTimeout(100);
  }
  throw new Error("no answer in 30 s");
};
/** The run speed the board uses on this map (the map's units a second) and the time the routing library gives from the spawn. */
const ownTime = (to) =>
  page.evaluate(async ([x, y, z]) => {
    const { useMoveMap, currentMap } =
      await globalThis.__3dheat.modules["tactics/movemap/store"]();
    const q = await import("/src/tactics/movemap/query.ts");
    const s = useMoveMap.getState();
    const m = currentMap(s);
    const profile = q.profileFor(m, s.cls, s.knife);
    const f = q.fieldFor(m, s.from, profile);
    return { speed: profile.speed, allowed: q.answer(m, f, s.from, { x, y, z }, s.cls).allowed };
  }, to);

try {
  await page.goto(url, { timeout: 240_000 });
  await page.waitForFunction(
    () => !!globalThis.__3dheat_engine && !!globalThis.__3dheat,
    null,
    { timeout: 240_000 },
  );

  await step("the Tactics tab and the Fastest way section", async () => {
    await page.getByRole("tab", { name: /^Tactics/ }).click();
    // The section's header: a button named by its title (its arrow is hidden from the name, not from its text).
    const title = page.getByRole("button", { name: "Fastest way", exact: true }).first();
    await title.waitFor({ timeout: 30_000 });
    // Closed while there is no map: open it.
    if (
      !(await page
        .getByRole("button", { name: "Pick a movement map file…" })
        .count())
    )
      await title.click();
    await page
      .getByRole("button", { name: "Pick a movement map file…" })
      .waitFor({ timeout: 10_000 });
    return (
      await page
        .getByText(/no movement map yet/)
        .first()
        .innerText()
    ).slice(0, 80);
  });

  await step("Pick a movement map file…", async () => {
    const input = page.locator('input[type=file][accept=".bin"]').first();
    await input.setInputFiles({
      name: path.basename(MAP),
      mimeType: "application/octet-stream",
      buffer: readFileSync(MAP),
    });
    await page
      .getByRole("button", { name: "Click on the map" })
      .waitFor({ timeout: 30_000 });
    return (
      await page
        .getByText(/^From .*(matches|games)|^From the map/)
        .first()
        .innerText()
    ).slice(0, 120);
  });

  await step("T spawn, Click on the map, a spot", async () => {
    await page.getByRole("button", { name: "T spawn", exact: true }).click();
    await page.getByRole("button", { name: "Click on the map" }).click();
    const s = await moveState();
    expect(s.picking, 'not picking after "Click on the map"');
    await boardClick(TO);
    await waitAnswer();
    const a = await moveState();
    expect(a.answer.allowed !== null, "no time to the spot");
    // The board's answer is the routing library's (whose times are the tool's: movemap.test.ts parity);
    // at the tool's own speed, it is the tool's time itself.
    const own = await ownTime(TO);
    expect(
      Math.abs(a.answer.allowed - own.allowed) < 1e-6,
      `map time ${a.answer.allowed} != the library's ${own.allowed}`,
    );
    if (WANT && Math.abs(own.speed - WANT.profile.speed) < 1e-9) {
      const want = WANT.targets["past the door"].seconds;
      expect(
        Math.abs(a.answer.allowed - want) < 1e-6,
        `map time ${a.answer.allowed} != tool's ${want}`,
      );
    }
    expect(a.quads > 0, "no bands drawn");
    const text = await page.locator(".move-answer").innerText();
    expect(/\d s/.test(text), `no time shown: ${text}`);
    await shot("answer");
    return {
      allowed: a.answer.allowed,
      headline: a.answer.headline,
      quads: a.quads,
      text: text.replace(/\s+/g, " "),
    };
  });

  await step("a spot with few replays says so", async () => {
    await boardClick(THIN);
    await page.waitForTimeout(200);
    const a = await moveState();
    const text = (await page.locator(".move-answer").innerText()).replace(
      /\s+/g,
      " ",
    );
    if (WANT) {
      expect(
        a.answer.headline.basis === "estimate",
        `headline ${JSON.stringify(a.answer.headline)}`,
      );
      expect(
        /only 3 times/.test(text) && /estimate/.test(text),
        `not said plainly: ${text}`,
      );
    }
    return text;
  });

  await step("the bands are on the board", async () => {
    const drawn = await page.evaluate(() => {
      const v = globalThis.__3dheat_engine.boardView?.view;
      return v?.move ? v.move.tris.count : 0;
    });
    expect(drawn > 0, "board view has no bands");
    return `${drawn / 6} squares`;
  });

  await step("frames while the bands are shown", async () => {
    const dts = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const out = [];
          let last = performance.now();
          const end = last + 3000;
          const tick = (now) => {
            out.push(now - last);
            last = now;
            if (now < end) requestAnimationFrame(tick);
            else resolve(out);
          };
          requestAnimationFrame(tick);
        }),
    );
    dts.sort((a, b) => a - b);
    const p99 = dts[Math.floor(dts.length * 0.99)];
    const max = dts[dts.length - 1];
    // Software rendering in the smoke: a hitch, not the frame rate, is what fails here.
    expect(max < 250, `a frame of ${max.toFixed(0)} ms`);
    return { frames: dts.length, p99: +p99.toFixed(1), max: +max.toFixed(1) };
  });

  await step("another weapon, knife off", async () => {
    const sel = page.locator("label", { hasText: "Weapon" }).locator("select");
    if ((await sel.locator("option").count()) > 1)
      await sel.selectOption("rifle");
    await page.getByText("Knife out (run fastest)").click();
    await waitAnswer();
    const a = await moveState();
    return {
      allowed: a.answer.allowed,
      text: (await page.locator(".move-answer").innerText()).replace(
        /\s+/g,
        " ",
      ),
    };
  });

  await step("a start picked on the map", async () => {
    await page.getByRole("button", { name: "A spot…" }).click();
    await boardClick(FROM);
    await page.waitForFunction(
      async () => {
        const { useMoveMap } =
          await globalThis.__3dheat.modules["tactics/movemap/store"]();
        const s = useMoveMap.getState();
        return s.from.kind === "spot" && s.status === "idle" && !!s.field;
      },
      null,
      { timeout: 30_000 },
    );
    await boardClick(TO);
    await page.waitForTimeout(200);
    const a = await moveState();
    expect(a.answer && a.answer.path > 1, "no way drawn from the picked start");
    await shot("from-spot");
    return { allowed: a.answer.allowed, path: a.answer.path };
  });

  await step("Esc stops clicking", async () => {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(100);
    const s = await moveState();
    expect(!s.picking, "still picking after Esc");
  });

  await step("no console errors", async () => {
    expect(!errors.length, errors.slice(0, 3).join(" | "));
  });
} finally {
  writeFileSync(
    path.join(OUT, "fastest-way.json"),
    JSON.stringify({ failed, results, errors }, null, 1),
  );
  await browser.close();
}
console.log(failed ? `${failed} step(s) failed` : "all steps passed");
process.exit(failed ? 1 : 0);
