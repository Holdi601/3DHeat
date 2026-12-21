/** The data panel out of sight: there only while files handed over to load by themselves wait for one. */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dataTaken, dataWaiting, handData, handPicked, useDataHandoff } from '../../session/dataRefs';

vi.mock('./SourcePanel', () => ({ SourcePanel: () => createElement('i', null, 'panel') }));
// The server's render reads a store's first state; here the state now.
vi.mock('../../session/dataRefs', async (orig) => {
  const real = (await orig()) as typeof import('../../session/dataRefs');
  return { ...real, useDataHandoff: Object.assign((f: (s: ReturnType<typeof real.useDataHandoff.getState>) => unknown) => f(real.useDataHandoff.getState()), real.useDataHandoff) };
});
const { SourceInWaiting } = await import('./SourceInWaiting');

const file = () => new File(['t,x,y\n'], 'm.csv');
const shown = () => /<div hidden.*panel/.test(renderToStaticMarkup(createElement(SourceInWaiting)));

describe('files handed over while no data panel is up', () => {
  beforeEach(() => useDataHandoff.setState({ files: null, picked: null, nonce: 0, load: false, taken: 0 }));

  it('the host\'s data brings a panel up out of sight until one has begun to load it', () => {
    expect(shown()).toBe(false);
    handPicked([{ file: file(), relativePath: 'a/m.csv' }], true);
    expect(dataWaiting(useDataHandoff.getState())).toBe(true);
    expect(shown()).toBe(true);
    dataTaken();
    expect(shown()).toBe(false);
    // The host's next data: again.
    handData([file()], true);
    expect(shown()).toBe(true);
  });

  it('files a person picked wait for the panel they can be loaded in', () => {
    handPicked([{ file: file(), relativePath: 'm.csv' }]);
    expect(shown()).toBe(false);
  });

  it('is on every tab without a data panel of its own', () => {
    const app = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
    expect(app).toMatch(/\(raceTab \|\| planTab \|\| globeTab\) && <SourceInWaiting \/>/);
  });
});
