/**
 * The War Thunder mission planner (docs/mission-planner.md) in a real browser
 * against the dev server, as a first-time user goes through it: the Tactics tab,
 * File > Open mission… with a War Thunder user mission, the summary dialog,
 * the mission's level loaded, a small plan made (a unit told to attack an
 * enemy, a new tank told to hold, a zone made bigger), File > Save as mission… for
 * War Thunder into the mission (the dialog's changes and warnings), the
 * written file read back (its units, its tasks as triggers in `p3d_plan`),
 * then a new mission on the same level. Screenshots go to tools/.smoke/.
 * Fails on a console error or a step that is not as it should be.
 *
 * WT_MISSION=<a text .blk user mission> uses that one (local only); without
 * it a made-up mission on the first War Thunder level of the levels folder.
 *
 *   node tools/smoke-wt-planner.mjs [url]
 */
import { chromium } from './browser-guard.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = process.argv.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5273/';
const OUT = path.join(ROOT, 'tools/.smoke');
mkdirSync(OUT, { recursive: true });

/** A made-up user mission on `level`: a Blue flight, a Red column, a zone. */
const synth = (level) => `selected_tag:t=""
bin_dump_file:t=""
mission_settings{
  player{
    army:i=1
    wing:t="hawk"
  }
  mission{
    level:t="levels/${level}.bin"
    type:t="singleMission"
    environment:t="Day"
    weather:t="clear"
  }
}
triggers{
  isCategory:b=yes
  is_enabled:b=yes
}
units{
  armada{
    name:t="hawk"
    tm:m=[[1.0, 0.0, 0.0] [0.0, 1.0, 0.0] [0.0, 0.0, 1.0] [0.0, 1500.0, 0.0]]
    unit_class:t="bf-109f-4"
    props{
      army:i=1
      count:i=2
      attack_type:t="fire_at_will"
    }
    way{
      hawk_wp_01{
        type:t="normal"
        tm:m=[[1.0, 0.0, 0.0] [0.0, 1.0, 0.0] [0.0, 0.0, 1.0] [2000.0, 1500.0, 2000.0]]
        props{
          speed:r=360.0
        }
      }
    }
  }
  tankModels{
    name:t="column"
    tm:m=[[1.0, 0.0, 0.0] [0.0, 1.0, 0.0] [0.0, 0.0, 1.0] [2000.0, 20.0, 2500.0]]
    unit_class:t="germ_pzkpfw_V_ausf_d_panther"
    props{
      army:i=2
      count:i=3
    }
    way{
    }
  }
}
areas{
  target_zone{
    type:t="Sphere"
    tm:m=[[300.0, 0.0, 0.0] [0.0, 300.0, 0.0] [0.0, 0.0, 300.0] [2000.0, 20.0, 2500.0]]
  }
}
`;

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2'],
});
const context = await browser.newContext({
  viewport: { width: 1500, height: 950 },
  acceptDownloads: true,
});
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
  }
}
const expect = (cond, what) => {
  if (!cond) throw new Error(what);
};
/** A written mission read back in the page: its groups, its tasks, the board's triggers. */
const readBack = (file) =>
  page.evaluate(
    async (bytes) => {
      const { readMission } = await globalThis.__3dheat.modules['tactics/missions']();
      const m = await readMission('back.blk', new Uint8Array(bytes));
      const text = new TextDecoder().decode(new Uint8Array(bytes));
      return {
        groups: m.groups.map((g) => g.name),
        tasks: m.groups.flatMap((g) => g.route.flatMap((w) => (w.tasks ?? []).map((t) => `${g.name}:${t.kind ?? t.name}${t.target ? `>${t.target}` : ''}`))),
        folder: /^\s*p3d_plan\{/m.test(text),
        triggers: (text.match(/3DHeat plan /g) ?? []).length,
        map: m.map,
      };
    },
    [...readFileSync(file)],
  );

async function saveDialog(mode, file) {
  await page.getByRole('button', { name: 'Save as mission…' }).click();
  const dlg = page.locator('.mission-dialog');
  await dlg.waitFor();
  await dlg.locator('select').first().selectOption('wt');
  if (mode === 'new') await dlg.locator('input[name=mission-base]').nth(1).check();
  await page
    .waitForFunction(() => !document.querySelector('.mission-dialog .dialog-actions .primary')?.hasAttribute('disabled'), null, { timeout: 30_000 })
    .catch(async (e) => {
      await page.screenshot({ path: path.join(OUT, `wt-planner-save-${mode}-stuck.png`) });
      throw new Error(`${e.message}; dialog: ${(await dlg.innerText()).replace(/\s+/g, ' ').slice(0, 400)}`);
    });
  const text = await dlg.innerText();
  await page.screenshot({
    path: path.join(OUT, `wt-planner-save-${mode}.png`),
  });
  const [dl] = await Promise.all([page.waitForEvent('download'), dlg.locator('.dialog-actions .primary').click()]);
  await dl.saveAs(file);
  return { text, name: dl.suggestedFilename() };
}

try {
  await page.goto(url, { timeout: 240_000 });
  await page.waitForFunction(() => !!globalThis.__3dheat_engine && !!globalThis.__3dheat, null, { timeout: 240_000 });
  const cat = await page.evaluate(async () => (await fetch('/__heat3d/catalog')).json().catch(() => null));
  const wtLevels = (cat?.items ?? []).filter((i) => i.kind === 'level' && /^(warthunder|war ?thunder)$/i.test(i.game)).map((i) => i.name);
  let missionPath = process.env.WT_MISSION;
  if (!missionPath) {
    missionPath = path.join(OUT, 'wt-planner-synth.blk');
    writeFileSync(missionPath, synth(wtLevels[0] ?? 'test_level'));
  }
  const missionName = path.basename(missionPath);

  await step('the Tactics tab', async () => {
    await page.getByRole('tab', { name: /^Tactics/ }).click();
    await page.getByRole('button', { name: 'Open mission…' }).waitFor({ timeout: 30_000 });
  });

  await step('File > Open mission… with a War Thunder user mission', async () => {
    await page.locator('input[type=file][accept*=".blk"]').first().setInputFiles(missionPath);
    const dlg = page.locator('.dialog').first();
    await dlg.waitFor({ timeout: 30_000 });
    const text = await dlg.innerText();
    await page.screenshot({ path: path.join(OUT, 'wt-planner-opened.png') });
    await dlg.locator('.dialog-head button').click();
    const s = await page.evaluate(async () => {
      const { usePlanStore } = await globalThis.__3dheat.modules['state/planStore']();
      const p = usePlanStore.getState().plan;
      return {
        figures: p.figures.length,
        tasks: p.tasks.length,
        areas: p.areas.length,
        format: p.mission?.format,
      };
    });
    expect(s.format === 'wt-blk', `opened as ${s.format}`);
    expect(s.figures > 0, 'no figures on the board');
    return `${s.figures} figures, ${s.tasks} tasks, ${s.areas} zones; dialog: ${text.replace(/\s+/g, ' ').slice(0, 160)}`;
  });

  await step("the mission's level is loaded", async () => {
    if (!wtLevels.length) return 'skipped: no War Thunder level in the levels folder';
    await page.waitForFunction(() => !!globalThis.__3dheat.useStore.getState().level, null, { timeout: 120_000 });
    await page.waitForTimeout(3000);
    await page.screenshot({ path: path.join(OUT, 'wt-planner-level.png') });
    return await page.evaluate(() => globalThis.__3dheat.useStore.getState().level?.name ?? 'level');
  });

  let plan;
  await step('a small plan: an attack on an enemy, a new tank that holds, a zone made bigger', async () => {
    plan = await page.evaluate(async () => {
      const { usePlanStore } = await globalThis.__3dheat.modules['state/planStore']();
      const st = () => usePlanStore.getState();
      const p = st().plan;
      const blue = p.figures.find((f) => f.team === 'blue' && !/ \d+$/.test(f.label) && !/base|flag/.test(f.kind));
      const red = p.figures.find((f) => f.team === 'red' && !/ \d+$/.test(f.label) && !/base|flag/.test(f.kind));
      const out = { blue: blue?.label, red: red?.label };
      // The task picker's Attack for the selected figure, aimed at the enemy (what the picker and a click on it do).
      if (blue && red) {
        st().select(blue.id);
        const id = st().addTask('attack');
        // Its point: a click on the enemy; then the enemy picked as its target.
        st().click({ ...red.keys[0] }, red.id);
        if (id) st().setTask(id, { target: red.id });
        out.attack = !!id;
      }
      // A new tank from the palette, placed near the first figure, told to hold.
      const at = (red ?? blue ?? p.figures[0]).keys[0];
      st().setTool('place');
      st().setKind('m1a2-abrams');
      st().setTeam('blue');
      st().click({ x: at.x + 200, y: at.y, z: at.z + 200 }, null);
      st().setTool('select');
      const tank = st().plan.figures.find((f) => f.kind === 'm1a2-abrams');
      out.tank = !!tank;
      if (tank) {
        st().select(tank.id);
        out.hold = !!st().addTask('hold');
      }
      // The first zone made bigger (its radius handle).
      const z = st().plan.areas[0];
      if (z) {
        st().setAreaRadius(z.id, z.radius + 50);
        out.zone = z.label;
      }
      st().select(null);
      return out;
    });
    expect(plan.tank, 'no tank placed');
    return JSON.stringify(plan);
  });

  const patched = path.join(OUT, 'wt-planner-patched.blk');
  await step('File > Save as mission… for War Thunder, into the mission', async () => {
    const r = await saveDialog('patch', patched);
    const b = await readBack(patched);
    expect(b.folder, 'no p3d_plan trigger folder');
    expect(
      b.groups.some((g) => /abrams|M1A2|tank/i.test(g)),
      `no new tank among ${b.groups.join(', ')}`,
    );
    if (plan?.attack)
      expect(
        b.tasks.some((t) => t.startsWith(`${plan.blue}:attack>`)),
        `no attack read back: ${b.tasks.join(', ')}`,
      );
    expect(
      b.tasks.some((t) => /:hold$/.test(t)),
      `no hold read back: ${b.tasks.join(', ')}`,
    );
    return `${r.name}: ${b.triggers} triggers; tasks ${b.tasks
      .filter((t) => !/roe$/.test(t))
      .slice(0, 6)
      .join(', ')}; dialog: ${r.text.replace(/\s+/g, ' ').slice(0, 300)}`;
  });

  await step('the written mission opened again and saved: not a byte changes', async () => {
    const same = await page.evaluate(
      async (bytes) => {
        const ms = await globalThis.__3dheat.modules['tactics/missions']();
        const u = new Uint8Array(bytes);
        const m = await ms.readMission('back.blk', u);
        const { planToMission } = await import('/src/tactics/missions/fromPlan.ts');
        const { writeWtBlk } = await import('/src/tactics/missions/wtWrite.ts');
        const out = writeWtBlk(planToMission(ms.missionToPlan(m)), u).bytes;
        return out.length === u.length && out.every((b, i) => b === u[i]);
      },
      [...readFileSync(patched)],
    );
    expect(same, 'the second save changed the file');
  });

  await step('File > Save as mission… as a new mission on the level', async () => {
    const file = path.join(OUT, 'wt-planner-new.blk');
    const r = await saveDialog('new', file);
    const b = await readBack(file);
    expect(b.groups.length > 0, 'no units');
    return `${r.name}: ${b.groups.length} units, ${b.triggers} triggers, ${b.map}`;
  });

  await step('no console errors', async () => {
    expect(!errors.length, errors.slice(0, 5).join(' | '));
  });
  console.log(`mission: ${missionName}`);
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
