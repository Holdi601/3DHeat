import { describe, expect, it } from 'vitest';
import { bindPredicate, type Schema as ExprSchema } from '../versus/expr';
import { DATA, fakeHost } from './fakeHost';
import { filterText } from './host';
import { COMMANDS, command, pickName } from './registry';
import { forModel, Runner } from './runner';
import { checkArgs, type Prop } from './schema';

/** One good call of every command. */
const GOOD: Record<string, unknown> = {
  load_map: { map: 'ridge' },
  pick_match: { match: '2' },
  go_to_time: { seconds: 90 },
  move_camera: { x: 100, z: 200, radius: 50 },
  set_view: { show: 'teams' },
  set_filter: { column: 'weapon', values: ['Bow'] },
  clear_filter: {},
  draw_area: { name: 'North', x: 10, z: 20, radius: 30 },
  add_chart: { area: 'North', by: 'team' },
  compare: {
    sides: [
      { column: 'team', values: ['Red'] },
      { column: 'team', values: ['Blue'] },
    ],
  },
  busiest_places: { of: 'kills', most: 3 },
  count: { by: 'weapon', where: { column: 'team', values: ['Red'] } },
  find_standouts: {},
  show_finding: { number: 1 },
  race_corners: { lap: 'red car #1' },
  show_corner: { corner: 2 },
};

