/**
 * The Match tab as a first-time user meets a match of rounds (user test 2026-12-12, FB12-M4..M7), in a real
 * browser on the dev server: the round picker and its keys, the side filter, the caster's cut through the
 * level and its one name per unit. Pass/fail per step; exit code 1 on any failure.
 *
 *   npx vite --port 5291 --strictPort        (another shell)
 *   node tools/probe-match-rounds.mjs <match.parquet> [level name] [url]
 *
 * Takes a converted CS2 (or Siege) match table; with a level name, that level from the levels folder is
 * loaded under it (the caster's cut is checked only then). Screenshots go to $PROBE_OUT (default: the OS temp
 * folder). Only one browser at a time on this machine: hold the GPU lock (work/agent-rules.md).
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [file, levelName, url = 'http://127.0.0.1:5291/'] = process.argv.slice(2);
if (!file) {
  console.log('usage: node tools/probe-match-rounds.mjs <match.parquet> [level name] [url]');
  process.exit(2);
}
const OUT = process.env.PROBE_OUT ?? path.join(tmpdir(), 'probe-match-rounds');
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
let failed = 0;
async function step(name, fn) {
  try {
    const note = await fn();
    console.log(`ok   ${name}${note ? ` - ${note}` : ''}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message.split('\n')[0] : e}`);
    await page.screenshot({ path: path.join(OUT, `fail-${failed}.png`) }).catch(() => {});
  }
}
const expect = (cond, what) => {
  if (!cond) throw new Error(what);
};
const store = () => page.evaluate(() => {
  const s = globalThis.__3dheat.useStore.getState();
  return { session: s.team.session, playhead: globalThis.__3dheat_engine.live.playhead, filters: s.filters, labels: s.dataset?.sessionLabels ?? [], teams: s.dataset?.teamLabels ?? [] };
});

try {
  await page.goto(url, { timeout: 240_000 });
  await page.waitForFunction(() => !!globalThis.__3dheat_engine && !!globalThis.__3dheat, null, { timeout: 240_000 });

  await step('load the match in the Match tab', async () => {
    await page.keyboard.press('Control+Shift+3');
    await page.waitForTimeout(1000);
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: /Open files/ }).first().click({ timeout: 20_000 });
    await (await chooser).setFiles([file]);
    await page.waitForTimeout(2500);
    const load = page.locator('button.primary').filter({ hasText: /^(Load|Load file)$/ });
    if (await load.count()) await load.first().click();
    await page.waitForFunction(() => (globalThis.__3dheat.useStore.getState().dataset?.count ?? 0) > 0, null, { timeout: 240_000 });
    if (levelName) {
      await page.evaluate(async (name) => {
        if (globalThis.__3dheat.useStore.getState().level) return;
        const m = await globalThis.__3dheat.modules['ui/panels/autoLevel']();
        const it = (await m.catalogItems()).find((i) => i.kind === 'level' && new RegExp(`(^|/)${name}\\.glb$`, 'i').test(i.path));
        if (it) await m.loadCatalogLevel(it, true);
      }, levelName);
      await page.waitForFunction(() => !!globalThis.__3dheat.useStore.getState().level, null, { timeout: 240_000 });
    }
    await page.evaluate(() => globalThis.__3dheat.useStore.getState().patchTimeline({ mode: 'play', window: 'lifetime' }));
    await page.waitForTimeout(3000);
    const s = await store();
    return `${s.labels.length} sessions, teams ${s.teams.join('/')}`;
  });

  // FB12-M5: the rounds in sight, with next and previous and their keys.
  await step('the round picker shows the round played, and Next round plays the next one', async () => {
    const picker = page.locator('[data-testid=round-picker]');
    expect(await picker.isVisible(), 'no round picker in the Match tab');
    expect(await page.locator('[data-testid=round-stepper]').isVisible(), 'no round stepper by the timeline clock');
    const before = await store();
    const words = await page.locator('[data-testid=round-now]').textContent();
    expect(/\d+\D+\d+/.test(words ?? ''), `the picker says "${words}"`);
    await page.locator('[data-testid=round-next]').click();
    await page.waitForTimeout(800);
    const after = await store();
    expect(after.session !== before.session, 'the session did not change');
    const num = (l) => Number(/(\d+)\s*$/.exec(l)?.[1]);
    expect(num(after.labels[after.session]) === num(before.labels[before.session]) + 1, `${before.labels[before.session]} -> ${after.labels[after.session]}`);
    return `${before.labels[before.session]} -> ${after.labels[after.session]}`;
  });

  await step('Shift+Page Down and Shift+Page Up step the rounds', async () => {
    await page.mouse.click(1000, 450);
    const a = await store();
    await page.keyboard.press('Shift+PageDown');
    await page.waitForTimeout(600);
    const b = await store();
    await page.keyboard.press('Shift+PageUp');
    await page.waitForTimeout(600);
    const c = await store();
    expect(b.session !== a.session, 'Shift+Page Down did nothing');
    expect(c.session === a.session, 'Shift+Page Up did not come back');
    return `${a.labels[a.session]} -> ${b.labels[b.session]} -> ${c.labels[c.session]}`;
  });

  // FB12-M6: a side filter (CT/T), in the Match tab.
  await step('the Filters panel picks a side, and the replay shows only that side', async () => {
    const row = page.locator('[data-testid=filter-teams]');
    if (!(await row.isVisible())) await page.locator('[data-section="heat.filterPanel.title"] > header').first().click();
    expect(await row.isVisible(), 'no side row in the Filters panel');
    const only = row.locator('button', { hasText: /^Only / }).first();
    const label = (await only.textContent()).replace(/^Only /, '');
    await only.click();
    // Into the round, where its players are.
    await page.evaluate(() => {
      const s = globalThis.__3dheat.useStore.getState();
      s.seek(s.dataset.sessionStart[s.team.session] + 25);
    });
    await page.waitForTimeout(2000);
    const s = await store();
    const f = s.filters.find((x) => x.kind === 'teams');
    expect(f && f.allowed.length === 1 && s.teams[f.allowed[0]] === label, `filters ${JSON.stringify(s.filters)}`);
    const shown = await page.evaluate(async () => {
      const d = globalThis.__3dheat.useStore.getState().dataset;
      return [...new Set(globalThis.__3dheat_engine.liveTracks.map((tr) => d.teamLabels[d.personTeam?.[tr.person] ?? -1] ?? '?'))];
    });
    await page.screenshot({ path: path.join(OUT, 'side-filter.png') });
    expect(shown.length > 0 && shown.every((t) => t === label), `teams in the replay: ${shown.join(', ')}`);
    await row.locator('button', { hasText: /^All$/ }).click();
    await page.waitForTimeout(500);
    expect(!(await store()).filters.some((x) => x.kind === 'teams'), 'All did not clear the side filter');
    return `only ${label}: ${shown.join(', ')}`;
  });

  // FB12-M7 and M4: the caster cuts the level over the players, and names each once.
  await step('the caster cuts the level over the players it films and names each once', async () => {
    await page.locator('[data-section="insights.title"] > header').first().click();
    await page.waitForTimeout(600);
    await page.getByText('Caster', { exact: true }).first().click();
    await page.waitForTimeout(2500);
    const heads = page.locator('.ins-moments .ins-head');
    expect((await heads.count()) > 0, 'no caster moments');
    await heads.nth(Math.min(1, (await heads.count()) - 1)).click();
    // The camera flies there, then the moment plays: its tags show once the units are in the picture.
    await page
      .waitForFunction(() => [...document.querySelectorAll('.cast-tag')].some((e) => e.offsetParent && getComputedStyle(e).display !== 'none'), null, { timeout: 20_000, polling: 250 })
      .catch(() => {});
    await page.waitForTimeout(1000);
    const r = await page.evaluate(async () => {
      const frames = [];
      let last = performance.now();
      await new Promise((done) => {
        const tick = (now) => {
          frames.push(now - last);
          last = now;
          if (frames.length < 180) requestAnimationFrame(tick);
          else done();
        };
        requestAnimationFrame(tick);
      });
      frames.splice(0, 2);
      frames.sort((a, b) => a - b);
      const shown = (sel) => [...document.querySelectorAll(sel)].filter((e) => e.offsetParent && getComputedStyle(e).display !== 'none').map((e) => (e.firstChild?.textContent ?? e.textContent).trim());
      return { cut: globalThis.__3dheat_engine.subjectCut, tags: shown('.cast-tag'), labels: shown('.replay-label'), p99: frames[Math.floor(frames.length * 0.99)], max: frames[frames.length - 1] };
    });
    await page.screenshot({ path: path.join(OUT, 'caster-cut.png') });
    if (levelName) expect(Number.isFinite(r.cut), `no cut while filming (${r.cut})`);
    const twice = r.tags.filter((n) => n && r.labels.some((l) => l.split(' · ')[0] === n));
    expect(twice.length === 0, `named twice: ${twice.join(', ')}`);
    expect(r.tags.length > 0, 'no caster tag on screen');
    return `cut ${r.cut?.toFixed?.(1)}, tags ${r.tags.join('/')}, frames p99 ${r.p99.toFixed(1)} max ${r.max.toFixed(1)} ms`;
  });

  await step('stopping the caster gives the level back whole', async () => {
    await page.evaluate(async () => (await globalThis.__3dheat.modules['ui/insights/cinemaStore']()).stopCinema());
    await page.waitForTimeout(800);
    const cut = await page.evaluate(() => globalThis.__3dheat_engine.subjectCut);
    expect(cut === null, `cut ${cut}`);
  });

} catch (e) {
  failed++;
  console.log(`FAIL ${e instanceof Error ? e.message : e}`);
}
if (errors.length) {
  failed++;
  console.log(`FAIL page errors: ${errors.slice(0, 5).join(' | ')}`);
}
await browser.close();
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
