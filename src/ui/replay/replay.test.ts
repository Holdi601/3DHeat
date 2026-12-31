import { describe, expect, it } from 'vitest';
import { braa, useReplayStore } from '../../state/replayStore';
import { linesOf } from './EventList';
import { defaultEventKinds, defaultKindsOf, eventBurstsSteps, eventKinds, eventRows, eventWords, markedInView, markerWords, trackName, wholeEvent } from './replayData';
import { teamName } from './replayView';
import { personAt, prettyVehicle, sortUnits, unitsOf } from './units';
import { allFields, formatValue } from './fields';
import { matchesOf } from '../../match/matches';
import { pickMatches } from '../../match/pick';
import { buildOverlay, isOverlay, overlayGroups } from '../../match/overlay';
import { useStore } from '../../state/store';
import { has } from '../../i18n';
import type { Dataset } from '../../state/types';
import { PRESET_UNITS } from '../../units/units';
import { deriveHeights } from '../../state/lineage';
import { positionRows } from '../../data/positionRows';
import { autoBookmarks } from './bookmarks';

describe('debrief', () => {
  it('reads bearing, range and height from one track to another, north being -z', () => {
    const m = braa({ x: 0, y: 1000, z: 0 }, { x: 1000, y: 1500, z: -1000 });
    expect(m.bearing).toBeCloseTo(45);
    expect(m.ground).toBeCloseTo(Math.SQRT2 * 1000);
    expect(m.dy).toBe(500);
    expect(braa({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 10 }).bearing).toBeCloseTo(180);
    expect(braa({ x: 0, y: 0, z: 0 }, { x: -10, y: 0, z: 0 }).bearing).toBeCloseTo(270);
  });

  it('names tracks without Tacview ids, and an unmanned one by its type', () => {
    const d = { personLabels: ['Viper 1 (F-16C_50) #101', '(T-90A) #401', 'player7'] } as unknown as Dataset;
    expect(trackName(d, 0, 0)).toBe('Viper 1 (F-16C_50)');
    expect(trackName(d, 1, 0)).toBe('T-90A');
    expect(trackName(d, 2, 0)).toBe('player7');
  });

  it('names no team for a number below zero (Squad bots read "-1")', () => {
    const d = { teamLabels: ['-1', '1', 'Blue'] } as unknown as Dataset;
    expect([0, 2].map((k) => teamName(d, k))).toEqual(['', 'Blue']);
    expect(teamName(d, 1)).toContain('1');
  });

  it('finds the event rows in time order', () => {
    const d = {
      count: 4,
      time: new Float32Array([3, 1, 2, 0]),
      personId: new Uint32Array([0, 1, 1, 0]),
      attrs: [{ name: 'Event', kind: 'category', data: new Uint32Array([1, 0, 2, 0]), min: 0, max: 2, categories: ['position', 'Destroyed', 'TakenOff'] }],
    } as unknown as Dataset;
    const e = eventRows(d)!;
    expect(Array.from(e.rows)).toEqual([2, 0]);
    expect(e.labels.all()).toEqual(['TakenOff', 'Destroyed']);
    expect(Array.from(e.persons)).toEqual([1, 0]);
  });

  it('takes a drone or gadget sample marked with its own kind for its track, not an event (Siege)', () => {
    const d = {
      count: 5,
      time: new Float32Array([0, 1, 2, 3, 4]),
      personId: new Uint32Array([0, 1, 1, 1, 0]),
      attrs: [
        { name: 'event', kind: 'category', data: new Uint32Array([1, 2, 2, 2, 3]), min: 0, max: 3, categories: ['position', 'gadget_deploy', 'gadget', 'drone'] },
        { name: 'pawn', kind: 'category', data: new Uint32Array([0, 1, 1, 1, 0]), min: 0, max: 1, categories: ['operator', 'gadget'] },
      ],
    } as unknown as Dataset;
    const e = eventRows(d)!;
    // The deploy is an event; the gadget's samples are not; a "drone" row of an operator is no drone sample.
    expect(Array.from(e.rows)).toEqual([0, 4]);
    expect(e.labels.all()).toEqual(['gadget_deploy', 'drone']);
  });

  it("takes Deadlock's running currency counts for samples, not events (22,000 chips a match)", () => {
    const d = {
      count: 3,
      time: new Float32Array([0, 1, 2]),
      personId: new Uint32Array([0, 0, 0]),
      attrs: [{ name: 'event', kind: 'category', data: new Uint32Array([0, 1, 2]), min: 0, max: 2, categories: ['currency_0', 'currency_3', 'kill'] }],
    } as unknown as Dataset;
    expect(eventRows(d)!.labels.all()).toEqual(['kill']);
  });

  it('gives what a strategy game player looks at a track, and calls none of its samples an event', () => {
    const d = {
      count: 4,
      time: new Float32Array([0, 1, 2, 3]),
      personId: new Uint32Array([0, 1, 1, 0]),
      attrs: [{ name: 'event', kind: 'category', data: new Uint32Array([0, 1, 1, 2]), min: 0, max: 2, categories: ['position', 'camera_position', 'kill'] }],
    } as unknown as Dataset;
    expect(Array.from(positionRows(d).own!)).toEqual([1, 1, 0]);
    expect(eventRows(d)!.labels.all()).toEqual(['kill']);
  });

  it("writes no word over a hero for what the figure and the abilities' layer show (casts, swings, states)", () => {
    const names = ['ability_object', 'ability_object_end', 'cast_start', 'cast_stop', 'channel_end', 'attack', 'status', 'status_end', 'modifier', 'gadget_deploy', 'kill'];
    const d = {
      count: names.length,
      time: new Float32Array(names.length),
      personId: new Uint32Array(names.length),
      attrs: [{ name: 'event', kind: 'category', data: Uint32Array.from(names, (_, i) => i), min: 0, max: names.length - 1, categories: names }],
    } as unknown as Dataset;
    const labels = eventRows(d)!.labels.all();
    expect(labels).not.toContain('ability_object');
    expect(labels.filter(markedInView)).toEqual(['kill']);
    // No ticks for them on the timeline either; a gadget put down keeps its own.
    expect(defaultEventKinds(labels)).toEqual(['gadget_deploy', 'kill']);
  });

  it('keeps millions of events as numbers: each different word once, no text or object an event', () => {
    const names = ['position', 'Message: Hello', 'Message: Bye', 'kill'];
    const n = 300_000;
    const d = {
      count: n,
      time: Float32Array.from({ length: n }, (_, i) => i),
      personId: new Uint32Array(n),
      attrs: [{ name: 'event', kind: 'category', data: Uint32Array.from({ length: n }, (_, i) => 1 + (i % 3)), min: 0, max: 3, categories: names }],
    } as unknown as Dataset;
    const ev = eventRows(d)!;
    expect(ev.rows.length).toBe(n);
    expect(ev.labels.ids).toBeInstanceOf(Uint8Array);
    expect(ev.texts.ids).toBe(ev.labels.ids);
    expect(ev.labels.words.length + ev.texts.words.length).toBe(8);
    expect([0, 1, 2].map((i) => wholeEvent(ev, i))).toEqual(['Message: Hello', 'Message: Bye', 'kill']);
    const kinds = eventKinds(ev);
    expect([kinds.names, [...kinds.counts]]).toEqual([['Message', 'kill'], [200_000, 100_000]]);
    expect(defaultKindsOf(ev)).toEqual(['Message', 'kill']);
  });

  it('leaves the clicks, wounds, coins and purchases of a hero game out of the view; the clicks and coins out of the list too', () => {
    const labels = ['order', 'xp', 'gold', 'heal', 'hurt', 'damage', 'damaged', 'Ability', 'item', 'purchase', 'death', 'tower_kill', 'unit_kill', 'assist'];
    expect(labels.filter(markedInView)).toEqual(['death', 'tower_kill']);
    expect(defaultEventKinds(labels)).toEqual(['hurt', 'damage', 'damaged', 'Ability', 'item', 'purchase', 'death', 'tower_kill', 'unit_kill', 'assist']);
  });

  it("writes no word over a ship for a gun's aim or a squadron coming and going (World of Warships)", () => {
    const names = ['turret', 'aim', 'unit_start', 'unit_end', 'death'];
    expect(markedInView('gunfire')).toBe(false);
    const d = {
      count: 5,
      time: new Float32Array(5),
      personId: new Uint32Array(5),
      attrs: [{ name: 'event', kind: 'category', data: new Uint32Array([0, 1, 2, 3, 4]), min: 0, max: 4, categories: names }],
    } as unknown as Dataset;
    const labels = eventRows(d)!.labels.all();
    expect(labels).toEqual(['unit_start', 'unit_end', 'death']);
    expect(labels.filter(markedInView)).toEqual(['death']);
    expect(defaultEventKinds(labels)).toEqual(['death']);
  });

  it('writes no "salvo" over the ships: the aim layer draws each volley (World of Warships)', () => {
    expect(markedInView('salvo')).toBe(false);
    expect(defaultEventKinds(['salvo', 'death'])).toEqual(['death']);
  });

  it("names an Arma map's markers by their text, or their type in words", () => {
    expect(markerWords('marker mil_dot #M7')).toBe('dot');
    expect(markerWords('marker hd_objective #M12')).toBe('objective');
    expect(markerWords('marker A2-1 Tigris #M3')).toBe('A2-1 Tigris');
    expect(markerWords('Hunter #12')).toBeNull();
    const d = { count: 0, personLabels: ['marker mil_dot #M7', '(T-90A) #1a2'], attrs: [] } as unknown as Dataset;
    expect([trackName(d, 0, 0), trackName(d, 1, 0)]).toEqual(['dot', 'T-90A']);
    expect(eventWords('marker mil_dot: Ammo')).toBe('marker: Ammo');
    expect(eventWords('marker mil_dot')).toBe('marker: dot');
    expect(eventWords('marker gone: Ammo')).toBe('marker gone: Ammo');
    expect(eventWords('marker gone')).toBe('marker gone');
    // A hero game's engine names are not shown as they are: the viewer's words, the effect's name as words.
    expect(eventWords('modifier_end')).toBe('Effect ends');
    expect(eventWords('modifier: modifier_gear_gust_stun')).toBe('Effect: gear gust stun');
    expect(eventWords('ability')).toBe('Ability');
  });

  it('picks a pair with two shift-clicks and follows with one click', () => {
    const r = useReplayStore.getState();
    r.clearPair();
    r.pick(3);
    r.pick(5);
    expect(useReplayStore.getState().pair).toEqual([3, 5]);
    r.toggleFollow(5);
    expect(useReplayStore.getState().follow).toBe(5);
    useReplayStore.getState().toggleFollow(5);
    expect(useReplayStore.getState().follow).toBeNull();
  });
});

