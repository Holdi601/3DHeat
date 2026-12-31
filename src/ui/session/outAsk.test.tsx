import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it } from 'vitest';
import { useGoesOut, type Out } from '../../session/goesOutState';
import { useSessionStore } from '../../session/store';
import { dataOut } from './shareFlow';
import { OutAsk } from './OutAsk';

// (A page rendered to text reads a store's first state.)
const show = (role: 'host' | 'viewer', out: Out | null, state: 'off' | 'joined' = 'joined') => {
  Object.assign(useGoesOut.getInitialState(), { waiting: out ? { [out.key]: out } : {} });
  Object.assign(useSessionStore.getInitialState(), { state, role });
  return renderToStaticMarkup(<OutAsk />);
};
afterEach(() => void show('viewer', null, 'off'));

it('asks whoever opened a file on the World map, and says what it can show', () => {
  const place: Out = { kind: 'place', key: 'place|1', n: 1 };
  for (const role of ['host', 'viewer'] as const) expect(show(role, place)).toContain('where you live');
  expect(show('viewer', { kind: 'hits', key: 'hits|1', n: 2 })).toBe('');
  expect(show('host', { kind: 'hits', key: 'hits|1', n: 2 })).toContain('out-ask');
});

it('sharing recorded routes says that they can show where somebody lives', () => {
  const of = (name: string) => ({ picked: [{ file: new File(['x'], name) }], matches: 1 }) as unknown as Parameters<typeof dataOut>[0];
  expect(dataOut(of('walk.gpx'))).toContain('where somebody lives');
  expect(dataOut(of('match.parquet'))).not.toContain('where somebody lives');
});
