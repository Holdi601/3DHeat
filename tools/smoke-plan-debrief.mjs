/**
 * Mission to debrief in a real browser against the dev server, the way a
 * first-time user goes (docs/mission-planner.md): the Tactics tab, Open
 * mission… with a made-up DCS mission under fog of war, "Which side do you
 * play?", the board showing only that side (nothing hidden in the page's
 * text or the plan it holds), the briefing's expected contact, the next-step
 * line; then the round's replay (a made-up one, or REPLAY=<a Tacview file>,
 * local only), the after-action view, Compare with the replay, the findings,
 * a match corrected by hand, the board played with the debrief on (frame
 * times measured). Screenshots go to tools/.smoke/. Fails on a console error
 * or a step that is not as it should be.
 *
 *   node tools/smoke-plan-debrief.mjs [url]
 */
import { chromium } from './browser-guard.mjs';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = process.argv.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5273/';
const OUT = process.env.SMOKE_OUT ?? path.join(ROOT, 'tools/.smoke');
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2'],
});
const context = await browser.newContext({ viewport: { width: 1500, height: 950 } });
const page = await context.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
let failed = 0;
async function step(name, fn) {
  try {
    const note = await fn();
    console.log(`ok   ${name}${note ? ` - ${note}` : ''}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : e}`);
    await shot(`fail-${name.replace(/\W+/g, '-').slice(0, 40)}`).catch(() => {});
  }
}
const expect = (cond, what) => {
  if (!cond) throw new Error(what);
};
const shot = (name) => page.screenshot({ path: path.join(OUT, `debrief-${name}.png`) });
const SECRETS = ['SAM radar', 'Hidden SAM', 'Reserve 1', 'Red CAP', 'Guard the valley', 'Secret zone', 'maker note', 'Red rally'];