/** A small War Thunder-like table: two players (one with two tracks), an AI tank, a weapon flight. */
function wtLike(): Dataset {
  const persons = ['Pilot A #95001', 'Pilot A #95002', 'Pz.Kpfw. III Ausf. J1 #2a001', 'Pilot A bomb #w1', 'Pilot B #80001'];
  const rows = [
    // person, time, x, player, ai, vehicle, life, event, other
    [0, 0, 0, 'Pilot A', 'false', 'I-185 (M-82)', '149#1', 'position', ''],
    [2, 0, 10, 'Pz.Kpfw. III Ausf. J1 #42', 'true', 'Pz.Kpfw. III Ausf. J1', '42#1', 'position', ''],
    [4, 0, 20, 'Pilot B', 'false', 'P-43A-1', '128#1', 'position', ''],
    [0, 1, 1, 'Pilot A', 'false', 'I-185 (M-82)', '149#1', 'shot', 'Pilot B'],
    [0, 1.5, 1, 'Pilot A', 'false', 'I-185 (M-82)', '149#1', 'shot', 'Pilot B'],
    [0, 2, 2, 'Pilot A', 'false', 'I-185 (M-82)', '149#1', 'shot', 'Pilot B'],
    [3, 2, 2, 'Pilot A', 'false', '', 'wa1', 'position', ''],
    [4, 3, 21, 'Pilot B', 'false', 'P-43A-1', '128#1', 'death', 'Pilot A'],
    [1, 10, 5, 'Pilot A', 'false', 'I-185 (M-82)', '149#2', 'position', ''],
  ] as const;
  const cat = (name: string, values: string[]) => {
    const categories = [...new Set(values)];
    return { name, kind: 'category', data: Uint32Array.from(values.map((v) => categories.indexOf(v))), min: 0, max: categories.length - 1, categories };
  };
  return {
    count: rows.length,
    px: Float32Array.from(rows.map((r) => r[2])),
    py: new Float32Array(rows.length),
    pz: new Float32Array(rows.length),
    time: Float32Array.from(rows.map((r) => r[1])),
    personId: Uint32Array.from(rows.map((r) => r[0])),
    personLabels: persons,
    personTeam: Uint16Array.from([0, 0, 1, 0, 1]),
    teamLabels: ['1', '2'],
    timeSorted: true,
    sessionId: null,
    sessionLabels: [],
    timeRange: [0, 10],
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 21, maxY: 0, maxZ: 0 },
    yaw: null,
    pitch: null,
    attrs: [
      cat('player', rows.map((r) => r[3])),
      cat('ai', rows.map((r) => r[4])),
      cat('VehicleName', rows.map((r) => r[5])),
      cat('life', rows.map((r) => r[6])),
      cat('event', rows.map((r) => r[7])),
      cat('other', rows.map((r) => r[8])),
    ],
  } as unknown as Dataset;
}

