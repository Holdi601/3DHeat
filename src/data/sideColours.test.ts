import { afterEach, describe, expect, it } from 'vitest';
import {
  activeTeamSlots,
  isNeutralTeam,
  noteTeamSides,
  rgbToCss,
  setActiveTeams,
  setTeamPaletteId,
  srgbToOklab,
  teamBaseColor,
  teamCss,
  teamFieldColor,
  teamHeatColor,
  teamMemberColor,
  teamNeutralColor,
  teamPaletteColor,
  teamPaletteId,
  teamPaletteIndex,
  teamPaletteLab,
  teamSlots,
  TEAM_PALETTE_IDS,
  TEAM_PALETTES,
  unitColor,
  type SideColour,
} from '../render/colors';
import { useStore } from '../state/store';
import { TEAM_HUES, type AttributeColumn, type Dataset } from '../state/types';
import { sideOfName, sidesOfTeams } from './sideColours';

/**
 * The team names every converter, recorder and reader writes, as they write them, and the colour each is known by.
 * A dash: no side by its name, so the colour of its place in the list.
 */
const WRITTEN: Record<string, Record<string, SideColour | '-'>> = {
  'CS2 demos': { CT: 'blue', T: 'gold', '': '-' },
  'Deadlock demos': { Amber: 'gold', Sapphire: 'blue', Neutral: 'grey', '': '-' },
  'Dota 2 replays': { Radiant: 'green', Dire: 'red', '4': '-', '5': '-' },
  'Ready or Not replays': { '0': '-', '1': '-', '2': '-', '3': '-' },
  'War Thunder replays': { '1': '-', '2': '-', '': '-' },
  'War Thunder watcher': { friendly: 'blue', enemy: 'red' },
  'World of Warships replays': { ally: 'blue', enemy: 'red' },
  'World of Tanks, Squad, Rainbow Six replays': { '1': '-', '2': '-' },
  'Rainbow Six roles': { attack: 'red', defence: 'blue' },
  'Arma 3 (OCAP)': { WEST: 'blue', EAST: 'red', GUER: 'green', CIV: 'violet', GLOBAL: '-' },
  'Arma Reforger recorder': { US: 'blue', USSR: 'red', FIA: 'green', CIV: 'violet' },
  'DCS and IL-2 recorders': { Blue: 'blue', Red: 'red', Neutral: 'grey' },
  'Tacview files, X-Plane recorder': { Allies: 'blue', Enemies: 'red', Neutrals: 'grey', Neutral: 'grey' },
  'League of Legends watcher': { ORDER: 'blue', CHAOS: 'red' },
  'Screen capture': { own: 'blue' },
  'Names as other tools and level files write them': {
    BLUFOR: 'blue',
    OPFOR: 'red',
    Independent: 'green',
    INDFOR: 'green',
    Civilian: 'violet',
    Axis: 'red',
    Attackers: 'red',
    Defenders: 'blue',
    Attacking: '-',
    'Counter-Terrorists': 'blue',
    counter_terrorist: 'blue',
    Terrorists: 'gold',
    'Team Blue': 'blue',
    'Red Team': 'red',
    'The Allies': 'blue',
    'Natus Vincere': '-',
    'Blue Jays': '-',
  },
};

const column = (name: string, values: string[]): AttributeColumn => {
  const categories = [...new Set(values)];
  return { name, kind: 'category', data: Uint8Array.from(values, (v) => categories.indexOf(v)), categories, min: 0, max: categories.length - 1 };
};

/** Rows of the given teams, with columns beside them. */
function teams(rows: string[], columns: Record<string, string[] | number[]> = {}, labels = [...new Set(rows)]): Dataset {
  const attrs = Object.entries(columns).map(([name, v]) =>
    typeof v[0] === 'number' ? { name, kind: 'number' as const, data: Float32Array.from(v as number[]), min: 0, max: 2 } : column(name, v as string[]),
  );
  return { count: rows.length, teamLabels: labels, teamId: Uint16Array.from(rows, (r) => labels.indexOf(r)), attrs } as unknown as Dataset;
}

const coloursOf = (d: Dataset) => sidesOfTeams(d).map((s) => s?.colour ?? '-');

