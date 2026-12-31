/**
 * The commands, each with its parameters, what it touches and what it does.
 * A name or a value that is not in the loaded data is refused with what is
 * there: a command never makes up a filter that matches nothing.
 */

import { CommandError, type Args, type ColumnInfo, type CommandSpec, type CompareSide, type DataInfo, type Done, type Host, type Json, type LapsInfo } from './types';

/** Values named in a refusal. */
const HINTS = 12;
/** Findings said back to whoever asked. */
const FINDINGS_SAID = 12;
const ONLY_REPLAY = 'Only the replay (set_view teams) shows this match alone. The heat map and count still cover all matches, unless go_to_time with until shows a span of this one.';

export const MODES = { heat: 'heat-simple', difference: 'heat-difference', teams: 'heat-teams', lines: 'heat-lines', replay: 'team' } as const;
export const CAMERA_VIEWS = { top: 'Top', north_east: 'Iso NE', north_west: 'Iso NW', south_east: 'Iso SE', south_west: 'Iso SW', front: 'Front', back: 'Back', left: 'Left', right: 'Right' } as const;

const low = (s: string) => s.trim().toLowerCase();

function need(host: Host): DataInfo {
  const d = host.data();
  if (!d) throw new CommandError('noData', {}, 'no data is loaded');
  return d;
}

function listed(all: readonly string[]): string {
  return all.length > HINTS ? `${all.slice(0, HINTS).join(', ')} … (${all.length})` : all.join(', ');
}

/** The one of `all` meant by `want`: as written, else whatever the case, else the only one that starts with it. */
export function pickName(want: string, all: readonly string[]): string | null {
  if (all.includes(want)) return want;
  const w = low(want);
  if (!w) return null;
  const same = all.filter((x) => low(x) === w);
  if (same.length) return same[0];
  const from = all.filter((x) => low(x).startsWith(w));
  return from.length === 1 ? from[0] : null;
}

export function column(d: DataInfo, want: string): ColumnInfo {
  const name = pickName(
    want,
    d.columns.map((c) => c.name),
  );
  if (name === null) throw new CommandError('column', { name: want, have: listed(d.columns.map((c) => c.name)) }, `there is no column "${want}"; there are: ${listed(d.columns.map((c) => c.name))}`);
  return d.columns.find((c) => c.name === name)!;
}

function valuesOf(c: ColumnInfo, want: readonly string[]): string[] {
  const have = c.values ?? [];
  return [
    ...new Set(
      want.map((w) => {
        const v = pickName(w, have);
        if (v === null) throw new CommandError('value', { name: w, column: c.name, have: listed(have) }, `"${w}" is not in ${c.name}; there are: ${listed(have)}`);
        return v;
      }),
    ),
  ];
}

function category(d: DataInfo, want: string): ColumnInfo {
  const c = column(d, want);
  if (c.kind !== 'category') throw new CommandError('notCategory', { name: c.name }, `${c.name} holds numbers, not names`);
  return c;
}

function area(host: Host, want: string) {
  const all = host.areas();
  const name = pickName(
    want,
    all.map((a) => a.name),
  );
  if (name === null) throw new CommandError('area', { name: want, have: listed(all.map((a) => a.name)) }, `there is no area "${want}"; there are: ${listed(all.map((a) => a.name)) || 'none'}`);
  return all.find((a) => a.name === name)!;
}

const clock = (s: number) => {
  const x = Math.max(0, Math.round(s));
  const h = Math.floor(x / 3600);
  const mm = Math.floor((x % 3600) / 60);
  return `${h ? `${h}:${String(mm).padStart(2, '0')}` : mm}:${String(x % 60).padStart(2, '0')}`;
};

/** A place has to be on the map the data covers (a little beside it is fine). */
function onMap(d: DataInfo, x: number, z: number): void {
  const { minX, maxX, minZ, maxZ } = d.extent;
  const pad = 0.1 * Math.max(maxX - minX, maxZ - minZ, 1);
  if (x < minX - pad || x > maxX + pad || z < minZ - pad || z > maxZ + pad)
    throw new CommandError('offMap', {}, `that place is outside the data: x ${Math.round(minX)} to ${Math.round(maxX)}, z ${Math.round(minZ)} to ${Math.round(maxZ)}`);
}

const text = (description: string, maxLength = 200) => ({ type: 'string' as const, description, maxLength });
const number = (description: string, minimum?: number, maximum?: number) => ({ type: 'number' as const, description, minimum, maximum });
const names = (description: string, maxItems = 20) => ({ type: 'array' as const, description, items: { type: 'string' as const, maxLength: 200 }, maxItems, minItems: 1 });

