/**
 * A card of the Library's grid (LibraryGrid.tsx): its picture and the marks on it. Design review RA-30. Made-up items.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { t } from '../i18n';
import type { Item, Job } from './api';
import { Card } from './LibraryGrid';
import { JobRow } from './LibraryQueue';
import { useLibrary } from './store';

const item = (over: Partial<Item>): Item => ({
  id: 7,
  kind: 'match',
  format: '3dheat',
  name: 'made_up.3dheat',
  title: 'Made up',
  game: 'warthunder',
  map: 'made_up_field',
  mode: null,
  type: null,
  started: null,
  duration: null,
  players: null,
  outcome: null,
  size: 10,
  thumb: false,
  rating: 0,
  flag: 0,
  label: null,
  missing: false,
  conv: null,
  converter: null,
  converterVersion: null,
  event: null,
  teams: null,
  rows: null,
  ...over,
});
const card = (over: Partial<Item>) => renderToStaticMarkup(<Card it={item(over)} index={0} selected={false} focused={false} token="tok" />);

describe('a card of the Library', () => {
  it('says that the replay of a match is kept, in the row where other marks go', () => {
    const html = card({ original: true });
    expect(html).toMatch(new RegExp(`<span class="lib-marks"><span class="lib-mark"[^>]*>${t('library.mark.original')}</span></span>`));
    expect(card({ original: false })).toContain('<span class="lib-marks"></span>');
  });

  it('shows its own picture, else the one the catalogue names, else the mark of its game', () => {
    expect(card({ thumb: true })).toMatch(/<img class="lib-thumb-img" src="[^"]*thumb\/tok\/7"/);
    expect(card({ thumbOf: 12 })).toMatch(/<img class="lib-thumb-img" src="[^"]*thumb\/tok\/12"/);
    expect(card({})).toContain('lib-thumb-none');
  });
});

describe('a replay that is being converted', () => {
  // The card went on saying "Not converted" while it was, and the queue showed the converter's own command lines (2026-12-31).
  const job = (state: Job['state']): Job => ({ id: 1, kind: 'convert', item: 7, extractor: 'made-up', extractorVersion: '1.0.0', game: 'cs2', label: 'made_up.dem', state, progress: 0.5, message: 'made-up.exe --out C:/x --level y', hint: null, attempts: 1, created: 0, started: 0, finished: null });
  // (Rendered to text a component sees the store's first state.)
  const set = (jobs: Job[]) => void Object.assign(useLibrary.getInitialState(), { jobs });
  afterEach(() => set([]));

  it('says so on its card, and only there', () => {
    const tag = (over: Partial<Item> = {}) => renderToStaticMarkup(<Card it={item({ kind: 'replay', conv: 'none', ...over })} index={0} selected={false} focused={false} token="tok" />);
    expect(tag()).toContain(t('library.conv.none'));
    for (const state of ['running', 'queued'] as const) {
      set([job(state)]);
      expect(tag()).toContain(t(`library.conv.${state}`));
      expect(tag()).not.toContain(t('library.conv.none'));
      expect(tag({ id: 8 })).toContain(t('library.conv.none'));
    }
    set([job('done')]);
    expect(tag({ conv: 'current' })).toContain(t('library.conv.current'));
  });

  it('shows no command line while it runs, but the reason when it failed', () => {
    expect(renderToStaticMarkup(<JobRow j={job('running')} />)).not.toContain('--level');
    expect(renderToStaticMarkup(<JobRow j={{ ...job('failed'), message: 'Not a demo.' }} />)).toContain('Not a demo.');
  });
});