describe('the command layer', () => {
  it('has a good call for every command, and all of them undone leave the view as it was', async () => {
    expect(Object.keys(GOOD).sort()).toEqual(COMMANDS.map((c) => c.name).sort());
    const { host, state } = fakeHost();
    const was = state();
    const r = new Runner(host);
    for (const [name, args] of Object.entries(GOOD)) expect(await r.run(name, args), name).toMatchObject({ ok: true });
    expect(state()).not.toBe(was);
    await r.undoAll();
    expect(state()).toBe(was);
    expect(r.steps.every((s) => s.undone)).toBe(true);
  });

  it('moves the camera to the busiest place, and back', async () => {
    const { host, state } = fakeHost();
    const was = state();
    const r = new Runner(host);
    await r.run('busiest_places', { of: 'kills' });
    expect(state()).not.toBe(was);
    await r.undoAll();
    expect(state()).toBe(was);
  });

  it('takes one step back in any order, without the later ones losing theirs', async () => {
    const { host, s, state } = fakeHost();
    const was = state();
    const r = new Runner(host);
    await r.run('pick_match', { match: 'm1' });
    await r.run('go_to_time', { seconds: 100 });
    await r.run('set_filter', { column: 'weapon', values: ['bow'] });
    await r.run('go_to_time', { seconds: 200 });
    await r.run('set_filter', { column: 'team', values: ['Red'] });
    await r.undo(2);
    expect(s.time).toBe(200);
    await r.undo(3);
    expect([...s.filters.keys()]).toEqual(['team']);
    await r.undo(4);
    expect(s.time).toBe(0);
    await r.undoAll();
    expect(state()).toBe(was);
  });

  it('takes back on other data only what is not about the data', async () => {
    let now = DATA;
    const { host, s } = fakeHost();
    host.data = () => now;
    const r = new Runner(host);
    await r.run('load_map', { map: 'Ridge' });
    await r.run('set_filter', { column: 'weapon', values: ['bow'] });
    await r.run('set_filter', { column: 'weapon', values: ['axe'] });
    // Another file: its own filters, nothing of the last one's.
    now = { ...DATA, matches: ['x1', 'x2'] };
    s.filters.clear();
    await r.run('set_filter', { column: 'team', values: ['Red'] });
    await r.undo(3);
    expect([...s.filters]).toEqual([['team', { values: ['Red'] }]]);
    await r.run('set_filter', { column: 'weapon', values: ['crossbow'] });
    await r.undo(2);
    await r.undo(5);
    expect([...s.filters]).toEqual([['team', { values: ['Red'] }]]);
    await r.undoAll();
    expect([...s.filters]).toEqual([]);
    expect(s.map).toBe('old');
  });

  it('keeps what the user changed since', async () => {
    const { host, s } = fakeHost();
    const r = new Runner(host);
    const o = await r.run('draw_area', GOOD.draw_area);
    s.touched.add(s.areas[0].id);
    await r.undoAll();
    expect(s.areas).toHaveLength(1);
    expect(o.ok && o.step.kept).toBe(true);
  });

  it('refuses what does not fit, says why, and changes nothing', async () => {
    const { host, state, s } = fakeHost();
    const was = state();
    const r = new Runner(host);
    const bad: [string, unknown][] = [
      ['rm_rf', {}],
      ['__proto__', {}],
      ['constructor', {}],
      ['set_filter', { column: 'weapon' }],
      ['set_filter', { column: 'weapon', values: ['spoon'] }],
      ['set_filter', { column: 'colour', values: ['red'] }],
      ['set_filter', { column: 'speed', min: 9, max: 2 }],
      ['set_filter', { column: 'weapon', values: ['bow'], also: 1 }],
      ['go_to_time', { seconds: '90' }],
      ['go_to_time', { seconds: -1 }],
      ['go_to_time', { seconds: NaN }],
      ['go_to_time', { seconds: 90 }],
      ['pick_match', { match: 'm9' }],
      ['move_camera', {}],
      ['move_camera', { x: 1e9, z: 0 }],
      ['move_camera', { view: 'top', x: 1, z: 1 }],
      ['draw_area', { name: 'x', x: 1, z: 1, radius: 0 }],
      ['add_chart', { area: 'nowhere', by: 'team' }],
      ['compare', { sides: [{ column: 'team', values: ['Red'] }] }],
      ['show_finding', { number: 7 }],
      ['show_finding', { number: 1.5 }],
      ['load_map', { map: '../../secret' }],
      ['load_map', 'Ridge'],
    ];
    for (const [name, args] of bad) {
      const o = await r.run(name, args);
      expect(o.ok, `${name} ${JSON.stringify(args)}`).toBe(false);
      expect((forModel(o) as { why: string }).why.length).toBeGreaterThan(3);
    }
    expect(state()).toBe(was);
    expect(s.calls).toBe(0);
    expect(r.steps).toEqual([]);
  });

  it('needs data for all but loading a map, and laps for what is about laps', async () => {
    const f = fakeHost(null);
    const r = new Runner(f.host);
    for (const c of COMMANDS) expect((await r.run(c.name, GOOD[c.name])).ok, c.name).toBe(c.name === 'load_map' || !!c.laps);
    f.host.laps = () => null;
    for (const c of COMMANDS.filter((x) => x.laps)) expect(await r.run(c.name, GOOD[c.name])).toMatchObject({ ok: false, error: { key: 'noLaps' } });
  });

  it('tells a lap corner by corner, and one corner with its advice', async () => {
    const r = new Runner(fakeHost(null).host);
    const all = await r.run('race_corners', {});
    expect(all).toMatchObject({ ok: true, step: { done: { key: 'corners', values: { name: 'Red car #1' } } } });
    expect((all as { step: { done: { result: unknown[] } } }).step.done.result).toEqual([
      { label: 'T1', lost: 0.41, brakes_later: -12, slowest: 89, slowest_diff: -3, text: 'braked 12 m earlier' },
      { label: 'T2-T3', lost: -0.1, slowest: 140, slowest_diff: 2, text: '' },
      { label: 'total', lost: 0.31 },
    ]);
    // The third bend is driven as one with the second.
    expect(await r.run('race_corners', { corner: 3 })).toMatchObject({ ok: true, step: { done: { key: 'corner', values: { corner: 'T2-T3' } } } });
    expect(await r.run('race_corners', { corner: 1 })).toMatchObject({ step: { done: { result: [{ text: 'braked 12 m earlier Brake later.', against: 'Red car #2' }] } } });
    expect(await r.run('race_corners', { lap: 'blue' })).toMatchObject({ ok: false, error: { key: 'lap' } });
    expect(await r.run('show_corner', { corner: 9 })).toMatchObject({ ok: false, error: { key: 'corner' } });
  });

  it('puts back what a command that fails half way had changed', async () => {
    const { host, state } = fakeHost();
    const was = state();
    host.showFinding = () => {
      host.setFilter('weapon', { values: ['bow'] });
      throw new Error('boom');
    };
    const said = console.error;
    console.error = () => {};
    const o = await new Runner(host).run('show_finding', { number: 1 });
    console.error = said;
    expect(o).toMatchObject({ ok: false, error: { key: 'failed' } });
    expect(state()).toBe(was);
  });

  it('runs one after the other however they are asked, and stops', async () => {
    const { host, s } = fakeHost();
    const r = new Runner(host);
    await Promise.all([r.run('pick_match', { match: 'm1' }), r.run('go_to_time', { seconds: 1 }), r.run('go_to_time', { seconds: 2 })]);
    expect(s.time).toBe(2);
    const c = new AbortController();
    c.abort();
    expect(await r.run('go_to_time', { seconds: 3 }, c.signal)).toMatchObject({ ok: false, error: { key: 'stopped' } });
    expect(s.time).toBe(2);
  });

  it('describes itself in the form model services take', () => {
    const plain = (p: Prop): void => {
      expect(['number', 'integer', 'string', 'array', 'object']).toContain(p.type);
      if (p.type === 'array') plain(p.items);
      if (p.type === 'object') Object.values(p.properties).forEach(plain);
    };
    for (const c of COMMANDS) {
      expect(c.name).toMatch(/^[a-z_]{3,40}$/);
      expect(c.about.length).toBeGreaterThan(20);
      expect(c.params.type).toBe('object');
      Object.values(c.params.properties).forEach(plain);
    }
    // Only what the user decides reads files.
    expect(COMMANDS.filter((c) => c.ask).map((c) => c.name)).toEqual(['load_map']);
    expect(command('toString')).toBeNull();
  });

  it('takes null as not given, and nothing it does not know', () => {
    expect(checkArgs(command('count')!.params, { by: null, most: 3 })).toEqual({ most: 3 });
    expect(checkArgs(command('count')!.params, undefined)).toEqual({});
    expect(() => checkArgs(command('count')!.params, JSON.parse('{"__proto__":{"x":1}}'))).toThrow();
  });

  it('finds a name as a person writes it', () => {
    expect(pickName('BOW', ['crossbow', 'bow'])).toBe('bow');
    expect(pickName('cross', ['crossbow', 'bow'])).toBe('crossbow');
    expect(pickName('', ['bow'])).toBeNull();
    expect(pickName('m', ['m1', 'm2'])).toBeNull();
  });

  it('leaves filters and map to the host of a shared session', async () => {
    const f = fakeHost();
    f.host.locked = () => true;
    const r = new Runner(f.host);
    const was = f.state();
    for (const name of ['set_filter', 'clear_filter', 'show_finding', 'pick_match', 'load_map']) expect(await r.run(name, GOOD[name])).toMatchObject({ ok: false, error: { key: 'locked' } });
    expect(f.state()).toBe(was);
    expect((await r.run('move_camera', GOOD.move_camera)).ok).toBe(true);
  });

  it('quotes a value from a file so it stays a value in the comparison', () => {
    const nasty = ['a" or team == "Blue', 'back\\slash" or true', "it's `odd`"];
    const schema = { cols: [{ name: 'we`ird" name', key: 'k', type: 'cat', labels: [...nasty, 'x'] }] } as unknown as ExprSchema;
    for (const v of nasty) expect(bindPredicate(filterText('we`ird" name', [v]), schema)).toBeTruthy();
    const one = JSON.stringify(bindPredicate(filterText('we`ird" name', [nasty[0]]), schema));
    expect(one).not.toMatch(/"or"/);
  });
});
