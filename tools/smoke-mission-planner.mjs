/**
 * The IL-2, Arma 3, Arma Reforger and DCS mission planners (docs/mission-planner.md)
 * in a real browser against the dev server, as a first-time user goes through
 * them: the Tactics tab, Open mission… with a mission of the game, the summary
 * dialog, the mission's level loaded where the levels folder has it, a small
 * plan (a unit told to attack an enemy, a new tank given a task, a zone made
 * bigger), Save as mission… into the mission (the dialog's changes and
 * warnings), the written file read back (its new unit, its tasks), opened and
 * saved again without a byte changing, then a new mission. Screenshots go to
 * tools/.smoke/. Fails on a console error or a step that is not as it should be.
 *
 * GAME=il2 | arma | reforger | dcs picks the game; MISSION=<a mission file>
 * uses that one (local only), else a small made-up mission. A zone drawn with
 * the zone tool must come back from the written mission too.
 *
 *   GAME=arma node tools/smoke-mission-planner.mjs [url]
 */
import { chromium } from './browser-guard.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = process.argv.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5273/';
const OUT = process.env.SMOKE_OUT ?? path.join(ROOT, 'tools/.smoke');
mkdirSync(OUT, { recursive: true });
const GAME = process.env.GAME ?? 'il2';

/** Each game: a made-up mission, the format the board gives it, the file names, the task the new tank gets, the tank. */
const GAMES = {
  il2: {
    format: 'il2-mission',
    accept: '.Mission',
    name: 'smoke.Mission',
    back: 'back.Mission',
    tank: 'pz-iv-g',
    task: 'defend',
    synth: () =>
      [
        '# Mission File Version = 1.0;',
        '',
        'Options',
        '{',
        '  LCName = 0;',
        '  Time = 9:15:0;',
        '  Date = 5.7.1943;',
        '  HMap = "graphics\\LANDSCAPE_Moscow_w\\height.hini";',
        '  GuiMap = "moscow-winter";',
        '  SeasonPrefix = "wi";',
        '  Countries',
        '  {',
        '    0 : 0;',
        '    101 : 1;',
        '    201 : 2;',
        '  }',
        '}',
        '',
        ...unit('Plane', 'Hawk Lead', 10, 11, 60000, 1500, 60000, 'Planes\\yak1s69', 'planes\\yak1s69\\yak1s69', 101),
        ...unit('Vehicle', 'Column', 30, 31, 61000, 150, 61500, 'vehicles\\pziv-g', 'vehicles\\pziv-g\\pziv-g', 201),
        'MCU_TR_MissionBegin',
        '{',
        '  Index = 20;',
        '  Targets = [21];',
        '  Objects = [];',
        '  XPos = 60100.000;',
        '  YPos = 0.000;',
        '  ZPos = 60000.000;',
        '}',
        '',
        'MCU_Timer',
        '{',
        '  Index = 21;',
        '  Targets = [22];',
        '  Objects = [];',
        '  XPos = 60100.000;',
        '  YPos = 0.000;',
        '  ZPos = 60050.000;',
        '  Time = 1;',
        '}',
        '',
        ...waypoint(22, 23, 62000, 60000),
        ...waypoint(23, 24, 62000, 63000),
        ...waypoint(24, null, 60000, 63000),
        '# end of file',
        '',
      ].join('\r\n'),
  },
  arma: {
    format: 'arma-sqm',
    accept: '.sqm',
    name: 'smoke.Altis/mission.sqm',
    back: 'mission.sqm',
    tank: 'm1a2-abrams',
    task: 'guard',
    synth: () =>
      [
        'version=54;',
        'class EditorData',
        '{',
        '\tclass ItemIDProvider',
        '\t{',
        '\t\tnextID=8;',
        '\t};',
        '};',
        'binarizationWanted=0;',
        'class Mission',
        '{',
        '\tclass Entities',
        '\t{',
        '\t\titems=3;',
        ...edenGroup(0, 'West', 'B_Soldier_TL_F', 1, [15000, 5, 15000], [[15200, 5, 15300], [15400, 5, 15600]], 2),
        ...edenGroup(1, 'East', 'O_Soldier_F', 5, [15600, 5, 15600], [], 6),
        '\t\tclass Item2',
        '\t\t{',
        '\t\t\tdataType="Marker";',
        '\t\t\tposition[]={15500,0,15500};',
        '\t\t\tname="area_1";',
        '\t\t\tmarkerType="ELLIPSE";',
        '\t\t\ttype="Empty";',
        '\t\t\ta=300;',
        '\t\t\tb=300;',
        '\t\t\tid=7;',
        '\t\t};',
        '\t};',
        '};',
        '',
      ].join('\r\n'),
  },
  reforger: {
    format: 'reforger-layer',
    accept: '.layer',
    name: 'smoke.layer',
    back: 'back.layer',
    tank: 'soldier',
    task: 'defend',
    synth: () =>
      [
        'SubScene {',
        ' Parent "{AAAA000000000001}worlds/Arland/Arland.ent"',
        '}',
        'SCR_AIGroup Alpha : "{84E5BBAB25EA23E5}Prefabs/Groups/BLUFOR/Group_US_FireTeam.et" {',
        ' coords 1000 20 2000',
        ' m_aStaticWaypoints {',
        '  "WP_A1" "WP_A2"',
        ' }',
        '}',
        'SCR_AIWaypoint WP_A1 : "{750A8D1695BD6998}Prefabs/AI/Waypoints/AIWaypoint_Move.et" {',
        ' coords 1100 20 2000',
        '}',
        'SCR_AIWaypoint WP_A2 : "{750A8D1695BD6998}Prefabs/AI/Waypoints/AIWaypoint_Move.et" {',
        ' coords 1200 20 2100',
        '}',
        'SCR_AIGroup Bravo : "{30ED11AA4F0D41E5}Prefabs/Groups/OPFOR/Group_USSR_FireGroup.et" {',
        ' coords 1300 20 2200',
        '}',
        'SCR_CaptureAndHoldArea Hill : "{11E28821DF729BEC}Prefabs/MP/Modes/CaptureAndHold/Areas/CaptureAndHoldArea_Minor.et" {',
        ' coords 1250 25 2150',
        ' TriggerShapeType 1',
        ' SphereRadius 60',
        '}',
        '',
      ].join('\n'),
  },
  dcs: {
    format: 'dcs-miz',
    accept: '.miz',
    name: 'smoke.miz',
    back: 'back.miz',
    tank: 'm1a2-abrams',
    task: 'defend',
    synth: () => {
      const pt = (x, y, alt, extra = '') => `{ ["x"] = ${x}, ["y"] = ${y}, ["alt"] = ${alt}, ["type"] = "Turning Point", ["action"] = "Turning Point", ["alt_type"] = "BARO", ["speed"] = 200, ["ETA"] = 0, ["ETA_locked"] = false, ["task"] = { ["id"] = "ComboTask", ["params"] = { ["tasks"] = {} } }${extra} }`;
      const mission = [
        'mission = {',
        '\t["theatre"] = "Caucasus",',
        '\t["start_time"] = 28800,',
        '\t["date"] = { ["Day"] = 3, ["Year"] = 2011, ["Month"] = 6 },',
        '\t["coalition"] = {',
        `\t\t["blue"] = { ["bullseye"] = { ["x"] = -280000, ["y"] = 640000 }, ["country"] = { [1] = { ["id"] = 2, ["name"] = "USA", ["plane"] = { ["group"] = { [1] = { ["groupId"] = 1, ["name"] = "Viper", ["task"] = "CAP", ["x"] = -280000, ["y"] = 640000, ["route"] = { ["points"] = { [1] = ${pt(-280000, 640000, 3000)}, [2] = ${pt(-270000, 650000, 6000)} } }, ["units"] = { [1] = { ["type"] = "F-16C_50", ["name"] = "Viper 1-1", ["unitId"] = 1, ["x"] = -280000, ["y"] = 640000, ["alt"] = 3000, ["heading"] = 0, ["skill"] = "High" } } } } } } } },`,
        `\t\t["red"] = { ["country"] = { [1] = { ["id"] = 0, ["name"] = "Russia", ["vehicle"] = { ["group"] = { [1] = { ["groupId"] = 2, ["name"] = "Tanks", ["task"] = "Ground Nothing", ["x"] = -275000, ["y"] = 645000, ["route"] = { ["points"] = { [1] = ${pt(-275000, 645000, 0, ', ["action"] = "Off Road"')} } }, ["units"] = { [1] = { ["type"] = "T-72B", ["name"] = "Tank 1", ["unitId"] = 2, ["x"] = -275000, ["y"] = 645000, ["heading"] = 0, ["skill"] = "Average" } } } } } } } },`,
        '\t\t["neutrals"] = { ["country"] = {} },',
        '\t},',
        '\t["triggers"] = { ["zones"] = {',
        '\t\t[1] = { ["name"] = "Hill", ["x"] = -276000, ["y"] = 644000, ["radius"] = 2000, ["zoneId"] = 1, ["type"] = 0, ["heading"] = 0, ["hidden"] = false, ["properties"] = {}, ["color"] = { [1] = 1, [2] = 1, [3] = 1, [4] = 0.15 } },',
        '\t\t[2] = { ["name"] = "Border", ["x"] = -278000, ["y"] = 648000, ["radius"] = 3000, ["zoneId"] = 2, ["type"] = 2, ["heading"] = 0, ["hidden"] = true, ["properties"] = {}, ["color"] = { [1] = 1, [2] = 1, [3] = 1, [4] = 0.15 }, ["verticies"] = { [1] = { ["x"] = -279000, ["y"] = 647000 }, [2] = { ["x"] = -277000, ["y"] = 647000 }, [3] = { ["x"] = -277000, ["y"] = 650000 }, [4] = { ["x"] = -279000, ["y"] = 650000 } } },',
        '\t} },',
        '}',
        '',
      ].join('\n');
      return storedZip({ mission, theatre: 'Caucasus' });
    },
  },
};

