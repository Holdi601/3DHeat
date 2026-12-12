import { beforeEach, describe, expect, it } from 'vitest';
import { BASE_LAYER, readPlan } from './plan';
import { usePlanStore } from '../state/planStore';
import { playableSides } from './fog';
import { sideOf, squadShade, squadsOf } from './teams';
import { gamePreset } from './games';
import { figureLabel } from './names';
import { CATALOG } from '../figures/catalog';

/**
 * Regression tests for teams and classes on the tactics board (user test
 * 2026-12-12): more than two sides, squads in shades of their side's colour
 * (T7), and soldiers and squads placed by class, each the figure of its
 * class (T8).
 */

const at = (x: number, z: number) => ({ x, y: 0, z });
const st = () => usePlanStore.getState();

beforeEach(() => {
  st().clear();
  usePlanStore.setState({ past: [], future: [], step: 0, tool: 'select', selected: null, selection: [], draft: null, activeLayer: BASE_LAYER, yaw: 0, squadPick: null, placeClass: null });
  st().setGame('battlefield');
  st().setTeam(st().plan.teams[0].id);
});

describe('sides and squads (T7)', () => {
  it('adds a third side of its own colour and squads in shades of their side', () => {
    const [blue] = st().plan.teams;
    const third = st().addTeam('Team 3');
    expect(st().plan.teams).toHaveLength(3);
    const c = st().plan.teams.find((t) => t.id === third)!.color;
    for (const t of st().plan.teams.filter((x) => x.id !== third)) expect(Math.hypot(...t.color.map((v, i) => v - c[i]))).toBeGreaterThan(0.2);
    const alpha = st().addSquad(blue.id);
    const bravo = st().addSquad(blue.id);
    const squads = squadsOf(st().plan, blue.id);
    expect(squads.map((s) => s.name)).toEqual(['Alpha', 'Bravo']);
    // Shades: apart from each other and from the side's colour, still the same hue family (blue the strongest channel).
    for (const s of squads) {
      expect(Math.hypot(...s.color.map((v, i) => v - blue.color[i]))).toBeGreaterThan(0.1);
      expect(s.color.indexOf(Math.max(...s.color))).toBe(blue.color.indexOf(Math.max(...blue.color)));
    }
    expect(squads[0].color).not.toEqual(squads[1].color);
    // A squad is on its side: for fog of war and the sides a player picks.
    expect(sideOf(st().plan, alpha)).toBe(blue.id);
    st().setTeam(bravo);
    st().setKind('soldier');
    st().click(at(0, 0), null);
    expect(st().plan.figures[0].team).toBe(bravo);
    expect(playableSides(st().plan).map((t) => t.id)).toEqual([blue.id]);
    // Saved and opened again it keeps its squads.
    const back = readPlan(JSON.stringify(st().plan));
    expect(back.teams.find((t) => t.id === bravo)!.parent).toBe(blue.id);
    // Undo takes a squad back out.
    st().undo();
    st().undo();
    expect(squadsOf(st().plan, blue.id)).toHaveLength(1);
  });

  it('moves units to another squad with their routes, and a removed squad hands its units back to its side', () => {
    const [blue] = st().plan.teams;
    const alpha = st().addSquad(blue.id);
    st().setTeam(blue.id);
    st().setKind('soldier');
    st().click(at(0, 0), null);
    const a = st().selected!;
    st().setTool('waypoints');
    st().click(at(0, 0), a);
    st().click(at(10, 0), null);
    st().finish();
    st().selectRefs([a], false);
    st().setSelectionTeam(alpha);
    expect(st().plan.figures[0].team).toBe(alpha);
    expect(st().plan.arrows[0].team).toBe(alpha);
    st().setTeam(alpha);
    st().removeTeam(alpha);
    expect(st().plan.teams.some((t) => t.id === alpha)).toBe(false);
    expect(st().plan.figures[0].team).toBe(blue.id);
    // A side with units on the board is not removed (nothing would be left to draw them in).
    st().removeTeam(blue.id);
    expect(st().plan.teams.some((t) => t.id === blue.id)).toBe(true);
  });

  it('keeps every squad shade a valid colour', () => {
    for (let i = 0; i < 12; i++) for (const v of squadShade([0.26, 0.55, 0.95], i)) expect(v >= 0 && v <= 1).toBe(true);
  });
});

describe('classes (T8)', () => {
  it('has a figure for every class of every game, and squads made of known classes', () => {
    for (const g of ['cs2', 'r6', 'battlefield', 'squad', 'arma', 'generic']) {
      const p = gamePreset(g);
      expect(p.id).toBe(g);
      expect(p.classes?.length).toBeGreaterThan(3);
      for (const c of p.classes!) expect(CATALOG[c.kind], `${g} ${c.id}`).toBeTruthy();
      for (const q of p.squads ?? []) for (const m of q.members) expect(p.classes!.some((c) => c.id === m), `${g} ${q.id} ${m}`).toBe(true);
      for (const grp of p.palette) for (const k of grp.items) expect(CATALOG[k], `${g} ${k}`).toBeTruthy();
    }
    // Siege's operators by name.
    expect(figureLabel(gamePreset('r6').palette[0].items[0])).not.toMatch(/^OP /);
  });

  it('places a soldier by class, named for it, and a whole squad as a new squad of the team', () => {
    st().setKind('anti-tank');
    st().setPlaceClass('engineer');
    st().click(at(0, 0), null);
    const f = st().plan.figures[0];
    expect(f.kind).toBe('anti-tank');
    expect(f.label).toBe('Engineer 1');
    const side = st().plan.teams[0];
    st().setSquadPick('bf-squad');
    expect(st().tool).toBe('place');
    st().click(at(50, 50), null);
    const squad = st().plan.teams.find((t) => t.parent === side.id)!;
    expect(squad).toBeTruthy();
    const members = st().plan.figures.filter((x) => x.team === squad.id);
    expect(members.map((m) => m.kind)).toEqual(['soldier', 'anti-tank', 'medic', 'sniper']);
    expect(members.map((m) => m.label)).toEqual(['Assault 1', 'Engineer 2', 'Support 3', 'Recon 4']);
    // Spread out round the click, none on another.
    for (let i = 0; i < members.length; i++)
      for (let j = i + 1; j < members.length; j++) {
        const a = members[i].keys[0];
        const b = members[j].keys[0];
        expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(1.5);
      }
    expect(st().selection).toHaveLength(4);
    expect(st().team).toBe(squad.id);
    // One squad placed: the next click places one soldier again.
    expect(st().squadPick).toBeNull();
  });
});
