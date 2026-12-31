/**
 * What happens to new replays: one default for every game, and a row per game that follows it until the user
 * changes something there (docs/library.md). The same settings as in the Watcher's window: both read and write
 * one file, so whichever window changes something changes it for both.
 */

import { useCallback, useEffect, useState } from 'react';
import { t, useLang } from '../i18n';
import { confirmDialog, toast } from '../ui/shell/kit';
import { extractorIcon } from '../extractors/icon';
import { lib, type After, type GameRow, type NoteRow, type OlderAnswer, type ReplaysAnswer } from './api';
import { canonGame, date, gameMark, size } from './games';
import { pickFolder } from './pickFolder';

/** Why a replay waits, stays or failed, in words: codes from the core, then the converter's own words after a bar. */
export function reasonWords(reason: string | null): string {
  if (!reason) return '';
  const [codes, own] = reason.split('|', 2);
  const known = /^[a-zA-Z]+(,[a-zA-Z]+)*$/.test(codes) && codes.split(',').every((c) => REASONS.has(c));
  const words = known ? codes.split(',').map((c) => t(`library.why.${c}`)).join(' ') : codes;
  return own ? `${words} (${own})` : words;
}

/**
 * The same, split for the page: a sentence everybody understands, and what only helps when looking for the cause (a
 * converter's own words, an exit code) for behind "Details".
 */
export function reasonParts(reason: string | null): { words: string; detail: string } {
  if (!reason) return { words: '', detail: '' };
  const [codes, own] = reason.split('|', 2);
  const known = /^[a-zA-Z]+(,[a-zA-Z]+)*$/.test(codes) && codes.split(',').every((c) => REASONS.has(c));
  if (!known) return { words: t('library.why.converterFailed'), detail: reason };
  return { words: codes.split(',').map((c) => t(`library.why.${c}`)).join(' '), detail: own ?? '' };
}
const REASONS = new Set([
  'nobody', 'length', 'lost', 'incomplete', 'noCheck', 'noVerdict', 'uncounted', 'noVersion', 'noSum', 'noConverter', 'diskFull', 'unreadable', 'cancelled', 'gone', 'before', 'network', 'noBin', 'binSmall', 'notConverted', 'taken', 'inUse',
]);

/** One line on what happens to a game's new replays. */
export function ruleWords(r: { watch: boolean; convert: boolean; after: After }): string {
  if (!r.watch) return t('library.new.sayOff');
  if (!r.convert) return t('library.new.sayManual');
  return t(`library.new.say.${r.after}`);
}

function GameIcon({ g }: { g: GameRow }) {
  const [bad, setBad] = useState(false);
  if (g.converter && !bad) return <img className="lib-new-icon" src={extractorIcon(g.converter.id, 64)} alt="" onError={() => setBad(true)} />;
  const m = gameMark(canonGame(g.id) || g.id);
  return (
    <span className="lib-new-icon mark" style={{ ['--hue' as string]: String(m.hue) }} aria-hidden="true">
      {m.mark}
    </span>
  );
}

function AfterChoice({ value, games, onChange }: { value: After; games: boolean; onChange: (a: After) => void }) {
  return (
    <label>
      <span>{t('library.new.after')}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as After)}>
        <option value="keep">{t('library.new.after.keep')}</option>
        <option value="move">{t('library.new.after.move')}</option>
        {games && <option value="delete">{t('library.new.after.delete')}</option>}
      </select>
    </label>
  );
}

/** Where a folder is picked: the app's dialog, or typed in a browser. */
function FolderLine({ label, ok, onAdd }: { label: string; ok?: string; onAdd: (path: string) => void }) {
  const [path, setPath] = useState('');
  const add = (p: string) => {
    if (!p.trim()) return;
    onAdd(p.trim());
    setPath('');
  };
  return (
    <form
      className="lib-add-row"
      onSubmit={(e) => {
        e.preventDefault();
        add(path);
      }}
    >
      <input value={path} onChange={(e) => setPath(e.target.value)} placeholder={label} aria-label={label} />
      <button type="button" onClick={() => void pickFolder(label).then((p) => p && add(p))}>
        {t('library.add.browse')}
      </button>
      <button type="submit" disabled={!path.trim()}>
        {ok ?? t('library.new.add')}
      </button>
    </form>
  );
}

