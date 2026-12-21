import { describe, expect, it } from 'vitest';
import { enfChild, enfHead, enfItems, parseEnfusion } from './enfusionText';
import { readReforgerLayer, reforgerLayer } from './reforger';
import { newReforgerText, patchReforgerText, writeReforgerLayer } from './reforgerWrite';
import { missionToPlan } from './index';
import { planToMission } from './fromPlan';
import { readPlan, routeOf } from '../plan';
import { planGame } from '../../data/frames';
import { turnedPlan } from '../../data/keptPlaces';

/** A small layer as the Workbench saves one; every name, number and resource id made up. */
const LAYER = `SubScene {
 Parent "{AAAA000000000001}worlds/Arland/Arland.ent"
}
SCR_AIGroup Alpha : "{AAAA000000000002}Prefabs/Groups/BLUFOR/Group_US_FireTeam.et" {
 coords 1000 20 2000
 angleY 90
 m_aStaticWaypoints {
  "WP_A1" "WP_A2" "WP_A3"
 }
}
SCR_AIWaypoint WP_A1 : "{AAAA000000000003}Prefabs/AI/Waypoints/AIWaypoint_Move.et" {
 coords 1100 20 2000
}
SCR_SearchAndDestroyWaypoint WP_A2 : "{AAAA000000000004}Prefabs/AI/Waypoints/AIWaypoint_SearchAndDestroy.et" {
 coords 1200 20 2100
 CompletionRadius 30
}
AIWaypointCycle WP_A3 : "{AAAA000000000005}Prefabs/AI/Waypoints/AIWaypoint_Cycle.et" {
 coords 1000 20 2100
}
Vehicle : "{AAAA000000000006}Prefabs/Vehicles/Wheeled/UAZ469/UAZ469_FIA.et" {
 coords 1500 22.5 2500
 angles 0 180 0
}
GenericEntity Outpost : "{AAAA000000000007}Prefabs/Compositions/Test/Outpost.et" {
 coords 3000 30 4000
 angleY 90
 {
  SCR_ChimeraCharacter Guard : "{AAAA000000000008}Prefabs/Characters/Factions/OPFOR/USSR_Army/Character_USSR_Rifleman.et" {
   coords 10 0 0
   angleY 0
  }
 }
}
SCR_SpawnPoint Spawn_East : "{AAAA000000000009}Prefabs/MP/Spawning/SpawnPoint_USSR.et" {
 coords 3100 30 4100
 m_sFaction "USSR"
}
GenericEntity SlotAI1 : "{AAAA00000000000A}Prefabs/Systems/ScenarioFramework/Components/SlotAI.et" {
 components {
  SCR_ScenarioFrameworkSlotAI "{AAAA00000000000B}" {
   m_sObjectToSpawn "{AAAA00000000000C}Prefabs/Groups/INDFOR/Group_FIA_FireTeam.et"
   m_WaypointSet SCR_ScenarioFrameworkWaypointSet "{AAAA00000000000D}" {
    m_aLayerName {
     "PatrolWps"
    }
   }
  }
 }
 coords 500 10 500
}
GenericEntity PatrolWps : "{AAAA00000000000E}Prefabs/Systems/ScenarioFramework/Components/Layer.et" {
 coords 600 10 600
 {
  GenericEntity SW1 : "{AAAA00000000000F}Prefabs/Systems/ScenarioFramework/Components/SlotWaypoint.et" {
   components {
    SCR_ScenarioFrameworkSlotWaypoint "{AAAA000000000010}" {
     m_Waypoint SCR_ScenarioFrameworkWaypointPatrol "{AAAA000000000011}" {
     }
    }
   }
   coords 0 0 100
  }
 }
}
`;

const planOf = (text = LAYER) => missionToPlan(readReforgerLayer(text, 'test.layer'));