const WHERE = { type: 'object' as const, description: 'Only rows with these values', properties: { column: text('Column'), values: names('Values') }, required: ['column', 'values'] };
function whereOf(d: DataInfo, w: Json | undefined): { column: string; values: string[] } | undefined {
  if (!w) return undefined;
  const { column: name, values } = w as Args;
  const c = category(d, name as string);
  return { column: c.name, values: valuesOf(c, values as string[]) };
}

function laps(host: Host): LapsInfo {
  const l = host.laps?.() ?? null;
  if (!l?.laps.length) throw new CommandError('noLaps', {}, 'no laps are loaded');
  return l;
}

const r2 = (v: number) => Math.round(v * 100) / 100;

export const COMMANDS: readonly CommandSpec[] = [
  {
    name: 'load_map',
    about: 'Loads one of the maps kept on this computer as the ground under the data. Only offered to the user as a button; they decide.',
    params: { type: 'object', properties: { map: text('Name of the map') }, required: ['map'] },
    touches: ['map'],
    ask: true,
    async run(a, host): Promise<Done> {
      const all = await host.maps();
      const name = pickName(a.map as string, all);
      if (name === null) throw new CommandError('map', { name: a.map as string }, `there is no map "${a.map}" on this computer`);
      if (!(await host.loadMap(name))) throw new CommandError('mapFailed', { name }, `the map "${name}" could not be loaded`);
      return { key: 'loadMap', values: { name } };
    },
  },
  {
    name: 'pick_match',
    about: 'Shows one of the loaded matches, by its name or its number (1 is the first), or all of them with "all".',
    params: { type: 'object', properties: { match: text('Name or number of the match, or "all"') }, required: ['match'] },
    touches: ['match', 'time', 'filters'],
    run(a, host): Done {
      const d = need(host);
      const want = a.match as string;
      if (low(want) === 'all') {
        host.pickMatch(null);
        return { key: 'allMatches' };
      }
      if (!d.matches.length) throw new CommandError('oneMatch', {}, 'the loaded data is a single match');
      let name = pickName(want, d.matches);
      const n = /^#?\d+$/.test(want.trim()) ? Number(want.trim().replace('#', '')) : NaN;
      if (name === null && n >= 1 && n <= d.matches.length) name = d.matches[n - 1];
      if (name === null) throw new CommandError('match', { name: want, have: listed(d.matches) }, `there is no match "${want}"; there are: ${listed(d.matches)}`);
      host.pickMatch(d.matches.indexOf(name));
      return { key: 'pickMatch', values: { name }, ...(host.picksForCounts() ? {} : { result: ONLY_REPLAY }) };
    },
  },
  {
    name: 'go_to_time',
    about: 'Moves the time line to a moment of the match shown, in seconds from the start of the match; with "until" it shows the span between the two. With several matches shown it is the same span of each; where they do not begin together it says to pick one first.',
    params: {
      type: 'object',
      properties: { seconds: number('Seconds from the start of the match', 0), until: number('End of the span, seconds from the start of the match', 0) },
      required: ['seconds'],
    },
    touches: ['time'],
    run(a, host): Done {
      const d = need(host);
      if (d.seconds === null) throw new CommandError('noTime', {}, 'the data has no time column');
      if (!host.oneMatch() && !host.oneClock()) throw new CommandError('pickFirst', {}, 'several matches are shown: pick one first (pick_match)');
      const s = a.seconds as number;
      const to = a.until as number | undefined;
      if (s > d.seconds) throw new CommandError('late', { at: clock(d.seconds) }, `the longest match ends after ${Math.round(d.seconds)} seconds`);
      if (to !== undefined && to <= s) throw new CommandError('args', { where: 'until', what: `> ${s}` }, 'until has to be after seconds');
      host.seek(s, to === undefined ? undefined : Math.min(to, d.seconds));
      return to === undefined ? { key: 'time', values: { at: clock(s) } } : { key: 'span', values: { from: clock(s), to: clock(Math.min(to, d.seconds)) } };
    },
  },
  {
    name: 'move_camera',
    about: 'Moves the camera: view "all" shows everything, a direction turns it, an area name shows that area, and x with z shows a place on the ground.',
    params: {
      type: 'object',
      properties: {
        view: { type: 'string', description: 'Everything, or a direction to look from', enum: ['all', ...Object.keys(CAMERA_VIEWS)] },
        area: text('Name of an area to show'),
        x: number('Place on the ground, x'),
        z: number('Place on the ground, z'),
        radius: number('How much round the place to show', 0),
      },
    },
    touches: ['camera'],
    run(a, host): Done {
      const d = need(host);
      const ways = [a.view !== undefined, a.area !== undefined, a.x !== undefined || a.z !== undefined].filter(Boolean).length;
      if (ways !== 1) throw new CommandError('args', { where: 'move_camera', what: 'view, area, or x and z' }, 'give one of: view, area, or x and z');
      if (a.view !== undefined) {
        if (a.view === 'all') host.cameraAll();
        else host.cameraPreset(CAMERA_VIEWS[a.view as keyof typeof CAMERA_VIEWS]);
        return { key: a.view === 'all' ? 'cameraAll' : 'cameraView', values: { view: a.view as string } };
      }
      if (a.area !== undefined) {
        const v = area(host, a.area as string);
        host.cameraTo(v.x, v.z, v.radius * 1.6);
        return { key: 'cameraArea', values: { name: v.name } };
      }
      if (a.x === undefined || a.z === undefined) throw new CommandError('args', { where: 'move_camera', what: 'x, z' }, 'both x and z are needed');
      onMap(d, a.x as number, a.z as number);
      host.cameraTo(a.x as number, a.z as number, (a.radius as number | undefined) || Math.max(d.extent.maxX - d.extent.minX, d.extent.maxZ - d.extent.minZ, 1) / 12);
      return { key: 'cameraPlace' };
    },
  },
  {
    name: 'set_view',
    about: 'Changes what the view shows: heat (where it happens), difference (one side against the other), teams (a colour a side), lines (the ways taken), replay (the units moving).',
    params: { type: 'object', properties: { show: { type: 'string', enum: Object.keys(MODES) } }, required: ['show'] },
    touches: ['mode'],
    run(a, host): Done {
      need(host);
      host.setMode(MODES[a.show as keyof typeof MODES]);
      return { key: 'view', values: { view: a.show as string } };
    },
  },
  {
    name: 'set_filter',
    about: 'Shows only rows with some values in a column (values), or with numbers in a range (min and/or max). Replaces the filter that column had; other filters stay.',
    params: {
      type: 'object',
      properties: { column: text('Name of the column'), values: names('Values to keep', 200), min: number('Smallest number to keep'), max: number('Largest number to keep') },
      required: ['column'],
    },
    touches: ['filters'],
    run(a, host): Done {
      const d = need(host);
      const c = column(d, a.column as string);
      if (c.kind === 'category') {
        if (!a.values) throw new CommandError('args', { where: 'values', what: c.name }, `${c.name} holds names: give values`);
        const values = valuesOf(c, a.values as string[]);
        host.setFilter(c.name, { values });
        return { key: 'filter', values: { column: c.name, values: listed(values) } };
      }
      if (a.min === undefined && a.max === undefined) throw new CommandError('args', { where: 'min, max', what: c.name }, `${c.name} holds numbers: give min or max`);
      const min = (a.min as number | undefined) ?? c.min ?? -Infinity;
      const max = (a.max as number | undefined) ?? c.max ?? Infinity;
      if (min > max) throw new CommandError('args', { where: 'min, max', what: `${min} > ${max}` }, 'min is above max');
      host.setFilter(c.name, { min, max });
      return { key: 'filterRange', values: { column: c.name, min, max } };
    },
  },
  {
    name: 'clear_filter',
    about: 'Takes away the filter of one column, or every filter when no column is given.',
    params: { type: 'object', properties: { column: text('Name of the column') } },
    touches: ['filters'],
    run(a, host): Done {
      const d = need(host);
      if (a.column === undefined) {
        host.clearFilters(null);
        return { key: 'clearFilters' };
      }
      const c = column(d, a.column as string);
      host.clearFilters(c.name);
      return { key: 'clearFilter', values: { column: c.name } };
    },
  },
  {
    name: 'draw_area',
    about: 'Draws a round area on the ground and names it, to count, chart or compare what happens in it.',
    params: {
      type: 'object',
      properties: { name: text('Short name for the area', 60), x: number('Centre, x'), z: number('Centre, z'), radius: number('Radius', 0) },
      required: ['name', 'x', 'z', 'radius'],
    },
    touches: [],
    run(a, host): Done {
      const d = need(host);
      const name = (a.name as string).trim();
      const r = a.radius as number;
      if (!name) throw new CommandError('args', { where: 'name', what: '' }, 'a name is needed');
      if (!(r > 0)) throw new CommandError('args', { where: 'radius', what: '> 0' }, 'the radius must be above 0');
      onMap(d, a.x as number, a.z as number);
      if (host.areas().some((v) => low(v.name) === low(name))) throw new CommandError('areaTaken', { name }, `there is already an area "${name}"`);
      const id = host.addArea(name, a.x as number, a.z as number, r);
      return { key: 'area', values: { name }, made: [{ kind: 'area', id }] };
    },
  },
  {
    name: 'add_chart',
    about: 'Stands a chart at an area: how many rows in it, split by a column.',
    params: { type: 'object', properties: { area: text('Name of the area'), by: text('Column to split by') }, required: ['area', 'by'] },
    touches: [],
    run(a, host): Done {
      const d = need(host);
      const c = category(d, a.by as string);
      const v = area(host, a.area as string);
      const id = host.addChart(v.id, c.name);
      return { key: 'chart', values: { area: v.name, column: c.name }, made: [{ kind: 'chart', id }] };
    },
  },
  {
    name: 'compare',
    about: 'Opens the comparison of groups against each other: two to six sides, each some values of a column, everywhere or only in some areas.',
    params: {
      type: 'object',
      properties: {
        sides: {
          type: 'array',
          description: 'The groups',
          minItems: 2,
          maxItems: 6,
          items: {
            type: 'object',
            properties: { label: text('Name shown for the group', 60), column: text('Column'), values: names('Values of the column that are this group') },
            required: ['column', 'values'],
          },
        },
        areas: names('Names of areas to compare in', 8),
      },
      required: ['sides'],
    },
    touches: ['compare'],
    run(a, host): Done {
      const d = need(host);
      const sides: CompareSide[] = (a.sides as Args[]).map((s) => {
        const c = category(d, s.column as string);
        const values = valuesOf(c, s.values as string[]);
        return { label: (s.label as string | undefined)?.trim() || listed(values), column: c.name, values };
      });
      const areas = ((a.areas as string[] | undefined) ?? []).map((n) => area(host, n).name);
      host.compare(sides, areas);
      return { key: 'compare', values: { sides: sides.map((s) => s.label).join(' / ') } };
    },
  },
  {
    name: 'count',
    about:
      'Counts rows, kills, deaths and players, and hits, shots and the share that hit (hit_share, 0 to 1) where the data has misses, in what the view shows now (its filters, match and time apply), optionally in one area, only for some values, or split by a column: the most kills first (the most hits or rows where nobody was killed), always with the lines that lead by deaths, hits, rows, kd and hit_share, the rest together as "the others". The only source of numbers for an answer.',
    params: {
      type: 'object',
      properties: {
        by: text('Column to split by'),
        where: WHERE,
        area: text('Name of an area to count in'),
        most: { type: 'integer', description: 'Most lines to return', minimum: 1, maximum: 40 },
      },
    },
    touches: [],
    async run(a, host, signal) {
      const d = need(host);
      const by = a.by === undefined ? undefined : category(d, a.by as string).name;
      const rows = await host.count(
        {
          by,
          where: whereOf(d, a.where),
          area: a.area === undefined ? undefined : area(host, a.area as string).name,
          most: (a.most as number | undefined) ?? 12,
        },
        signal,
      );
      return { key: by ? 'countBy' : 'count', values: { column: by ?? '' }, result: rows.map((r) => ({ label: r.label, ...r.values })) as Json };
    },
  },
  {
    name: 'busiest_places',
    about:
      'Where most rows, kills or deaths of what the view shows are (its filters, match and time apply), optionally only for some values: the fullest places with their centre, radius and count. The way to answer "where": it also moves the camera to the first of them.',
    params: {
      type: 'object',
      properties: { of: { type: 'string', enum: ['rows', 'kills', 'deaths'] }, where: WHERE, most: { type: 'integer', description: 'Most places to return', minimum: 1, maximum: 10 } },
      required: ['of'],
    },
    touches: ['camera'],
    async run(a, host): Promise<Done> {
      const r = await host.places(a.of as 'rows' | 'kills' | 'deaths', (a.most as number | undefined) ?? 5, whereOf(need(host), a.where));
      const round = (v: number) => Math.round(v * 10) / 10;
      const [p] = r.places;
      if (p) host.cameraTo(p.x, p.z, p.radius * 4);
      return { key: 'places', result: { total: r.total, places: r.places.map((p) => ({ x: round(p.x), z: round(p.z), radius: round(p.radius), count: p.count })) } };
    },
  },
  {
    name: 'find_standouts',
    about:
      'Runs "Find what stands out": compares places, times, sides, weapons, vehicles and players with the rest and returns what is really different, strongest first. Takes a while on many matches.',
    params: { type: 'object', properties: {} },
    touches: ['finding'],
    async run(_a, host, signal) {
      need(host);
      const list = await host.findStandouts(signal);
      if (!list) throw new CommandError('stopped', {}, 'the search was stopped');
      return { key: 'standouts', values: { n: list.length }, result: list.slice(0, FINDINGS_SAID).map((f) => ({ ...f })) };
    },
  },
  {
    name: 'show_finding',
    about: 'Shows one of the findings of "Find what stands out" on the map, with its filters and time, by its number.',
    params: { type: 'object', properties: { number: { type: 'integer', minimum: 1, maximum: 500 } }, required: ['number'] },
    touches: ['finding', 'filters', 'camera', 'time', 'match', 'mode'],
    goesOn: true,
    run(a, host): Done {
      need(host);
      const n = a.number as number;
      if (!host.showFinding(n)) throw new CommandError('finding', { n, of: host.findings().length }, `there is no finding ${n}; there are ${host.findings().length}`);
      return { key: 'finding', values: { n } };
    },
  },
  {
    name: 'race_corners',
    about:
      'For laps of a race: one lap corner by corner (from the braking for a corner to the braking for the next) against the lap it is compared with: seconds lost (below 0: won), metres it braked later (below 0: earlier), its slowest speed in km/h and how much more that is than the other lap\'s (below 0: less), and what the program found there. With "corner" only that one, with the advice for it. The only source for a question about laps, corners, braking or lines.',
    params: { type: 'object', properties: { lap: text('Name of the lap; without it the one shown'), corner: { type: 'integer', description: 'Number of one corner', minimum: 1, maximum: 200 } } },
    touches: [],
    laps: true,
    run(a, host): Done {
      const l = laps(host);
      const all = l.laps.map((x) => x.name);
      const want = (a.lap as string | undefined) ?? l.shown ?? all[0];
      const name = pickName(want, all);
      if (name === null) throw new CommandError('lap', { name: want, have: listed(all) }, `there is no lap "${want}"; there are: ${listed(all)}`);
      const list = host.corners?.(all.indexOf(name)) ?? [];
      if (!list.length) throw new CommandError('oneLap', {}, 'there is no other lap to compare it with');
      const one = a.corner === undefined ? list : list.filter((c, i) => c.corner <= (a.corner as number) && (list[i + 1]?.corner ?? Infinity) > (a.corner as number));
      if (!one.length) throw new CommandError('corner', { n: a.corner as number, have: list.map((c) => c.label).join(', ') }, `there is no corner ${a.corner}; there are: ${list.map((c) => c.label).join(', ')}`);
      return {
        key: a.corner === undefined ? 'corners' : 'corner',
        values: { name, corner: one[0].label },
        result: [...one.map((c) => ({
          label: c.label,
          lost: r2(c.lost),
          ...(c.brakesLater === null ? {} : { brakes_later: Math.round(c.brakesLater) }),
          slowest: Math.round(c.slowest),
          slowest_diff: Math.round(c.slowest - c.otherSlowest),
          text: a.corner === undefined ? c.why : `${c.why} ${c.advice}`.trim(),
          ...(a.corner === undefined ? {} : { against: c.against }),
        })), ...(a.corner === undefined ? [{ label: 'total', lost: r2(list.reduce((s, c) => s + c.lost, 0)) }] : [])] as Json,
      };
    },
  },
  {
    name: 'show_corner',
    about: 'For laps of a race: lines the cars up before a corner, shows it and plays it.',
    params: { type: 'object', properties: { corner: { type: 'integer', minimum: 1, maximum: 200 } }, required: ['corner'] },
    touches: ['corner', 'camera'],
    laps: true,
    goesOn: true,
    async run(a, host): Promise<Done> {
      laps(host);
      const n = a.corner as number;
      if (!(await host.showCorner?.(n))) throw new CommandError('corner', { n, have: '' }, `there is no corner ${n}`);
      return { key: 'showCorner', values: { n } };
    },
  },
];

const BY_NAME = new Map(COMMANDS.map((c) => [c.name, c]));
export const command = (name: string): CommandSpec | null => BY_NAME.get(name) ?? null;