describe('units', () => {
  it('joins a player\'s tracks, tells AI and weapons apart and names AI by vehicle', () => {
    const d = wtLike();
    const { units, personUnit, aiFrom } = unitsOf(d);
    expect(aiFrom).toBe('column');
    const om = units.find((u) => u.key === 'Pilot A')!;
    expect(om.kind).toBe('player');
    expect(om.persons).toEqual([0, 1]);
    expect(om.vehicle).toBe('I-185 (M-82)');
    const tank = units[personUnit[2]];
    expect(tank.kind).toBe('ai');
    expect(tank.name).toBe('Pz.Kpfw. III Ausf. J1 #42');
    expect(units[personUnit[3]].kind).toBe('weapon');
    // The life at a moment: the first track until the second starts, the second after.
    expect(personAt(om, 1)).toBe(0);
    expect(personAt(om, 10)).toBe(1);
    expect(sortUnits(units.filter((u) => u.kind === 'player')).map((u) => u.name)).toEqual(['Pilot A', 'Pilot B']);
  });

  it('keeps what reads no heights when the ground fit moves units onto the level', () => {
    const d = wtLike();
    const fitted: Dataset = { ...d, py: d.py.map((y) => y + 2), pyTrue: d.py };
    deriveHeights(fitted, d);
    expect(unitsOf(fitted)).toBe(unitsOf(d));
    expect(eventRows(fitted)).toBe(eventRows(d));
    expect(autoBookmarks(fitted)).toBe(autoBookmarks(d));
  });

  it('falls back when nothing says what is AI', () => {
    const d = wtLike();
    d.attrs = d.attrs.filter((a) => a.name !== 'ai');
    expect(unitsOf(d).aiFrom).toBe('none');
    expect(prettyVehicle('germ_pzkpfw_III_ausf_J')).toBe('pzkpfw III ausf J');
  });

  it('collapses a burst of the same into one line, and leaves the effects out by default', () => {
    const d = wtLike();
    const ev = eventRows(d)!;
    const idx = ev.rows.map((_, i) => i);
    const other = d.attrs.find((a) => a.name === 'other')!;
    const all = <T>(steps: Generator<void, T, void>): T => {
      for (;;) {
        const s = steps.next();
        if (s.done) return s.value;
      }
    };
    const bursts = all(eventBurstsSteps(d, ev, idx, (i) => ev.persons[i] * 1000 + (other.data as Uint32Array)[ev.rows[i]]));
    expect(Array.from(bursts.first, (i, l) => [ev.labels.at(i), bursts.count[l]])).toEqual([
      ['shot', 3],
      ['death', 1],
    ]);
    // The later two in another match loaded with it: a line of its own.
    const first = ev.rows[bursts.first[0]];
    const two: Dataset = { ...wtLike(), sessionId: new Uint16Array(d.count).fill(1, first + 1), sessionLabels: ['one', 'two'] };
    const split = all(eventBurstsSteps(two, eventRows(two)!, idx, () => 0));
    expect(Array.from(split.count).filter((_, l) => ev.labels.at(split.first[l]) === 'shot')).toEqual([1, 2]);
    expect(defaultEventKinds(['kill', 'explosion', 'flak', 'gun_shot', 'shot'])).toEqual(['kill', 'shot']);
    expect(markedInView('kill')).toBe(true);
    expect(markedInView('shot')).toBe(false);
  });

  it('keeps the event list of a tournament as columns, made a step at a time', () => {
    const names = ['position', 'shot', 'kill', 'kill: again'];
    const n = 200_000;
    const d = {
      count: n,
      time: Float32Array.from({ length: n }, (_, i) => i),
      personId: Uint32Array.from({ length: n }, (_, i) => i % 7),
      attrs: [{ name: 'event', kind: 'category', data: Uint32Array.from({ length: n }, (_, i) => 1 + (i % 3)), min: 0, max: 3, categories: names }],
    } as unknown as Dataset;
    const ev = eventRows(d)!;
    const steps = eventBurstsSteps(d, ev, ev.rows.slice(), (i) => ev.persons[i]);
    let pieces = 1;
    let s = steps.next();
    for (; !s.done; s = steps.next()) pieces++;
    expect(pieces).toBeGreaterThan(10);
    // Each unit's own next event of a kind comes 21 s later: a line each.
    expect(s.value.first).toBeInstanceOf(Uint32Array);
    expect(s.value.first.length).toBe(n);
    // Within 25 s they are bursts: one line a unit and kind.
    const b = eventBurstsSteps(d, ev, ev.rows.slice(), (i) => ev.persons[i], 25);
    let r = b.next();
    while (!r.done) r = b.next();
    expect(r.value.first.length).toBe(21);
    expect(r.value.count.reduce((x, y) => x + y, 0)).toBe(n);
    expect(r.value.span[0]).toBe(r.value.count[0] * 21 - 21);
    // With the captures between, in time order.
    expect([...linesOf(3, (l) => l * 10, [{ t: 5 }, { t: 40 }])]).toEqual([0, -1, 1, 2, -2]);
  });

  it('formats values metric and aviation', () => {
    expect(formatValue('altitude', 1000, PRESET_UNITS.metric)).toBe('1000 m');
    expect(formatValue('altitude', 1000, PRESET_UNITS.aviation)).toBe('3281 ft');
    expect(formatValue('speed', 100, PRESET_UNITS.metric)).toBe('360 km/h');
    expect(formatValue('speed', 100, PRESET_UNITS.aviation)).toBe('194 kt');
    expect(formatValue('heading', 5, PRESET_UNITS.metric)).toBe('005°');
    expect(formatValue('g', 4.23, PRESET_UNITS.metric)).toBe('4.2 g');
  });

  it('has a name and an abbreviation for every field', () => {
    for (const f of allFields()) {
      expect(has(`replay.field.${f}`), f).toBe(true);
      expect(has(`replay.short.${f}`), f).toBe(true);
    }
    for (const k of ['player', 'ai', 'weapon']) {
      expect(has(`replay.kind.${k}`)).toBe(true);
      expect(has(`replay.units.${k}`)).toBe(true);
    }
    for (const g of ['who', 'relative', 'flight', 'energy', 'systems']) expect(has(`replay.fieldGroup.${g}`)).toBe(true);
  });
});

