import { describe, expect, it } from 'vitest';
import { asking, isContentState, itemWord, noticeButton, noticesOf, noticeText, noticeWarning, pausedLine, pollMs, skippedLines, workingLine, type ContentState, type Notice } from './content';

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

  it('follow a running look closely, else every 20 seconds', () => {
    expect(pollMs(null)).toBe(20_000);
    expect(pollMs(state({}))).toBe(20_000);
    expect(pollMs(state({ checking: true }))).toBe(2_000);
    const tool = { id: 'heat3d-x', name: 'Fake', source: 'index' as const, verb: 'check-new' as const, checkedAt: 1, skipped: 'running' as const, error: null, checking: false, extracting: true, everyHours: 6 };
    expect(pollMs(state({ tools: [tool] }))).toBe(2_000);
    expect(skippedLines(state({ tools: [tool] }))).toEqual(['Fake: not looked at, the game was running. It tries again soon.']);
  });
});