/** Of a game that deletes its own replays: a copy of each in the library, and the room they take. */
export function CopySwitch({ c, rule, set }: { c: NonNullable<GameRow['copies']>; rule: GameRow['rule']; set: (p: Record<string, unknown>) => Promise<void> }) {
  const bin = rule.after === 'delete';
  return (
    <>
      <label className="lib-check">
        <input type="checkbox" checked={rule.copy} disabled={!rule.watch || bin} onChange={(e) => void set({ copy: e.target.checked })} data-usage="ctl:lib.newCopy" />
        <span className="lib-check-label">{t('library.new.copy')}</span>
      </label>
      <div className="lib-hint">
        {bin ? t('library.new.copyBin') : `${c.keeps ? t('library.new.copyKeeps', { count: c.keeps }) : t('library.new.copyDeletes')} ${c.copies ? t('library.new.copyHas', { count: c.copies, size: size(c.copiesBytes) }) : t('library.new.copyNone', { count: c.files, size: size(c.bytes) })}`}
      </div>
    </>
  );
}

function GameRule({ g, change }: { g: GameRow; change: (id: string, patch: Record<string, unknown>) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const r = g.rule;
  const set = (p: Record<string, unknown>) => change(g.id, p);
  const after = async (a: After) => {
    if (a === 'delete' && !(await confirmDialog(t('library.new.deleteAsk', { game: g.name }), t('library.new.deleteOk'), t('library.new.deleteTitle')))) return;
    await set({ after: a });
  };
  const looks = g.doubtful + g.failed;
  return (
    <div className={`lib-new-game${open ? ' open' : ''}${r.watch ? '' : ' off'}`} data-game={g.id}>
      <div className="lib-new-row">
        <button type="button" className="lib-new-head" aria-expanded={open} onClick={() => setOpen(!open)} disabled={!g.files}>
          <GameIcon g={g} />
          <span className="lib-new-name">
            <strong>{g.name}</strong>
            <small>{g.files ? ruleWords(r) : r.watch ? t('library.new.sayLive') : t('library.new.sayLiveOff')}</small>
          </span>
          {r.own && g.files && <span className="lib-tag">{t('library.new.own')}</span>}
          {!g.found && <span className="lib-hint">{t('library.new.notFound')}</span>}
          {g.waiting > 0 && <span className="lib-count on">{t('library.new.waiting', { count: g.waiting })}</span>}
          {looks > 0 && <span className="lib-count bad">{t('library.new.looks', { count: looks })}</span>}
          {g.files && <span className="lib-caret" aria-hidden="true" />}
        </button>
        <label className="lib-new-switch" title={t('library.new.watchGame', { game: g.name })}>
          <input type="checkbox" role="switch" checked={r.watch} aria-label={t('library.new.watchGame', { game: g.name })} onChange={(e) => void set({ watch: e.target.checked })} />
        </label>
      </div>
      {open && (
        <div className="lib-new-body">
          <label className="lib-check">
            <input type="checkbox" checked={r.convert} disabled={!r.watch} onChange={(e) => void set({ convert: e.target.checked })} />
            <span className="lib-check-label">{t('library.new.convert')}</span>
          </label>
          <AfterChoice value={r.after} games onChange={(a) => void after(a)} />
          {r.after === 'delete' && <div className="lib-hint warn">{t('library.new.deleteNote')}</div>}
          {g.copies && <CopySwitch c={g.copies} rule={r} set={set} />}
          {g.converter && !g.converter.installed && <div className="lib-hint warn">{t('library.new.noConverter', { name: g.converter.name })}</div>}
          <div className="lib-new-folders">
            <span>{t('library.new.folders')}</span>
            {(g.folders ?? []).map((f) => (
              <code key={f}>{f}</code>
            ))}
            {r.folders.map((f) => (
              <div key={f} className="lib-new-folder">
                <code>{f}</code>
                <button type="button" className="lib-icon-btn" title={t('library.new.dropFolder')} aria-label={t('library.new.dropFolder')} onClick={() => void set({ folders: r.folders.filter((x) => x !== f) })}>
                  ×
                </button>
              </div>
            ))}
            {!g.folders?.length && !r.folders.length && <span className="lib-hint">{t('library.new.noFolders')}</span>}
            <FolderLine label={t('library.new.addFolder')} onAdd={(p) => void set({ folders: [...r.folders.filter((x) => x !== p), p] })} />
          </div>
          <div className="lib-new-folders">
            <span>{t('library.new.output')}</span>
            {r.output ? (
              <div className="lib-new-folder">
                <code>{r.output}</code>
                <button type="button" className="small" onClick={() => void set({ output: null })}>
                  {t('library.new.outputBack')}
                </button>
              </div>
            ) : (
              <code>{g.output}</code>
            )}
            <FolderLine label={t('library.new.outputOther')} ok={t('library.new.use')} onAdd={(p) => void set({ output: p })} />
          </div>
          {r.own && (
            <button type="button" className="lib-new-back" onClick={() => void set({ watch: null, convert: null, after: null, output: null, copy: null })} data-usage="cmd:lib.newDefault">
              {t('library.new.back')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** What did not simply come through, and why. */
export function ReplayNotes({ notes, log }: { notes: NoteRow[]; log?: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? notes : notes.slice(0, 6);
  if (!notes.length) return null;
  return (
    <div className="lib-new-notes">
      <h3>{t('library.new.notes')}</h3>
      {shown.map((n) => (
        <div key={n.path} className={`lib-new-note ${n.state}`} title={n.path}>
          <span className={`lib-tag${n.state === 'failed' ? ' bad' : ''}`}>{t(`library.new.state.${n.state}`)}</span>
          <span className="lib-new-file">{n.name}</span>
          <span className="lib-hint">
            {size(n.size)} · {date(n.at)}
          </span>
          <div className="lib-hint">{n.state === 'new' ? t('library.why.writing') : reasonParts(n.reason).words}</div>
          {n.state !== 'new' && reasonParts(n.reason).detail && (
            <details className="lib-details">
              <summary>{t('library.insp.label')}</summary>
              <div className="lib-hint">{reasonParts(n.reason).detail}</div>
            </details>
          )}
        </div>
      ))}
      {notes.length > 6 && (
        <button type="button" className="lib-link" onClick={() => setAll(!all)}>
          {all ? t('library.facet.fewer') : t('library.facet.more', { count: notes.length - 6 })}
        </button>
      )}
      {log && (
        <details className="lib-details">
          <summary>{t('library.new.logTitle')}</summary>
          <div className="lib-hint">{t('library.new.log', { path: log })}</div>
        </details>
      )}
    </div>
  );
}

/** "Only new ones", remembered per game with the time converting came on there: switched on anew, it is asked again. */
const NO_KEY = '3dheat.library.olderNo';
function saidNo(): Record<string, number> {
  try {
    return (JSON.parse(localStorage.getItem(NO_KEY) ?? '{}') as Record<string, number> | null) ?? {};
  } catch {
    return {};
  }
}

/** The older replays to ask about: not those of games the user said no to. */
export function olderToAsk(o: OlderAnswer, no: Record<string, number>): OlderAnswer {
  const games = o.games.filter((g) => no[g.id] !== g.since);
  return { games, count: games.reduce((n, g) => n + g.count, 0), bytes: games.reduce((n, g) => n + g.bytes, 0) };
}

export function olderWords(o: OlderAnswer): string {
  const v = { count: o.count, size: size(o.bytes) };
  return o.games.length === 1 ? t('library.new.olderOf', { ...v, game: o.games[0].name }) : t('library.new.older', v);
}

async function answerOlder(o: OlderAnswer, yes: boolean): Promise<void> {
  if (!yes) {
    try {
      localStorage.setItem(NO_KEY, JSON.stringify({ ...saidNo(), ...Object.fromEntries(o.games.map((g) => [g.id, g.since])) }));
    } catch {
      // Not remembered: asked again next time.
    }
    return;
  }
  try {
    const r = await lib.takeOlder(o.games.map((g) => g.id));
    toast(t('library.new.olderTaken', { count: r.taken }), 'good', 4000);
  } catch (e) {
    toast((e as Error).message, 'bad', 5000);
  }
}

/** Asks once in a dialog, where converting was switched on away from the settings (the first question of the Library). */
export async function askOlder(): Promise<void> {
  const o = await lib.older().then((r) => olderToAsk(r, saidNo())).catch(() => null);
  if (o?.count) await answerOlder(o, await confirmDialog(olderWords(o), t('library.new.olderYes')));
}

/** Converting was switched on, and replays from before have no match yet: one line that offers them. */
export function OlderLine({ o, answer }: { o: OlderAnswer | null; answer: (yes: boolean) => void }) {
  if (!o?.count) return null;
  return (
    <div className="lib-new-older" role="status">
      <span>{olderWords(o)}</span>
      <button type="button" className="primary" onClick={() => answer(true)} data-usage="cmd:lib.olderConvert">
        {t('library.new.olderYes')}
      </button>
      <button type="button" onClick={() => answer(false)} data-usage="cmd:lib.olderNo">
        {t('library.new.olderNo')}
      </button>
    </div>
  );
}

export function ReplayRules() {
  useLang();
  const [a, setA] = useState<ReplaysAnswer | null>(null);
  const [notes, setNotes] = useState<NoteRow[]>([]);
  const [older, setOlder] = useState<OlderAnswer | null>(null);
  const [rest, setRest] = useState(false);
  const [find, setFind] = useState('');
  const load = useCallback(async () => {
    try {
      const [r, n] = await Promise.all([lib.replays(), lib.replayNotes()]);
      setA(r);
      setNotes(n.replays);
    } catch {
      // Said by the status line.
    }
  }, []);
  useEffect(() => {
    void load();
    // Another window (the Watcher's) may change them, and replays come in meanwhile.
    const id = window.setInterval(() => void load(), 4000);
    return () => window.clearInterval(id);
  }, [load]);
  // Looked for when the rules change, not every few seconds: it reads the games' folders.
  const rules = a?.games ? JSON.stringify([a.default, a.games.map((g) => [g.rule, g.converter?.installed])]) : '';
  const findOlder = useCallback(() => lib.older().then((r) => setOlder(olderToAsk(r, saidNo()))).catch(() => setOlder(null)), []);
  useEffect(() => {
    if (rules) void findOlder();
  }, [rules, findOlder]);
  if (!a?.games) return null;
  const answer = async (yes: boolean) => {
    if (!older) return;
    setOlder(null);
    await answerOlder(older, yes);
    await Promise.all([load(), findOlder()]);
  };
  const patch = async (p: Record<string, unknown>) => {
    await lib.patchSettings({ replays: p }).catch((e: Error) => toast(e.message, 'bad', 5000));
    await load();
  };
  const d = a.default;
  const hit = (g: GameRow) => !find || g.name.toLowerCase().includes(find.toLowerCase());
  const here = a.games.filter((g) => g.found && hit(g));
  const others = a.games.filter((g) => !g.found && hit(g));
  const game = (id: string, p: Record<string, unknown>) => patch({ games: { [id]: p } });
  return (
    <section className="lib-new" id="library-new-replays">
      <h2>{t('library.new.title')}</h2>
      <div className="lib-hint">{t('library.new.hint')}</div>
      <div className="lib-new-default">
        <strong>{t('library.new.default')}</strong>
        <label className="lib-check">
          <input type="checkbox" checked={d.watch} onChange={(e) => void patch({ default: { watch: e.target.checked } })} />
          <span className="lib-check-label">{t('library.new.watch')}</span>
        </label>
        <label className="lib-check">
          <input type="checkbox" checked={d.convert} disabled={!d.watch} onChange={(e) => void patch({ default: { convert: e.target.checked } })} data-usage="ctl:lib.newConvert" />
          <span className="lib-check-label">{t('library.new.convert')}</span>
        </label>
        <OlderLine o={older} answer={(yes) => void answer(yes)} />
        <label className="lib-check">
          <input type="checkbox" checked={d.copy} disabled={!d.watch} onChange={(e) => void patch({ default: { copy: e.target.checked } })} data-usage="ctl:lib.newCopyAll" />
          <span className="lib-check-label">{t('library.new.copyAll')}</span>
        </label>
        <AfterChoice value={d.after} games={false} onChange={(v) => void patch({ default: { after: v } })} />
        <div className="lib-hint">{t('library.new.defaultNote')}</div>
      </div>
      {a.games.length > 12 && <input type="search" className="lib-new-find" value={find} onChange={(e) => setFind(e.target.value)} placeholder={t('library.new.find')} aria-label={t('library.new.find')} />}
      {here.map((g) => (
        <GameRule key={g.id} g={g} change={game} />
      ))}
      {others.length > 0 && !find && (
        <button type="button" className="lib-link" aria-expanded={rest} onClick={() => setRest(!rest)}>
          {rest ? t('library.new.hideOthers') : t('library.new.others', { count: others.length })}
        </button>
      )}
      {(rest || find !== '') && others.map((g) => <GameRule key={g.id} g={g} change={game} />)}
      <ReplayNotes notes={notes} log={a.log} />
    </section>
  );
}