describe('matches', () => {
  it('finds the matches by column, and picks one by filter', () => {
    const d = wtLike();
    d.attrs.push({ name: 'match', kind: 'category', data: Uint32Array.from([0, 0, 0, 0, 0, 0, 1, 1, 1]), min: 0, max: 1, categories: ['a', 'b'] });
    const set = matchesOf(d);
    expect(set.via).toBe('column');
    expect(set.entries.map((e) => [e.id, e.rows, e.start, e.end])).toEqual([
      ['a', 6, 0, 2],
      ['b', 3, 2, 10],
    ]);
    useStore.setState({ dataset: d, filters: [] });
    const b = pickMatches(d, [1]);
    expect(useStore.getState().filters).toEqual([{ kind: 'categories', column: 'match', allowed: [1] }]);
    expect(b?.maxX).toBe(21);
    pickMatches(d, null);
    expect(useStore.getState().filters).toEqual([]);
  });

  it('keeps the matches when the ground fit moves heights, and frames a pick at the new heights', () => {
    const d = wtLike();
    d.attrs.push({ name: 'match', kind: 'category', data: Uint32Array.from([0, 0, 0, 0, 0, 0, 1, 1, 1]), min: 0, max: 1, categories: ['a', 'b'] });
    const before = pickMatches(d, [1])!;
    const fitted: Dataset = { ...d, py: d.py.map((y) => y + 100), pyTrue: d.py };
    deriveHeights(fitted, d);
    expect(matchesOf(fitted)).toBe(matchesOf(d));
    const after = pickMatches(fitted, [1])!;
    expect(after.maxX).toBe(before.maxX);
    expect(after.minY).toBe(before.minY + 100);
    expect(after.maxY).toBe(before.maxY + 100);
  });
});