try {
  await page.goto(url, { timeout: 240_000 });
  await page.waitForFunction(() => !!globalThis.__3dheat_engine && !!globalThis.__3dheat, null, { timeout: 240_000 });

  await step('the Tactics tab', async () => {
    await page.getByRole('tab', { name: /^Tactics/ }).click();
    await page.locator('.mission-flow').waitFor({ timeout: 30_000 });
    return (await page.locator('.mission-flow-next').innerText()).replace(/\s+/g, ' ');
  });

  await step('Open mission… with a DCS mission under fog of war: "Which side do you play?"', async () => {
    const bytes = await page.evaluate(async () => [...(await import('/src/tactics/fixtures/fogMission.ts')).fogMiz()]);
    await page.locator('input[type=file][accept*=".miz"]').first().setInputFiles({ name: 'fog.miz', mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });
    const ask = page.locator('.dialog', { hasText: 'Which side do you play?' });
    await ask.waitFor({ timeout: 60_000 });
    await shot('side');
    await ask.getByRole('button', { name: /Blue/ }).first().click();
    // The summary of what came in: a dialog, or the line under the buttons.
    const opened = page.locator('.dialog').first();
    const shown = await opened.waitFor({ timeout: 5_000 }).then(() => true, () => false);
    if (!shown) return 'side picked';
    const text = (await opened.innerText()).replace(/\s+/g, ' ');
    await opened.locator('.dialog-head button').click();
    return text.slice(0, 200);
  });

  await step("the board shows blue's side only: nothing hidden in the page or the plan it shows", async () => {
    await page.evaluate(() => globalThis.__3dheat.modules['ui/shell/shellStore']().then((m) => m.useShell.getState().setTask('plan', 'plan')));
    await page.waitForTimeout(500);
    const s = await page.evaluate(async () => {
      const { usePlanStore } = await globalThis.__3dheat.modules['state/planStore']();
      const st = usePlanStore.getState();
      return { figures: st.plan.figures.map((f) => f.label), plan: JSON.stringify(st.plan), side: st.view.side, page: document.body.innerText };
    });
    expect(s.side === 'blue', `side ${s.side}`);
    for (const x of SECRETS) {
      expect(!s.plan.includes(x), `the shown plan holds "${x}"`);
      expect(!s.page.includes(x), `the page shows "${x}"`);
    }
    expect(s.page.includes('From the briefing'), 'no expected contact from the briefing');
    await shot('blue');
    return `${s.figures.filter((l) => /Viper/.test(l)).join(', ')}; expected contact shown`;
  });

  await step('the next step line after planning', async () => {
    const t = (await page.locator('.mission-flow-next').innerText()).replace(/\s+/g, ' ');
    expect(/Next:/.test(t), t);
    return t;
  });

  await step(`the round's replay loaded${process.env.REPLAY ? '' : ' (made up)'}`, async () => {
    if (process.env.REPLAY) {
      await page.evaluate(() => {
        const i = document.createElement('input');
        i.type = 'file';
        i.id = 'smoke-replay';
        i.style.display = 'none';
        document.body.appendChild(i);
      });
      await page.locator('#smoke-replay').setInputFiles({ name: path.basename(process.env.REPLAY), mimeType: 'application/octet-stream', buffer: readFileSync(process.env.REPLAY) });
      return page.evaluate(async () => {
        const h = globalThis.__3dheat;
        const files = Array.from(document.getElementById('smoke-replay').files);
        const { previewSource } = await h.modules['data/sourcePreview']();
        const { autoMap } = await h.modules['data/automap']();
        const { loader } = await h.modules['data/loader']();
        const p = await previewSource(files[0]);
        const mapping = autoMap({ columns: p.columns, rows: p.rows, numeric: p.numeric, hints: p.hints });
        const ds = await loader.ingest(files, mapping, p.columns, 'acmi', 1, undefined);
        h.useStore.getState().setDataset(ds);
        return `${ds.count} rows, ${ds.personLabels.length} objects`;
      });
    }
    return page.evaluate(async () => {
      const { debriefReplay } = await import('/src/tactics/fixtures/debriefReplay.ts');
      const d = debriefReplay();
      globalThis.__3dheat.useStore.getState().setDataset(d);
      return `${d.count} rows`;
    });
  });

  await step('the debrief asks for the after-action view, then compares', async () => {
    await page.evaluate(() => globalThis.__3dheat.modules['ui/shell/shellStore']().then((m) => m.useShell.getState().setTask('plan', 'plan')));
    const show = page.getByRole('button', { name: 'Show everything (after the round)' }).last();
    await show.waitFor({ timeout: 20_000 });
    await show.click();
    await page.locator('.dialog .primary, .dialog button', { hasText: 'Show everything (after the round)' }).last().click();
    const compare = page.getByRole('button', { name: 'Compare with the replay' }).last();
    await compare.waitFor({ timeout: 20_000 });
    const t0 = Date.now();
    await compare.click();
    await page.waitForFunction(async () => {
      const { useDebrief } = await globalThis.__3dheat.modules['state/debriefStore']();
      const d = useDebrief.getState();
      return !!d.result || d.problem === 'noMatch';
    }, null, { timeout: 60_000 });
    const s = await page.evaluate(async () => {
      const { useDebrief } = await globalThis.__3dheat.modules['state/debriefStore']();
      const d = useDebrief.getState();
      return {
        units: d.units.length,
        matched: d.result?.units.filter((u) => u.unit).length ?? 0,
        verdicts: d.result?.units.filter((u) => u.unit).map((u) => `${u.label}:${u.verdict}:${u.findings.map((f) => f.code).join('+')}`) ?? [],
        tracks: d.overlay?.tracks.length ?? 0,
        problem: d.problem,
      };
    });
    // The board framed on the plan, the debrief panel in view.
    await page.evaluate(() => globalThis.__3dheat_engine.frameDataset?.(true));
    await page.waitForTimeout(600);
    await page.locator('.task-group[data-task=plan] .debrief-sum').first().scrollIntoViewIfNeeded().catch(() => {});
    await shot('compared');
    if (!process.env.REPLAY) {
      expect(s.matched === 3, `matched ${s.matched}`);
      expect(s.verdicts.some((v) => /^Viper 1-2:exec:offRoute\+formation\+lost/.test(v)), s.verdicts.join(' | '));
      const text = await page.locator('.task-group[data-task=plan]').innerText();
      expect(/Plan not followed/.test(text) && /After-action view/.test(text), 'no verdicts or after-action label in the panel');
    }
    return `${Date.now() - t0} ms; ${s.units} replay units, ${s.matched} matched, ${s.tracks} tracks drawn${s.problem ? `, ${s.problem}` : ''}; ${s.verdicts.slice(0, 6).join(' | ')}`;
  });

  await step('a time in the findings shows that moment on the board', async () => {
    const link = page.locator('.debrief-findings button.link').first();
    if (!(await link.count())) return 'no findings with a time';
    await link.click();
    await page.waitForTimeout(600);
    await shot('moment');
    const t = await page.evaluate(async () => (await globalThis.__3dheat.modules['state/planStore']()).usePlanStore.getState().scrub);
    expect(t !== null, 'the board did not move');
    return `board at ${t} s`;
  });

  if (process.env.REPLAY)
    await step("the real replay: plan units given its longest-flying units by hand, compared again", async () => {
      const s = await page.evaluate(async () => {
        const { useDebrief } = await globalThis.__3dheat.modules['state/debriefStore']();
        const { usePlanStore } = await globalThis.__3dheat.modules['state/planStore']();
        const d = useDebrief.getState();
        const longest = [...d.units].sort((a, b) => b.t.length - a.t.length).slice(0, 2);
        const figs = usePlanStore.getState().plan.figures.filter((f) => /Viper/.test(f.label));
        figs.forEach((f, i) => longest[i] && d.setMatch(f.id, longest[i].key));
        const t0 = performance.now();
        d.refresh();
        const ms = performance.now() - t0;
        const r = useDebrief.getState().result;
        return { ms: Math.round(ms), samples: longest.map((u) => u.t.length), units: r?.units.filter((u) => u.unit).map((u) => `${u.label}:${u.verdict}:${u.findings.length}`) };
      });
      await page.waitForTimeout(500);
      await shot('real');
      expect(s.units?.length === 2, JSON.stringify(s));
      return JSON.stringify(s);
    });

  if (!process.env.REPLAY)
    await step('a match corrected by hand', async () => {
      const row = page.locator('.debrief-table tr').filter({ has: page.locator('td:first-child', { hasText: /^Viper 1-1$/ }) });
      const sel = row.locator('select');
      const options = await sel.locator('option').allInnerTexts();
      const other = options.find((o) => /Red CAP 1/.test(o));
      await sel.selectOption({ label: other });
      await page.waitForTimeout(500);
      const s = await page.evaluate(async () => {
        const { usePlanStore } = await globalThis.__3dheat.modules['state/planStore']();
        const p = usePlanStore.getState().plan;
        const id = p.figures.find((f) => f.label === 'Viper 1-1').id;
        const red = p.figures.find((f) => f.label === 'Red CAP 1').id;
        return { how: p.debrief.how[id], mine: p.debrief.units[id], theirs: p.debrief.units[red] };
      });
      expect(s.how === 'hand' && /Red CAP 1/.test(s.mine) && s.theirs === '', JSON.stringify(s));
      await page.getByRole('button', { name: 'Match again' }).click();
      return JSON.stringify(s);
    });

  await step('the board plays plan and replay together: frame times', async () => {
    await page.evaluate(async () => (await globalThis.__3dheat.modules['state/planStore']()).usePlanStore.getState().setScrub(0));
    await page.locator('.board-bar .play').click();
    const frames = await page.evaluate(
      () =>
        new Promise((done) => {
          const out = [];
          let last = performance.now();
          const t0 = last;
          const tick = (now) => {
            out.push(now - last);
            last = now;
            if (now - t0 < 4000) requestAnimationFrame(tick);
            else done(out);
          };
          requestAnimationFrame(tick);
        }),
    );
    const s = await page.evaluate(async () => {
      const { usePlanStore, playEnd } = await globalThis.__3dheat.modules['state/planStore']();
      const st = usePlanStore.getState();
      return { playing: st.playing, t: st.playTime, end: playEnd(st.plan) };
    });
    await shot('playing');
    await page.locator('.board-bar .play').click();
    frames.sort((a, b) => a - b);
    const q = (k) => frames[Math.min(frames.length - 1, Math.floor(frames.length * k))].toFixed(1);
    expect(s.t > 0, 'the board did not play');
    return `${frames.length} frames, p50 ${q(0.5)} ms, p99 ${q(0.99)} ms, max ${frames[frames.length - 1].toFixed(1)} ms (software rendering); board at ${s.t.toFixed(1)} of ${s.end.toFixed(0)} s`;
  });

  await step('no console errors', async () => {
    expect(!errors.length, errors.slice(0, 5).join(' | '));
  });
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
