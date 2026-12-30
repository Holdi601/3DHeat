import { describe, expect, it } from 'vitest';
import { asking, isContentState, itemWord, noticeButton, noticesOf, noticeText, noticeWarning, pausedLine, pollMs, progressLine, skippedLines, workingLine, type ContentState, type Notice } from './content';

const n = (p: Partial<Notice>): Notice => ({
  key: 'heat3d-x:g:maps',
  tool: 'heat3d-x',
  game: 'g',
  label: 'Fake Racer',
  kind: 'maps',
  count: 3,
  ids: [],
  itemKinds: [],
  replaces: false,
  action: { game: 'g', new: true },
  sig: '0123456789abcdef',
  ...p,
});

const state = (p: Partial<ContentState>): ContentState => ({
  format: '3dheat-content-state',
  autoExtractNew: true,
  everyHours: 6,
  checking: false,
  lastRound: null,
  nextRound: null,
  tools: [],
  notices: [],
  ...p,
});

describe('new content notices', () => {
  it('say what is new, in words', () => {
    expect(noticeText(n({}))).toBe('New maps for Fake Racer: 3. Extract now?');
    expect(noticeText(n({ kind: 'items', itemKinds: ['vehicle'], count: 2 }))).toBe('New vehicles for Fake Racer: 2');
    expect(noticeText(n({ kind: 'items', itemKinds: ['vehicle', 'weapon'], count: 40 }))).toBe('New items for Fake Racer: 40');
    expect(noticeText(n({ kind: 'replace', count: 25, replaces: true }))).toBe('Update 25 maps for Fake Racer? Their game files changed.');
    expect(noticeText(n({ kind: 'added', count: 1, action: null }))).toBe('1 new thing was added for Fake Racer by itself.');
    expect(itemWord(['spaceship'])).toBe('other');
  });

  it('ask before anything is replaced', () => {
    expect(noticeButton(n({}))).toBe('Extract now');
    expect(noticeWarning(n({}))).toBeNull();
    const replace = n({ kind: 'replace', replaces: true });
    expect(noticeButton(replace)).toBe('Update');
    expect(noticeWarning(replace)).toBe('This replaces files you already have.');
    expect(noticeButton(n({ kind: 'items', replaces: true, action: { game: 'g', content: ['catalog'] } }))).toBe('Update the list');
    expect(noticeButton(n({ kind: 'added', action: null }))).toBeNull();
  });

  it('count per extractor, and only what waits for the user', () => {
    const s = state({ notices: [n({}), n({ kind: 'added', key: 'k2', action: null }), n({ tool: 'heat3d-y', key: 'k3' })] });
    expect(noticesOf(s, 'heat3d-x')).toHaveLength(2);
    expect(asking(noticesOf(s, 'heat3d-x'))).toHaveLength(1);
    expect(isContentState(s)).toBe(true);
    expect(isContentState({ format: 'other', notices: [] })).toBe(false);
  });

  it('say what works in the background, and what the look waits for', () => {
    const tool = { id: 'heat3d-x', name: 'Fake', source: 'index' as const, verb: 'check-new' as const, checkedAt: 1, skipped: null, error: null, checking: true, extracting: false, everyHours: 6 };
    expect(workingLine(state({ tools: [tool] }))).toBe('Looking for new things in the background: Fake');
    expect(workingLine(state({ tools: [{ ...tool, extracting: true }] }))).toBe('Adding new things in the background: Fake');
    expect(workingLine(state({ tools: [{ ...tool, checking: false }] }))).toBeNull();
    expect(pausedLine(state({ paused: 'playing' }))).toBe('The regular look waits until nothing plays.');
    expect(pausedLine(state({ paused: 'session' }))).toBe('The regular look waits until you are alone in the session.');
    expect(pausedLine(state({ paused: null }))).toBeNull();
  });

  it('tell without a button: made by a newer extractor, extracted again, waiting for the game (2026-12-23)', () => {
    const newer = n({ kind: 'newer', count: 14, action: null });
    expect(noticeText(newer)).toBe('Fake Racer: 14 maps or lists were made by a newer extractor than yours. They stay as they are.');
    expect(noticeButton(newer)).toBeNull();
    const unknown = n({ kind: 'unknown', count: 52, action: null });
    expect(noticeText(unknown)).toBe('Fake Racer: 52 maps or lists are already there, made by an unknown version of the extractor. They stay as they are.');
    expect(noticeButton(unknown)).toBeNull();
    const again = n({ kind: 'again', count: 14, action: null, replaces: false });
    expect(noticeText(again)).toBe('Fake Racer was extracted again. 14 things could not be read by this version of the extractor.');
    expect(noticeButton(again)).toBeNull();
    expect(noticeText(n({ kind: 'waiting', waits: 'updating', action: null }))).toBe('Fake Racer is updating. New things wait until the game update is done.');
    expect(noticeText(n({ kind: 'waiting', waits: 'running', action: null }))).toBe('Fake Racer is running. New things wait until you close the game.');
    expect(asking([newer, again, n({})])).toHaveLength(1);
  });

  it('show how far an extract is, and how many wait', () => {
    const tool = { id: 'heat3d-x', name: 'Fake', source: 'index' as const, verb: 'check-new' as const, checkedAt: 1, skipped: null, error: null, checking: false, extracting: true, everyHours: 6 };
    expect(progressLine({ ...tool, progress: { total: 12, done: 3, failed: 0, last: 'm3' }, queued: 0 })).toBe('Extracting 3 of 12…');
    expect(progressLine({ ...tool, progress: { total: 12, done: 3, failed: 0, last: 'm3' }, queued: 2 })).toBe('Extracting 3 of 12… 2 more wait.');
    expect(progressLine({ ...tool, progress: null })).toBe('Extracting…');
    expect(progressLine({ ...tool, extracting: false })).toBeNull();
    expect(workingLine(state({ tools: [{ ...tool, progress: { total: 12, done: 3, failed: 0, last: null } }] }))).toBe('Adding new things in the background: Fake (3 of 12)');
  });

  it('follow a running look closely, else every 20 seconds', () => {
    expect(pollMs(null)).toBe(20_000);
    expect(pollMs(state({}))).toBe(20_000);
    expect(pollMs(state({ checking: true }))).toBe(2_000);
    const tool = { id: 'heat3d-x', name: 'Fake', source: 'index' as const, verb: 'check-new' as const, checkedAt: 1, skipped: 'running' as const, error: null, checking: false, extracting: true, everyHours: 6 };
    expect(pollMs(state({ tools: [tool] }))).toBe(2_000);
    expect(skippedLines(state({ tools: [tool] }))).toEqual(['Fake: not looked at, the game was running. It tries again soon.']);
  });
});