/** A zip of text files, stored (what a .miz may be). */
function storedZip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, 'utf8');
    const n = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(n.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(data.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(n.length, 28);
    dir.writeUInt32LE(offset, 42);
    local.push(head, n, data);
    central.push(dir, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

function unit(head, name, index, entity, x, y, z, script, model, country) {
  return [
    head,
    '{',
    `  Name = "${name}";`,
    `  Index = ${index};`,
    `  LinkTrId = ${entity};`,
    `  XPos = ${x}.000;`,
    `  YPos = ${y}.000;`,
    `  ZPos = ${z}.000;`,
    '  XOri = 0.00;',
    '  YOri = 90.00;',
    '  ZOri = 0.00;',
    `  Script = "LuaScripts\\WorldObjects\\${script}.txt";`,
    `  Model = "graphics\\${model}.mgm";`,
    `  Country = ${country};`,
    '  AILevel = 2;',
    '}',
    '',
    'MCU_TR_Entity',
    '{',
    `  Index = ${entity};`,
    '  Name = "entity";',
    '  Targets = [];',
    '  Objects = [];',
    `  XPos = ${x}.000;`,
    `  YPos = ${y}.200;`,
    `  ZPos = ${z}.000;`,
    `  MisObjID = ${index};`,
    '}',
    '',
  ];
}

function waypoint(index, next, x, z) {
  return ['MCU_Waypoint', '{', `  Index = ${index};`, `  Targets = [${next ?? ''}];`, '  Objects = [11];', `  XPos = ${x}.000;`, '  YPos = 1500.000;', `  ZPos = ${z}.000;`, '  Area = 500;', '  Speed = 360;', '  Priority = 1;', '}', ''];
}

function edenGroup(item, side, type, unitId, pos, wps, id) {
  const w = wps.flatMap((p, k) => [
    `\t\t\t\tclass Item${k + 1}`,
    '\t\t\t\t{',
    '\t\t\t\t\tdataType="Waypoint";',
    `\t\t\t\t\tposition[]={${p.join(',')}};`,
    '\t\t\t\t\ttype="Move";',
    `\t\t\t\t\tid=${unitId + 1 + k};`,
    '\t\t\t\t};',
  ]);
  return [
    `\t\tclass Item${item}`,
    '\t\t{',
    '\t\t\tdataType="Group";',
    `\t\t\tside="${side}";`,
    '\t\t\tclass Entities',
    '\t\t\t{',
    `\t\t\t\titems=${1 + wps.length};`,
    '\t\t\t\tclass Item0',
    '\t\t\t\t{',
    '\t\t\t\t\tdataType="Object";',
    '\t\t\t\t\tclass PositionInfo',
    '\t\t\t\t\t{',
    `\t\t\t\t\t\tposition[]={${pos.join(',')}};`,
    '\t\t\t\t\t};',
    `\t\t\t\t\tside="${side}";`,
    '\t\t\t\t\tflags=6;',
    `\t\t\t\t\tid=${unitId};`,
    `\t\t\t\t\ttype="${type}";`,
    '\t\t\t\t};',
    ...w,
    '\t\t\t};',
    '\t\t\tclass Attributes',
    '\t\t\t{',
    '\t\t\t};',
    `\t\t\tid=${id};`,
    '\t\t};',
  ];
}

const game = GAMES[GAME];
if (!game) throw new Error(`GAME=${GAME}: one of ${Object.keys(GAMES).join(', ')}`);

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2'],
});
const context = await browser.newContext({ viewport: { width: 1500, height: 950 }, acceptDownloads: true });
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
const shot = (name) => page.screenshot({ path: path.join(OUT, `planner-${GAME}-${name}.png`) });

/** A written mission read back in the page: its groups and their tasks. */
const readBack = (file) =>
  page.evaluate(
    async ([bytes, name]) => {
      const { readMission } = await globalThis.__3dheat.modules['tactics/missions']();
      const m = await readMission(name, new Uint8Array(bytes));
      return {
        groups: m.groups.map((g) => g.name),
        tasks: m.groups.flatMap((g) => g.route.flatMap((w) => (w.tasks ?? []).map((t) => `${g.name}:${t.kind ?? t.name}${t.target ? `>${t.target}` : ''}`))),
        refs: Object.fromEntries(m.groups.map((g) => [g.ref, g.name])),
        zones: m.places.filter((p) => p.kind === 'zone').map((p) => `${p.name}:${Math.round(p.radius ?? 0)}`),
        map: m.map,
      };
    },
    [[...readFileSync(file)], game.back],
  );

async function saveDialog(mode, file) {
  await page.getByRole('button', { name: 'Save as mission…' }).first().click();
  const dlg = page.locator('.mission-dialog');
  await dlg.waitFor();
  await dlg.locator('select').first().selectOption(GAME);
  if (mode === 'new') await dlg.locator('input[name=mission-base]').nth(1).check();
  await page
    .waitForFunction(() => !document.querySelector('.mission-dialog .dialog-actions .primary')?.hasAttribute('disabled'), null, { timeout: 30_000 })
    .catch(async (e) => {
      await shot(`save-${mode}-stuck`);
      throw new Error(`${e.message}; dialog: ${(await dlg.innerText()).replace(/\s+/g, ' ').slice(0, 400)}`);
    });
  const text = await dlg.innerText();
  await shot(`save-${mode}`);
  const [dl] = await Promise.all([page.waitForEvent('download'), dlg.locator('.dialog-actions .primary').click()]);
  await dl.saveAs(file);
  return { text, name: dl.suggestedFilename() };
}

try {
  await page.goto(url, { timeout: 240_000 });
  await page.waitForFunction(() => !!globalThis.__3dheat_engine && !!globalThis.__3dheat, null, { timeout: 240_000 });
  let missionPath = process.env.MISSION;
  if (!missionPath) {
    missionPath = path.join(OUT, `planner-${GAME}-${path.basename(game.name)}`);
    writeFileSync(missionPath, game.synth());
  }

  await step('the Tactics tab', async () => {
    await page.getByRole('tab', { name: /^Tactics/ }).click();
    await page.getByRole('button', { name: 'Open mission…' }).first().waitFor({ timeout: 30_000 });
  });

  await step(`Open mission… with a ${GAME} mission`, async () => {
    const input = page.locator(`input[type=file][accept*="${game.accept}"]`).first();
    // The board names the mission by its file (the world from an Arma mission's folder name).
    await input.setInputFiles({ name: process.env.MISSION ? path.basename(missionPath) : path.basename(game.name), mimeType: 'application/octet-stream', buffer: readFileSync(missionPath) });
    const dlg = page.locator('.dialog').first();
    await dlg.waitFor({ timeout: 60_000 });
    const text = await dlg.innerText();
    await shot('opened');
    // Under fog of war the board asks which side you play: the mission maker view (saving a whole mission needs it).
    const maker = page.getByRole('button', { name: /^Mission maker view/ });
    if (await maker.count()) await maker.first().click();
    else await dlg.locator('.dialog-head button').click();
    await page.waitForTimeout(500);
    for (const d of await page.locator('.dialog .dialog-head button').all()) await d.click().catch(() => undefined);
    const s = await page.evaluate(async () => {
      const { usePlanStore } = await globalThis.__3dheat.modules['state/planStore']();
      const p = usePlanStore.getState().plan;
      return { figures: p.figures.length, tasks: p.tasks.length, areas: p.areas.length, format: p.mission?.format };
    });
    expect(s.format === game.format, `opened as ${s.format}`);
    expect(s.figures > 0, 'no figures on the board');
    return `${s.figures} figures, ${s.tasks} tasks, ${s.areas} zones; dialog: ${text.replace(/\s+/g, ' ').slice(0, 200)}`;
  });

  await step("the mission's level", async () => {
    const ok = await page.waitForFunction(() => !!globalThis.__3dheat.useStore.getState().level, null, { timeout: 60_000 }).then(
      () => true,
      () => false,
    );
    await page.waitForTimeout(2000);
    await shot('level');
    return ok ? await page.evaluate(() => globalThis.__3dheat.useStore.getState().level?.name ?? 'level') : 'none loaded (no level of this map in the levels folder)';
  });

  let plan;
  await step(`a small plan: an attack on an enemy, a new tank told to ${game.task}, a zone made bigger`, async () => {
    plan = await page.evaluate(
      async ([tankKind, task]) => {
        const { usePlanStore } = await globalThis.__3dheat.modules['state/planStore']();
        const st = () => usePlanStore.getState();
        const p = st().plan;
        // A group's lead on that side, one with a route first (an empty vehicle takes no orders).
        const leads = (team) => p.figures.filter((f) => f.team === team && !/base|flag/.test(f.kind) && p.mission?.groups.some((g) => g.units[0]?.figure === f.id));
        const mine = (team) => leads(team).find((f) => p.arrows.some((a) => a.figure === f.id)) ?? leads(team)[0];
        const blue = mine('blue') ?? mine('blufor');
        const red = mine('red') ?? mine('opfor');
        const out = { blue: blue?.label, red: red?.label };
        if (blue && red) {
          st().select(blue.id);
          const id = st().addTask('attack');
          st().click({ ...red.keys[0] }, red.id);
          if (id) st().setTask(id, { target: red.id });
          out.attack = !!id;
        }
        const at = (red ?? blue ?? p.figures[0]).keys[0];
        const had = new Set(st().plan.figures.map((f) => f.id));
        st().setTool('place');
        st().setKind(tankKind);
        st().setTeam(blue?.team ?? 'blue');
        st().click({ x: at.x + 200, y: at.y, z: at.z + 200 }, null);
        st().setTool('select');
        const tank = st().plan.figures.find((f) => f.kind === tankKind && !had.has(f.id));
        out.tank = tank?.label;
        if (tank) {
          st().select(tank.id);
          out.task = !!st().addTask(task);
        }
        const z = st().plan.areas[0];
        if (z) {
          st().setAreaRadius(z.id, z.radius + 50);
          out.zone = `${z.label}:${Math.round(z.radius + 50)}`;
        }
        // A zone drawn with the zone tool: its middle, then a point on its edge.
        st().setTool('area');
        st().click({ x: at.x - 400, y: at.y, z: at.z - 400 }, null);
        st().click({ x: at.x - 400, y: at.y, z: at.z - 100 }, null);
        st().setTool('select');
        out.drawn = st().plan.areas.length > (z ? 1 : 0) ? 'Zone:300' : '';
        st().select(null);
        return out;
      },
      [game.tank, game.task],
    );
    expect(plan.tank, 'no tank placed');
    expect(plan.task, `no ${game.task} task`);
    return JSON.stringify(plan);
  });

  const patched = path.join(OUT, `planner-${GAME}-patched${path.extname(game.back)}`);
  await step('Save as mission… into the mission', async () => {
    const r = await saveDialog('patch', patched);
    const b = await readBack(patched);
    expect(b.groups.length > 0, 'nothing read back');
    expect(b.tasks.some((t) => t.startsWith(`${plan.tank}:`) || /:(defend|guard|cas|sweep|GUARD)/.test(t)), `no task of the new tank: ${b.tasks.join(', ')}`);
    if (plan?.attack) expect(b.tasks.some((t) => /:attack>/.test(t)), `no attack on a unit read back: ${b.tasks.join(', ')}`);
    if (plan?.zone) expect(b.zones.includes(plan.zone), `zone not resized: ${b.zones.join(', ')} (want ${plan.zone})`);
    expect(plan?.drawn && b.zones.includes(plan.drawn), `drawn zone not written: ${b.zones.join(', ')} (want ${plan?.drawn})`);
    return `${r.name}: tasks ${b.tasks.filter((t) => !/(roe|alarm)/.test(t)).slice(0, 8).join(', ')}; dialog: ${r.text.replace(/\s+/g, ' ').slice(0, 400)}`;
  });

  await step('the written mission opened again and saved: not a byte changes', async () => {
    const same = await page.evaluate(
      async ([bytes, name, which]) => {
        const ms = await globalThis.__3dheat.modules['tactics/missions']();
        const u = new Uint8Array(bytes);
        const m = await ms.readMission(name, u);
        const { planToMission } = await import('/src/tactics/missions/fromPlan.ts');
        const plan = planToMission(ms.missionToPlan(m));
        let out;
        if (which === 'il2') out = (await import('/src/tactics/missions/il2Write.ts')).writeIl2Mission(plan, u).bytes;
        else if (which === 'arma') out = (await (await import('/src/tactics/missions/armaWrite.ts')).writeArmaMission(plan, u)).bytes;
        else if (which === 'dcs') out = (await (await import('/src/tactics/missions/dcsWrite.ts')).writeDcsMiz(plan, u)).bytes;
        else out = (await import('/src/tactics/missions/reforgerWrite.ts')).writeReforgerLayer(plan, u).bytes;
        return out.length === u.length && out.every((b, i) => b === u[i]);
      },
      [[...readFileSync(patched)], game.back, GAME],
    );
    expect(same, 'the second save changed the file');
  });

  await step('Save as mission… as a new mission', async () => {
    const file = path.join(OUT, `planner-${GAME}-new${path.extname(game.back)}`);
    const r = await saveDialog('new', file);
    const b = await readBack(file);
    expect(b.groups.length > 0, 'no units');
    return `${r.name}: ${b.groups.length} groups, ${b.tasks.length} tasks, ${b.map}`;
  });

  await step('no console errors', async () => {
    expect(!errors.length, errors.slice(0, 5).join(' | '));
  });
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