describe('Enfusion entity text', () => {
  it('reads heads, lines, lists, child entities and spans', () => {
    const root = parseEnfusion('A x : "{1}p.et" {\n coords 1 2 3\n m_a + {\n  "p" "q"\n }\n {\n  B {\n   coords 0 0 0\n  }\n }\n}\n');
    const a = root.nodes[0];
    expect(enfHead(a)).toEqual({ cls: 'A', name: 'x', prefab: '{1}p.et' });
    expect(enfItems(enfChild(a, 'm_a'))).toEqual(['p', 'q']);
    expect(a.nodes.filter((n) => !n.head.length)[0].nodes[0].head[0].raw).toBe('B');
    expect(() => parseEnfusion('A {\n coords 1 2 3\n')).toThrow(/line 1/);
  });
});

describe('Arma Reforger tasks on groups and from the start', () => {
  const TWO = `SCR_AIGroup Alpha : "{AAAA000000000002}Prefabs/Groups/BLUFOR/Group_US_FireTeam.et" {
 coords 1000 20 2000
 m_aStaticWaypoints {
  "WP_A1"
 }
}
SCR_AIWaypoint WP_A1 : "{AAAA000000000003}Prefabs/AI/Waypoints/AIWaypoint_Move.et" {
 coords 1100 20 2000
}
SCR_AIGroup Bravo : "{AAAA000000000012}Prefabs/Groups/OPFOR/Group_USSR_FireGroup.et" {
 coords 1300 20 2000
}
`;
  it('writes an attack on a group as the waypoint naming it, a weapons state from the start as the group setting, and reads both back', () => {
    const p = planOf(TWO);
    const alpha = p.figures.find((f) => f.label === 'Alpha')!;
    const bravo = p.figures.find((f) => f.label === 'Bravo')!;
    p.tasks.push({ id: 'k1', step: 0, kind: 'attack', team: alpha.team, figures: [alpha.id], on: { step: 0, from: 1 }, target: bravo.id, label: 'hit' });
    p.tasks.push({ id: 'k2', step: 0, kind: 'roe', team: bravo.team, figures: [bravo.id], start: 0, state: 'hold', label: 'quiet' });
    const out = patchReforgerText(TWO, planToMission(p)).text;
    expect(out).toContain('SCR_EntityWaypoint WP_A1 : "{1B0E3436C30FA211}Prefabs/AI/Waypoints/AIWaypoint_Attack.et" {');
    expect(out).toMatch(/m_EntityWaypointParameters SCR_AIEntityWaypointParameters "\{[0-9A-F]{16}\}" \{\n {2}m_sEntityName "Bravo"\n }/);
    expect(out).toMatch(/components \{\n {2}SCR_AIGroupSettingsComponent "\{6260EB4E8D5C6608\}" \{\n {3}m_aDefaultSettings \{\n {4}SCR_AIGroupCombatModeSetting "\{[0-9A-F]{16}\}" \{\n {5}m_eCombatMode HOLD_FIRE/);
    const m = readReforgerLayer(out, 'test.layer');
    expect(m.groups[0].route[1].tasks?.[0]).toMatchObject({ kind: 'attack', target: 'n:Bravo' });
    expect(m.groups[1].route[0].tasks).toEqual([{ name: 'HOLD_FIRE', kind: 'roe', state: 'hold' }]);
    // Read back and saved again: the same text; the state changed: one value.
    const q = missionToPlan(m);
    expect(patchReforgerText(out, planToMission(q)).text).toBe(out);
    q.tasks.find((t) => t.kind === 'roe')!.state = 'free';
    const again = patchReforgerText(out, planToMission(q)).text;
    expect(again).toBe(out.replace('HOLD_FIRE', 'FIRE_AT_WILL'));
  });
});

describe('Arma Reforger layers', () => {
  it('reads groups, waypoints, vehicles, child entities, spawn points, Scenario Framework slots and the world', () => {
    const m = readReforgerLayer(LAYER, 'test.layer');
    expect(m.map).toBe('Arma Reforger: Arland');
    expect(m.groups.map((g) => [g.name, g.side, g.category])).toEqual([
      ['Alpha', 'blufor', 'infantry'],
      ['UAZ469_FIA', 'indep', 'ground'],
      ['Guard', 'opfor', 'infantry'],
      ['SlotAI1', 'indep', 'infantry'],
    ]);
    const alpha = m.groups[0];
    // North is the board's -z; facing east is a quarter turn.
    expect(alpha.units[0].at).toEqual({ x: 1000, y: 20, z: -2000 });
    expect(alpha.units[0].yaw).toBeCloseTo(Math.PI / 2);
    expect(alpha.route.map((w) => w.kind ?? '')).toEqual(['', 'Move', 'SearchAndDestroy', 'Cycle']);
    expect(alpha.route[2].tasks?.[0].kind).toBe('sweep');
    expect(alpha.route[3].tasks?.[0]).toMatchObject({ kind: 'patrol', pattern: 'loop' });
    expect(alpha.route[3].tasks?.[0].points).toHaveLength(3);
    // A child entity in its parent's frame: 10 m to the parent's right, the parent facing east, is 10 m south.
    expect(m.groups[2].units[0].at).toEqual({ x: 3000, y: 30, z: -3990 });
    expect(m.groups[3].route.map((w) => w.at)).toEqual([
      { x: 500, y: 10, z: -500 },
      { x: 600, y: 10, z: -700 },
    ]);
    expect(m.places).toEqual([{ name: 'Spawn_East', kind: 'marker', at: { x: 3100, y: 30, z: -4100 }, side: 'opfor', vis: ['opfor'] }]);
  });

  it('writes the layer back unchanged when the board is unchanged, CRLF too', () => {
    expect(patchReforgerText(LAYER, planToMission(planOf())).text).toBe(LAYER);
    const crlf = LAYER.replace(/\n/g, '\r\n');
    expect(patchReforgerText(crlf, planToMission(planOf(crlf))).text).toBe(crlf);
  });

  it('a plan kept from before the frame mark, its north +z, is turned as it is opened and writes the same layer', () => {
    const now = planOf();
    expect(now.game).toBe('arma');
    const { frame: _frame, ...old } = turnedPlan(now);
    const back = readPlan(JSON.stringify(old));
    expect(back.figures.map((g) => [g.keys[0].x, g.keys[0].z])).toEqual(now.figures.map((g) => [g.keys[0].x, g.keys[0].z]));
    expect(patchReforgerText(LAYER, planToMission(back)).text).toBe(LAYER);
    // Marked: as it is. On the level alone too; an Arma 3 plan never.
    expect(readPlan(JSON.stringify(now)).figures[0].keys[0].z).toBe(-2000);
    expect([planGame({ game: 'arma', level: 'Eden' }), planGame({ game: 'arma', level: 'Altis' }), planGame({ game: 'arma', level: 'Eden', mission: { format: 'arma-sqm', map: 'eden' } })]).toEqual(['arma-reforger', null, null]);
  });

  it('moves and turns units and waypoints, child entities in their parent frame', () => {
    const plan = planOf();
    const alpha = plan.figures.find((f) => f.label === 'Alpha')!;
    routeOf(plan, alpha.id, 0)!.points[2].x = 1250;
    const guard = plan.figures.find((f) => f.label === 'Guard')!;
    guard.keys[0] = { ...guard.keys[0], x: 3005, z: -3980, yaw: Math.PI };
    const uaz = plan.figures.find((f) => f.label === 'UAZ469_FIA')!;
    uaz.keys[0] = { ...uaz.keys[0], yaw: Math.PI / 2 };
    const r = patchReforgerText(LAYER, planToMission(plan));
    expect(r.summary.changed.sort()).toEqual(['Alpha', 'Guard', 'UAZ469_FIA']);
    const a = LAYER.split('\n');
    const b = r.text.split('\n');
    expect(a.length).toBe(b.length);
    expect(a.filter((l, i) => l !== b[i]).map((l) => l.trim().split(' ')[0])).toEqual(['coords', 'angles', 'coords', 'angleY']);
    const m = readReforgerLayer(r.text, 'x.layer');
    expect(m.groups[0].route[2].at.x).toBe(1250);
    expect(m.groups[2].units[0].at.x).toBeCloseTo(3005, 3);
    expect(m.groups[2].units[0].at.z).toBeCloseTo(-3980, 3);
    expect(m.groups[2].units[0].yaw).toBeCloseTo(Math.PI);
    expect(m.groups[1].units[0].yaw).toBeCloseTo(Math.PI / 2);
  });

  it('adds and takes out waypoints, groups and vehicles', () => {
    const plan = planOf();
    const alpha = plan.figures.find((f) => f.label === 'Alpha')!;
    const route = routeOf(plan, alpha.id, 0)!;
    // The Search and Destroy waypoint taken out, one added at the end.
    route.points.splice(2, 1);
    route.points.push({ x: 1400, y: 20, z: -2400 });
    plan.tasks = plan.tasks.filter((t) => t.kind !== 'sweep');
    for (const t of plan.tasks) if (t.on && t.on.from === 3) t.on = { ...t.on, from: 2 };
    plan.figures = plan.figures.filter((f) => f.label !== 'UAZ469_FIA');
    const layer = plan.layers.find((l) => l.name === 'OPFOR')!.id;
    plan.figures.push({ id: 'n1', kind: 'soldier', team: 'opfor', label: 'New squad', keys: { 0: { x: 100, y: 5, z: 100, yaw: 0 } }, from: 0, layer });
    const edited = { ...plan, arrows: [...plan.arrows, { id: 'na', step: 0, team: 'opfor', style: 'move' as const, points: [{ x: 100, y: 5, z: 100 }, { x: 300, y: 5, z: 100 }], figure: 'n1', layer }] };
    const r = patchReforgerText(LAYER, planToMission(edited));
    expect(r.summary.removed).toEqual(['UAZ469_FIA']);
    expect(r.summary.added).toEqual(['New_squad']);
    expect(r.text).not.toContain('WP_A2');
    expect(r.text).toContain('Group_USSR_FireGroup.et');
    const m = readReforgerLayer(r.text, 'x.layer');
    expect(m.groups.map((g) => g.name)).toEqual(['Alpha', 'Guard', 'SlotAI1', 'New_squad']);
    expect(m.groups[0].route.map((w) => w.kind ?? '')).toEqual(['', 'Move', 'Cycle', 'Move']);
    expect(m.groups[0].route[3].at).toEqual({ x: 1400, y: 20, z: -2400 });
    expect(m.groups[3].side).toBe('opfor');
    expect(m.groups[3].route[1].at).toEqual({ x: 300, y: 5, z: 100 });
    // The Scenario Framework's own logic stays.
    expect(r.text).toContain('m_aLayerName {');
  });

  it('gives a retasked waypoint its task prefab', () => {
    const plan = planOf();
    const sweep = plan.tasks.find((t) => t.kind === 'sweep')!;
    sweep.kind = 'defend';
    const r = patchReforgerText(LAYER, planToMission(plan));
    expect(r.text).toContain('SCR_DefendWaypoint WP_A2 : "{93291E72AC23930F}Prefabs/AI/Waypoints/AIWaypoint_Defend.et" {\n coords 1200 20 2100\n CompletionRadius 30');
  });

  it('makes a new layer for a world, refuses the binary form', async () => {
    const plan = { ...planOf(), mission: undefined };
    const { text, summary } = newReforgerText('Eden', planToMission(plan));
    expect(summary).toMatchObject({ mode: 'new', map: 'Eden' });
    const m = readReforgerLayer(text, 'new.layer');
    expect(m.groups.map((g) => g.category)).toEqual(['infantry', 'ground', 'infantry', 'infantry']);
    expect(m.groups[0].route).toHaveLength(4);
    const out = writeReforgerLayer(planToMission(plan), null, 'Eden');
    expect(new TextDecoder().decode(out.bytes)).toBe(text);
    await expect(reforgerLayer.read(new Uint8Array([0x45, 0x42, 0x49, 0x4e, 0, 0]), 'w.ent')).rejects.toThrow(/binary/);
  });
});

describe('board zones as Arma Reforger zone entities', () => {
  const ZONES = `SCR_AIGroup Alpha : "{AAAA000000000002}Prefabs/Groups/BLUFOR/Group_US_FireTeam.et" {
 coords 1000 20 2000
}
SCR_CaptureAndHoldArea Hill : "{AAAA000000000020}Prefabs/MP/Modes/CaptureAndHold/Areas/CaptureAndHoldArea_Minor.et" {
 coords 1500 40 2500
 TriggerShapeType 1
 SphereRadius 60
 DrawShape 0
}
GenericEntity Village : "{AAAA000000000021}Prefabs/Systems/ScenarioFramework/Components/Area.et" {
 components {
  SCR_ScenarioFrameworkArea "{AAAA000000000022}" {
   m_fAreaRadius 200
  }
 }
 coords 3000 10 3000
}
SCR_CharacterTriggerEntity Gate : "{AAAA000000000023}Prefabs/Systems/ScenarioFramework/Triggers/TriggerCharacterSlow.et" {
 coords 800 15 900
}
`;
  const zone = (p: ReturnType<typeof planOf>, label: string) => p.areas.find((a) => a.label === label)!;

  it('reads capture areas, Scenario Framework areas and triggers with their radius, and writes the layer back unchanged', () => {
    const p = planOf(ZONES);
    expect(zone(p, 'Hill').radius).toBe(60);
    expect(zone(p, 'Village').radius).toBe(200);
    // A trigger without its own radius: the stock trigger's 5 m.
    expect(zone(p, 'Gate').radius).toBe(5);
    expect(patchReforgerText(ZONES, planToMission(p)).text).toBe(ZONES);
  });

  it('moves and resizes each where the entity keeps its radius, height kept', () => {
    const p = planOf(ZONES);
    zone(p, 'Hill').centre = { x: 1550, y: 0, z: -2450 };
    zone(p, 'Hill').radius = 90;
    zone(p, 'Village').radius = 250;
    zone(p, 'Gate').radius = 25;
    const r = patchReforgerText(ZONES, planToMission(p));
    expect(r.summary.changed.sort()).toEqual(['Gate', 'Hill', 'Village']);
    expect(r.text).toContain(' coords 1550 40 2450\n TriggerShapeType 1\n SphereRadius 90\n');
    expect(r.text).toContain('   m_fAreaRadius 250\n');
    expect(r.text).toContain(' coords 800 15 900\n SphereRadius 25\n');
    const again = planOf(r.text);
    expect([zone(again, 'Hill').radius, zone(again, 'Village').radius, zone(again, 'Gate').radius]).toEqual([90, 250, 25]);
    expect(zone(again, 'Hill').centre).toMatchObject({ x: 1550, z: -2450 });
    expect(patchReforgerText(r.text, planToMission(again)).text).toBe(r.text);
  });

  it('writes a new zone as a trigger entity of its radius, read back as a zone', () => {
    const p = planOf(ZONES);
    p.areas.push({ id: 'a9', step: 0, team: p.teams[0].id, centre: { x: 4000, y: 12, z: -4100 }, radius: 75, label: 'Rally' });
    const r = patchReforgerText(ZONES, planToMission(p));
    expect(r.summary.added).toEqual(['Rally']);
    expect(r.text.endsWith('SCR_CharacterTriggerEntity Rally : "{47D49EA6A216CFD5}Prefabs/Systems/ScenarioFramework/Triggers/TriggerCharacterSlow.et" {\n coords 4000 12 4100\n SphereRadius 75\n}\n')).toBe(true);
    const again = planOf(r.text);
    expect(zone(again, 'Rally')).toMatchObject({ radius: 75, centre: { x: 4000, z: -4100 } });
    expect(patchReforgerText(r.text, planToMission(again)).text).toBe(r.text);
    // A new layer carries the zone too.
    expect(newReforgerText('Arland', planToMission(p)).text).toContain('SCR_CharacterTriggerEntity Rally');
  });
});