/** The colours of a list of teams as the page draws them, sides known. */
function shown(d: Dataset): string[] {
  noteTeamSides(d.teamLabels, sidesOfTeams(d));
  setActiveTeams(d.teamLabels);
  return d.teamLabels.map((_, i) => teamCss(i));
}

const css = (i: number) => rgbToCss(teamPaletteColor(i));

const palette = teamPaletteId();
afterEach(() => {
  setActiveTeams(null);
  setTeamPaletteId(palette);
});

describe('the side a team name means', () => {
  for (const [from, names] of Object.entries(WRITTEN))
    it(from, () => {
      for (const [name, colour] of Object.entries(names)) expect(sideOfName(name)?.colour ?? '-', name).toBe(colour);
    });
});

describe('what the recording states', () => {
  it('a flight recording whose Allies are the red side', () => {
    const rows = ['Allies', 'Enemies', 'Neutrals', 'Allies', 'Enemies'];
    expect(coloursOf(teams(rows, { Color: ['Red', 'Blue', 'Grey', 'Red', 'Blue'] }))).toEqual(['red', 'blue', 'grey']);
    // The same by the declared side alone, where the Color column was left out.
    expect(coloursOf(teams(rows, { mapSide: [2, 1, 0, 2, 1], mapSideFrom: ['declared', 'declared', 'unknown', 'declared', 'declared'] }))).toEqual(['red', 'blue', 'grey']);
    // A side of the map nobody declared says nothing about the colour.
    expect(coloursOf(teams(rows, { mapSide: [2, 1, 0, 2, 1], mapSideFrom: ['spawn', 'spawn', 'unknown', 'spawn', 'spawn'] }))).toEqual(['blue', 'red', 'grey']);
  });

  it('a name that means one side is that side, whatever the colour column says', () => {
    expect(coloursOf(teams(['Blue', 'Red', 'x'], { Color: ['Red', 'Blue', 'Green'] }))).toEqual(['blue', 'red', 'green']);
  });

  it('rows that do not agree state nothing', () => {
    expect(coloursOf(teams(['Allies', 'Allies', 'Enemies'], { Color: ['Red', 'Blue', 'Blue'] }))).toEqual(['blue', 'blue']);
  });

  it('teams numbered by their side of the map take the side their rows had', () => {
    const cs = teams(['1', '2', '1', '2'], { teamRaw: ['T', 'CT', 'T', 'CT'] });
    expect(coloursOf(cs)).toEqual(['gold', 'blue']);
    // A side that was one team here and the other there is neither.
    expect(coloursOf(teams(['1', '2', '1', '2'], { teamRaw: ['T', 'CT', 'CT', 'T'] }))).toEqual(['-', '-']);
    expect(coloursOf(teams(['1', '2'], { teamRaw: ['4711', '815'] }))).toEqual(['-', '-']);
  });
});

