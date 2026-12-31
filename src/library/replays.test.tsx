/** New replays, and where the library is: what the pages say, and that they change only what the user changed. */
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '../i18n';
import { answerConfirm } from '../ui/shell/kit';
import { lib, type SetupCheck } from './api';
import { size } from './games';
import { askOlder, CopySwitch, OlderLine, olderToAsk, olderWords, reasonParts, reasonWords, ReplayNotes, ruleWords } from './LibraryReplays';
import { checkWords, firstChoice } from './LibrarySetup';

const fine: SetupCheck = { path: 'D:\\3DHeat Library', error: null, exists: false, empty: true, library: false, free: 500e9, little: false, system: false, network: false, removable: false };

afterEach(() => vi.unstubAllGlobals());

describe('new replays', () => {
  it('says in one line what happens to a game', () => {
    expect(ruleWords({ watch: false, convert: true, after: 'delete' })).toBe(t('library.new.sayOff'));
    expect(ruleWords({ watch: true, convert: false, after: 'delete' })).toBe(t('library.new.sayManual'));
    expect(ruleWords({ watch: true, convert: true, after: 'delete' })).toBe(t('library.new.say.delete'));
  });

  it('gives every reason in words, and a converter its own', () => {
    expect(reasonWords('nobody,lost')).toBe(`${t('library.why.nobody')} ${t('library.why.lost')}`);
    expect(reasonWords('incomplete|A new message')).toBe(`${t('library.why.incomplete')} (A new message)`);
    expect(reasonWords('the converter ended with code 2')).toBe('the converter ended with code 2');
  });

  it('keeps a converter\'s own words and exit codes behind "Details"', () => {
    expect(reasonParts('the converter ended with code 2: error: not a replay')).toEqual({ words: t('library.why.converterFailed'), detail: 'the converter ended with code 2: error: not a replay' });
    expect(reasonParts('incomplete|A new message')).toEqual({ words: t('library.why.incomplete'), detail: 'A new message' });
    expect(reasonParts('nobody')).toEqual({ words: t('library.why.nobody'), detail: '' });
    const html = renderToStaticMarkup(<ReplayNotes log="x/originals.jsonl" notes={[{ path: 'D:/r/b.wrpl', name: 'b.wrpl', game: 'warthunder', size: 25, state: 'failed', reason: 'the converter ended with code 2', at: 0 }]} />);
    // In the page, but only inside a closed fold.
    expect(html).toMatch(/<details[^>]*><summary>[^<]*<\/summary><div[^>]*>the converter ended with code 2<\/div><\/details>/);
    expect(html).toMatch(/<details[^>]*><summary>[^<]*<\/summary><div[^>]*>[^<]*x\/originals\.jsonl<\/div><\/details>/);
    expect(html.replace(/<details[\s\S]*?<\/details>/g, '')).not.toMatch(/code 2|originals\.jsonl/);
  });

  /** A doubt or a reason the core may name has a sentence here. */
  it('knows every code of the core', () => {
    const verify = readFileSync('native/crates/library/src/verify.rs', 'utf8');
    const doubts = verify.slice(verify.indexOf('pub enum Doubt {'), verify.indexOf('impl Doubt')).match(/^ {4}[A-Z]\w+,/gm)!.map((s) => s.trim().replace(',', ''));
    const intake = readFileSync('native/crates/library/src/intake.rs', 'utf8') + readFileSync('native/crates/library/src/sys.rs', 'utf8');
    const codes = [...doubts.map((d) => d[0].toLowerCase() + d.slice(1)), ...[...intake.matchAll(/Some\("([a-z]+[A-Z]?[a-zA-Z]*)"\)/g)].map((m) => m[1]).filter((c) => !['otherGame', 'rec'].includes(c))];
    expect(codes.length).toBeGreaterThan(12);
    for (const c of codes) expect(reasonWords(c), c).not.toMatch(/^[a-zA-Z]+$|library\./);
  });

  it('shows a doubtful replay with its reason and the log', () => {
    const html = renderToStaticMarkup(<ReplayNotes log="x/originals.jsonl" notes={[{ path: 'D:/r/a.wrpl', name: 'a.wrpl', game: 'warthunder', size: 2048, state: 'doubtful', reason: 'noVerdict', at: 0 }]} />);
    expect(html).toContain('a.wrpl');
    expect(html).toContain('x/originals.jsonl');
    expect(html).toContain(t('library.new.state.doubtful'));
  });

  it('offers copies for a game that deletes its replays, and says what they take', () => {
    const c = { keeps: 30, files: 31, bytes: 55e6, copies: 0, copiesBytes: 0, folder: 'x' };
    const rule = { watch: true, convert: false, after: 'keep' as const, copy: false, folders: [], output: null, own: false };
    const draw = (p = {}, r = {}) => renderToStaticMarkup(<CopySwitch c={{ ...c, ...p }} rule={{ ...rule, ...r }} set={async () => {}} />);
    expect(draw()).toContain(t('library.new.copyKeeps', { count: 30 }));
    expect(draw()).toContain(t('library.new.copyNone', { count: 31, size: size(55e6) }));
    expect(draw({ keeps: null, copies: 61, copiesBytes: 107e6 })).toContain(t('library.new.copyHas', { count: 61, size: size(107e6) }));
    expect(draw()).not.toContain('checked');
    expect(draw({}, { after: 'delete' })).toContain('disabled');
  });

  it('offers the replays that waited before converting came on, until the user says no', async () => {
    const wt = { id: 'warthunder', name: 'War Thunder', since: 50, count: 10, bytes: 2e9 };
    const all = { games: [wt, { id: 'cs2', name: 'Counter-Strike 2', since: 70, count: 2, bytes: 1e9 }], count: 12, bytes: 3e9 };
    expect(olderToAsk(all, {})).toEqual(all);
    expect(olderToAsk(all, { warthunder: 50 })).toEqual({ games: [all.games[1]], count: 2, bytes: 1e9 });
    // Switched on anew: asked again.
    expect(olderToAsk(all, { warthunder: 40, cs2: 40 }).count).toBe(12);
    const html = renderToStaticMarkup(<OlderLine o={all} answer={() => {}} />);
    expect(html).toContain(t('library.new.older', { count: 12, size: size(3e9) }));
    expect(html).toContain(t('library.new.olderYes'));
    expect(html).toContain(t('library.new.olderNo'));
    expect(olderWords(olderToAsk(all, { cs2: 70 }))).toContain('War Thunder');
    expect(renderToStaticMarkup(<OlderLine o={olderToAsk(all, { warthunder: 50, cs2: 70 })} answer={() => {}} />)).toBe('');

    const store: Record<string, string> = {};
    const sent: string[] = [];
    vi.stubGlobal('window', { setTimeout: () => 0 });
    vi.stubGlobal('localStorage', { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => void (store[k] = v) });
    vi.stubGlobal('fetch', (async (_: string, init?: RequestInit) => {
      if (init?.method === 'POST') sent.push(String(init.body));
      return Response.json(init?.method === 'POST' ? { taken: 12 } : all);
    }) as typeof fetch);
    const ask = async (yes: boolean) => {
      const p = askOlder();
      await vi.waitFor(() => expect(answerConfirm(yes)).toBe(true));
      await p;
    };
    await ask(true);
    expect(sent).toEqual(['{"games":["warthunder","cs2"]}']);
    await ask(false);
    await askOlder();
    expect(answerConfirm(false)).toBe(false);
    expect(sent).toHaveLength(1);
    // The line stands right under the switch, and the first question of the Library asks too.
    const page = readFileSync('src/library/LibraryReplays.tsx', 'utf8');
    expect(page.indexOf('<OlderLine')).toBeGreaterThan(page.indexOf('ctl:lib.newConvert'));
    expect(page.indexOf('<OlderLine')).toBeLessThan(page.indexOf('ctl:lib.newCopyAll'));
    expect(readFileSync('src/library/LibrarySetup.tsx', 'utf8')).toMatch(/switchedOn\.current\) void askOlder\(\)/);
  });

  it('sends only what changed', async () => {
    const sent: string[] = [];
    vi.stubGlobal('fetch', (async (_: string, init?: RequestInit) => (sent.push(String(init?.body)), Response.json({ settings: {} }))) as typeof fetch);
    await lib.patchSettings({ replays: { games: { cs2: null } } });
    expect(sent).toEqual(['{"replays":{"games":{"cs2":null}}}']);
    // The settings page hands on patches too, never the settings as it read them.
    expect(readFileSync('src/library/LibraryMaps.tsx', 'utf8')).not.toMatch(/save\(\{ \.\.\.s/);
  });

  /** Deleting is switched on per game only. */
  it('offers no deleting as the default', () => {
    expect(readFileSync('src/library/LibraryReplays.tsx', 'utf8')).toContain('<AfterChoice value={d.after} games={false}');
  });
});

describe('where the library should be', () => {
  it('warns of a small, a system and a network drive', () => {
    expect(checkWords(fine).filter((w) => w.warn || w.bad)).toEqual([]);
    expect(checkWords({ ...fine, free: 9e9, little: true, system: true }).filter((w) => w.warn)).toHaveLength(2);
    expect(checkWords({ ...fine, network: true }).map((w) => w.text)).toContain(t('library.setup.network'));
    expect(checkWords({ ...fine, error: 'wholeDisk' })).toEqual([{ text: t('library.setup.error.wholeDisk'), bad: true }]);
  });

  it('says why a drive is suggested, and only for the suggestion', () => {
    expect(checkWords({ ...fine, path: 'H:\\3DHeat Library' }, true).map((w) => w.text)).toEqual([t('library.setup.mostRoom', { drive: 'H:', size: size(500e9) })]);
    expect(checkWords(fine).map((w) => w.text)).toEqual([t('library.setup.free', { size: size(500e9) })]);
  });

  it('ticks the new folder first when the drive of the old ones is nearly full', () => {
    const h = { what: 'levelsDir', path: 'E:\\levels', files: 3, bytes: 9, more: false, free: 56e9, full: true };
    const a = { done: false, root: null, here: [h], propose: 'H:\\3DHeat Library', mostRoom: true, better: true, convert: false, envLevels: null };
    expect(firstChoice(a)).toBe('root');
    expect(firstChoice({ ...a, better: false })).toBe('existing');
    expect(firstChoice({ ...a, better: false, here: [] })).toBe('root');
  });

  it('has a sentence for every error of the core', () => {
    const setup = readFileSync('native/crates/library/src/setup.rs', 'utf8');
    const errors = [...setup.slice(setup.indexOf('pub fn check'), setup.indexOf('let free')).matchAll(/Some\("(\w+)"\)/g)].map((m) => m[1]);
    expect(errors).toHaveLength(5);
    for (const e of [...errors, 'notWritable']) expect(t(`library.setup.error.${e}`)).not.toContain('library.setup');
  });
});