describe('figure overlay', () => {
  it('starts each round at zero and makes each player in each round a thing of its own', () => {
    const d = wtLike();
    // Two rounds as sessions: round b is rows 6 and 8 (from 2 s), round a the rest.
    d.sessionId = Uint32Array.from([0, 0, 0, 0, 0, 0, 1, 0, 1]);
    d.sessionLabels = ['m #01', 'm #02'];
    const g = overlayGroups(d)!;
    expect(g.groups.map((x) => [x.id, x.start])).toEqual([
      ['m #01', 0],
      ['m #02', 2],
    ]);
    const o = buildOverlay(d, { groups: null, colour: 'group', only: null })!;
    expect(isOverlay(o)).toBe(true);
    expect(o.count).toBe(9);
    expect(o.timeRange[1] - o.timeRange[0]).toBeCloseTo(8);
    expect(o.teamLabels.sort()).toEqual(['m #01', 'm #02']);
    expect(o.personLabels.filter((l) => l.startsWith('Pilot A #95001')).sort()).toEqual(['Pilot A #95001 · m #01']);
    // Only the rounds Pilot B (person 4) is in: round a.
    const only = buildOverlay(d, { groups: null, colour: 'team', only: [4] })!;
    expect(only.count).toBe(7);
  });

  // Capacity benchmark 2026-12-13: the overlay kept a list of every picked row, which overflowed the page's
  // array limit at 200 million rows. It is built a slice at a time now; any slice size gives the same overlay.
  it('builds the same overlay a slice of rows at a time as in one go', () => {
    const n = 4000;
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
    const sess = Uint32Array.from({ length: n }, () => Math.floor(rnd() * 3));
    const d = {
      ...wtLike(),
      count: n,
      px: Float32Array.from({ length: n }, () => rnd() * 100),
      py: Float32Array.from({ length: n }, () => rnd() * 10),
      pz: Float32Array.from({ length: n }, () => rnd() * 100),
      time: Float32Array.from({ length: n }, (_, i) => i * 0.1),
      personId: Uint32Array.from({ length: n }, () => Math.floor(rnd() * 5)),
      teamId: Uint32Array.from({ length: n }, () => Math.floor(rnd() * 2)),
      sessionId: sess,
      sessionLabels: ['r1', 'r2', 'r3'],
      timeRange: [0, (n - 1) * 0.1] as [number, number],
      attrs: [{ name: 'hp', kind: 'number', data: Float32Array.from({ length: n }, () => rnd()), min: 0, max: 1 }],
    } as unknown as Dataset;
    for (const opts of [
      { groups: null, colour: 'team' as const, only: null },
      { groups: [0, 2], colour: 'group' as const, only: null },
    ]) {
      const whole = buildOverlay(d, opts)!;
      const sliced = buildOverlay(d, opts, 37)!;
      expect(sliced.count).toBe(whole.count);
      expect(whole.count).toBe(opts.groups ? Array.from(sess).filter((s) => s !== 1).length : n);
      expect(Array.from(sliced.px)).toEqual(Array.from(whole.px));
      expect(Array.from(sliced.pz)).toEqual(Array.from(whole.pz));
      expect(Array.from(sliced.time!)).toEqual(Array.from(whole.time!));
      const lab = (o: Dataset, i: number) => [o.personLabels[o.personId![i]], o.teamLabels[o.teamId![i]], o.attrs.find((a) => a.name === 'hp')!.data[i]];
      for (let i = 0; i < whole.count; i += 97) expect(lab(sliced, i)).toEqual(lab(whole, i));
    }
  });
});