describe('the colours of teams', () => {
  const sidesOf = (labels: string[]) => labels.map(sideOfName);

  it('do not go by the order of the names', () => {
    for (const id of TEAM_PALETTE_IDS) {
      setTeamPaletteId(id);
      const a = shown(teams(['Blue', 'Red']));
      expect(shown(teams(['Red', 'Blue'])), id).toEqual([a[1], a[0]]);
    }
    setTeamPaletteId('strong');
    expect(shown(teams(['Red', 'Blue']))).toEqual([css(1), css(0)]);
  });

  it('stay as they were where no team is named after a side', () => {
    for (const labels of [['1', '2'], ['4711', '815', '33'], ['0', '1', '2'], [], [''], ['Neutral'], ['', 'Neutral']]) {
      for (const id of TEAM_PALETTE_IDS) expect(teamSlots(labels, sidesOf(labels), id)).toBeNull();
    }
    setTeamPaletteId('soft');
    const d = teams(['1', '2']);
    expect(shown(d)).toEqual([css(0), css(1)]);
    expect(teamPaletteIndex()).toBe(0);
    expect(teamFieldColor(0, d.teamLabels)).toEqual(teamHeatColor(0, 2));
  });

  it('leave an unnamed team the colour of its place, or the next one free', () => {
    // Place 1 (red) is free here; place 0 is Blue's.
    expect([...teamSlots(['Blue', 'Wolves'], sidesOf(['Blue', 'Wolves']), 'strong')!]).toEqual([1, 2]);
    expect([...teamSlots(['Wolves', 'Blue'], sidesOf(['Wolves', 'Blue']), 'strong')!]).toEqual([2, 1]);
    // Spellings of one side share its colour; another side of the same colour takes the next free.
    const l = ['Attack', 'Attackers', 'East', 'Neutral', ''];
    expect([...teamSlots(l, sidesOf(l), 'strong')!]).toEqual([2, 2, 3, -1, -1]);
    // More teams than colours: the ones left over go by their place alone.
    const many = Array.from({ length: 40 }, (_, i) => (i === 39 ? 'Blue' : `squad ${i}`));
    const slots = [...teamSlots(many, sidesOf(many), 'strong')!];
    expect(slots[39]).toBe(1);
    const used = slots.filter((s) => s > 0);
    expect(new Set(used).size).toBe(TEAM_PALETTES.strong.length);
    expect(used.length).toBe(TEAM_PALETTES.strong.length);
    expect(slots.filter((s) => s === 0).length).toBe(40 - used.length);
  });

  it('are the same in lists, units and heat, and grey for neutrals', () => {
    for (const id of TEAM_PALETTE_IDS) {
      setTeamPaletteId(id);
      const d = teams(['Red', 'Neutrals', 'Blue']);
      shown(d);
      expect(teamBaseColor(1)).toEqual(teamNeutralColor());
      expect(isNeutralTeam(d.teamLabels, 1)).toBe(true);
      expect(isNeutralTeam(d.teamLabels, 0)).toBe(false);
      const unit = (p: number) => unitColor({ teamLabels: d.teamLabels, personTeam: [0, 1, 2] }, p, 1);
      expect(unit(0)).toEqual(teamMemberColor(0, 0, 1));
      // The heat's table and its legend: the palette's own colour, or soft's hue at the heat's lightness.
      const slots = activeTeamSlots()!;
      const { lab, starts } = teamPaletteLab();
      for (const t of [0, 2]) {
        const [L, a, b] = lab[starts[teamPaletteIndex()] + slots[t] - 1];
        const legend = srgbToOklab(teamFieldColor(t, d.teamLabels));
        [L, a, b].forEach((v, k) => expect(legend[k], `${id} ${t}`).toBeCloseTo(v, 3));
        const base = srgbToOklab(teamBaseColor(t));
        const turn = Math.atan2(base[2], base[1]) - Math.atan2(b, a);
        expect(Math.cos(turn), `${id} ${t}`).toBeGreaterThan(0.99);
      }
      expect(teamFieldColor(1, d.teamLabels)).toEqual(teamNeutralColor());
    }
    expect(TEAM_HUES.length).toBe(teamPaletteLab().lengths[TEAM_PALETTE_IDS.length]);
  });

  it('keep opposing sides apart in every palette', () => {
    const pairs = [['Blue', 'Red'], ['CT', 'T'], ['Radiant', 'Dire'], ['Amber', 'Sapphire'], ['WEST', 'EAST', 'GUER', 'CIV']];
    for (const id of TEAM_PALETTE_IDS) {
      setTeamPaletteId(id);
      for (const labels of pairs) {
        const d = teams(labels);
        shown(d);
        const lab = labels.map((_, i) => srgbToOklab(teamFieldColor(i, d.teamLabels)));
        for (let i = 0; i < lab.length; i++)
          for (let j = i + 1; j < lab.length; j++) expect(100 * Math.hypot(...lab[i].map((v, k) => v - lab[j][k])), `${id} ${labels[i]} ${labels[j]}`).toBeGreaterThan(9);
      }
    }
  });

  it('follow the data the store shows', () => {
    setTeamPaletteId('strong');
    useStore.setState({ dataset: teams(['Red', 'Blue']) });
    expect(teamCss(0)).toBe(css(1));
    useStore.setState({ dataset: teams(['1', '2']) });
    expect(teamCss(0)).toBe(css(0));
    useStore.setState({ dataset: null });
    expect(activeTeamSlots()).toBeNull();
  });
});
