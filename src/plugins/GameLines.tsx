/**
 * "Your games" in the docks: one line per game with its state in words and one
 * button for the next step (gameLine.ts). The arrow in front unfolds the
 * game's single maps and what else its tool can do; one game at a time. The
 * classic layout keeps its cards (GamesPage.tsx).
 */

import { useEffect, useMemo, useState } from 'react';
import { fetchCatalogIndex, type CatalogItem } from '../data/catalogIndex';
import { formatBytes } from '../data/memory';
import { ask } from '../extractors/manager';
import { setAutoExtract, useContent } from '../extractors/content';
import { news } from '../extractors/content';
import { ContentNoticeList, useContentWatch } from '../extractors/ContentNotices';
import { t, useLang, dateOnly } from '../i18n';
import { Check } from '../ui/controls';
import { Icon } from '../ui/shell/Icon';
import { confirmDialog, toast } from '../ui/shell/kit';
import { extractShare, extractWords } from './extractWords';
import { failedLine, foldLines, gameLine, mapLines, mapsHeld, orderLines, withNews, type MapLineOf } from './gameLine';
import { Card, contentWords, getContent, UpdateDialog } from './GamesPage';
import { chooseFolder, FolderDialog, FolderOf } from './GameFolder';
import { useGames } from './gamesStore';
import { askAllMaps, someMapsWords } from './getMap';
import { errorSentence, holdOf, pluginProgress, pluginStatus, type Plugin, type PluginsState } from './plugins';

const say = (e: unknown) => toast(String((e as Error).message ?? e), 'bad', 6000);
const act = (path: string, json?: unknown) => useGames.getState().act('POST', path, json).catch(say);

export function GameLines({ state, words }: { state: PluginsState; words: string }) {
  useLang();
  const [open, setOpen] = useState('');
  const [all, setAll] = useState(false);
  const w = words.trim().toLowerCase();
  const games = useMemo(() => orderLines(state.plugins.filter((p) => p.kind === 'game')), [state]);
  const tools = state.plugins.filter((p) => p.kind === 'tool');
  const hit = (p: Plugin) => !w || `${p.name} ${p.games.map((g) => g.name).join(' ')}`.toLowerCase().includes(w);
  const found = games.filter(hit);
  const { shown, rest } = w || all ? { shown: found, rest: [] as Plugin[] } : foldLines(found);
  const news = withNews(games);
  const queue = useGames((s) => s.queue);
  const off = games.filter((p) => gameLine(p).dot === 'off').length;
  const line = (p: Plugin) => <Line key={p.id} p={p} state={state} open={open === p.id} onOpen={() => setOpen(open === p.id ? '' : p.id)} />;
  return (
    <div className="game-lines" data-testid="games-page">
      <div className="game-sum">
        <span>{[t('games.sum.found', { count: games.length - off }), news.length ? t('games.sum.news', { count: news.length }) : t('games.sum.noNews'), off ? t('games.sum.off', { count: off }) : ''].filter(Boolean).join(' · ')}</span>
        {news.length > 0 && (
          <button type="button" className="primary" data-testid="games-get-new" disabled={queue.length > 0} onClick={() => void getInTurn(news.map((p) => p.id))}>
            {t('games.sum.get')}
          </button>
        )}
      </div>
      <NewThings />
      {shown.map(line)}
      {rest.length > 0 && (
        <button type="button" className="game-rest" data-testid="games-rest" onClick={() => setAll(true)}>
          <Icon name="chevron" size={14} />
          {t('games.rest', { count: rest.length })}: {restWords(rest)}
        </button>
      )}
      {!found.length && <p className="hint">{t('games.findNone')}</p>}
      {!w && tools.length > 0 && (
        <>
          <h4 className="dw-head">{t('games.tools')}</h4>
          {tools.map(line)}
        </>
      )}
      {!w && <KeptCurrent state={state} />}
      <p className="hint">{t('games.notAffiliated')}</p>
    </div>
  );
}

const restWords = (rest: Plugin[]) => {
  const off = rest.filter((p) => gameLine(p).dot === 'off').length;
  return [rest.length > off ? t('games.sum.current', { count: rest.length - off }) : '', off ? t('games.sum.off', { count: off }) : ''].filter(Boolean).join(', ');
};

/** What the regular look found, while it waits for an answer (src/extractors/ContentNotices.tsx). */
function NewThings() {
  const state = useContentWatch();
  const list = news(state);
  return list.length ? <ContentNoticeList list={list} max={3} /> : null;
}

/** The list at the left of the page: every game with its state's dot, and looking for games again. */
export function GameSide({ words, setWords }: { words: string; setWords: (w: string) => void }) {
  useLang();
  const state = useGames((s) => s.state);
  const [looking, setLooking] = useState(false);
  const w = words.trim().toLowerCase();
  const games = useMemo(() => orderLines((state?.plugins ?? []).filter((p) => p.kind === 'game')), [state]);
  if (!state) return null;
  return (
    <>
      <input type="search" value={words} placeholder={t('games.find')} aria-label={t('games.find')} data-testid="games-find" onChange={(e) => setWords(e.target.value)} />
      <nav aria-label={t('games.title')} className="game-side">
        {games
          .filter((p) => !w || p.name.toLowerCase().includes(w))
          .map((p) => (
            <button key={p.id} type="button" onClick={() => setWords(w === p.name.toLowerCase() ? '' : p.name)} title={stateWords(p)}>
              <i className={`game-dot ${gameLine(p).dot}`} />
              {p.name}
            </button>
          ))}
      </nav>
      <button
        type="button"
        className="game-look"
        disabled={looking}
        onClick={() => {
          setLooking(true);
          void act('/plugins/refresh?fresh=1').finally(() => setLooking(false));
        }}
      >
        <Icon name="search" size={15} />
        {looking ? t('games.lookingUpdates') : t('games.lookAgain')}
      </button>
      <button type="button" className="game-look" title={t('games.folder.about')} data-usage="games:folder" data-testid="games-add-folder" onClick={() => void chooseFolder()}>
        <Icon name="folder" size={15} />
        {t('games.folder.add')}
      </button>
      <FolderDialog />
    </>
  );
}

function when(at: number): string {
  const d = new Date(at * 1000);
  return d.toDateString() === new Date().toDateString() ? t('games.line.today') : dateOnly(d);
}

/** The state of a game in words. */
export function stateWords(p: Plugin): string {
  const { step } = gameLine(p);
  const status = pluginStatus(p);
  const c = p.maps?.counts;
  if (status === 'unavailable') return t('games.unavailable');
  if (status === 'busy') {
    const done = pluginProgress(p);
    return done === null ? t('games.installing') : t('games.downloading', { pct: Math.round(done * 100) });
  }
  if (status === 'extracting') {
    const x = p.maps?.extract;
    if (x?.running && x.total) return extractWords(x);
    if (p.models?.extract?.running && p.models.program !== p.maps?.program) return t('games.gettingModels');
    return t('games.extracting');
  }
  if (status === 'failed') return errorSentence(failedLine(p));
  switch (step) {
    case 'update':
      return t('games.line.tool', { to: p.updates[0]?.to ?? '' });
    case 'newMaps':
      return p.maps?.status && mapsHeld(p)?.held ? t('games.line.new', { count: c!.new }) : t('games.newMaps', { count: c!.new });
    case 'allMaps':
      return someMapsWords(p);
    case 'changedMaps':
      return t('games.line.changed', { count: c!.changed + c!.outdated });
    case 'models':
      return t('games.line.noModels');
    case 'catalogue':
      return t('games.line.noList');
    case 'finish':
      return t('games.status.partial');
    case 'where':
      return t('games.line.off');
    case 'add':
      return p.detected ? t('games.line.nothing') : t('games.line.off');
    default: {
      const at = p.maps?.status?.at;
      return at ? t('games.line.currentAt', { when: when(at) }) : t('games.line.current');
    }
  }
}

/** The next step of a game, done. An update of its tool asks first, by its caller. */
export async function nextStep(p: Plugin): Promise<void> {
  const { step } = gameLine(p);
  const maps = encodeURIComponent(p.maps?.program ?? p.main);
  switch (step) {
    case 'add':
    case 'finish':
    case 'retry':
      await act(`/plugins/install/${encodeURIComponent(p.id)}?extract=1`);
      return;
    case 'newMaps':
      await act(`/extract/${maps}`, { new: true });
      return;
    case 'allMaps':
      if (await askAllMaps(p, useGames.getState().state?.free ?? null)) await act(`/extract/${maps}`, { new: true });
      return;
    case 'changedMaps':
      await act(`/extract/${maps}`, { changed: true, outdated: true });
      return;
    case 'models':
    case 'catalogue':
      await getContent(p, step).catch(say);
      return;
    case 'cancel':
      for (const x of [p.maps, p.models, p.catalogue]) if (x?.extract?.running) await act(`/cancel/${encodeURIComponent(x.program)}`);
      return;
    case 'where':
      await chooseFolder(p);
      return;
    case 'check':
      await act(`/status/${maps}?fresh=1`);
  }
}

const running = (p: Plugin | undefined) => !!p && ['busy', 'extracting'].includes(pluginStatus(p));

/** Gets the new maps of each, one game after the other: a computer reads one game's files at a time. */
export async function getInTurn(ids: string[], wait = 2000): Promise<void> {
  const set = useGames.setState;
  if (useGames.getState().queue.length) return;
  set({ queue: ids });
  try {
    for (const id of ids) {
      const now = () => useGames.getState().state?.plugins.find((x) => x.id === id);
      set((s) => ({ queue: s.queue.filter((x) => x !== id) }));
      const p = now();
      if (!p || !withNews([p]).length) continue;
      await nextStep(p);
      await useGames.getState().reload();
      while (running(now())) {
        await new Promise((r) => setTimeout(r, wait));
        await useGames.getState().reload();
      }
    }
  } finally {
    set({ queue: [] });
  }
}

function stepWords(p: Plugin): string {
  const { step } = gameLine(p);
  const c = p.maps?.counts;
  switch (step) {
    case 'add':
      return p.detected ? t('games.step.add') : t('games.step.addAnyway');
    case 'finish':
      return t('games.finish');
    case 'retry':
      return t('games.step.retry');
    case 'update':
      return t('games.step.update');
    case 'newMaps':
      return t('games.step.new', { count: c!.new });
    case 'allMaps':
      return t('maps.all.button');
    case 'changedMaps':
      return t('games.step.changed', { count: c!.changed + c!.outdated });
    case 'models':
    case 'catalogue':
      return t(contentWords(p, step).get);
    case 'cancel':
      return t('games.step.cancel');
    case 'where':
      return t('games.step.where');
    default:
      return t('games.step.check');
  }
}

function Line({ p, state, open, onOpen }: { p: Plugin; state: PluginsState; open: boolean; onOpen: () => void }) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const { dot, step } = gameLine(p);
  const waits = useGames((s) => s.queue.includes(p.id));
  const words = waits ? t('games.line.waits') : stateWords(p);
  const held = mapsHeld(p);
  const x = p.maps?.extract;
  const progress = pluginProgress(p) ?? extractShare(x);
  const notOut = p.programs.find((q) => q.needed && !q.installed && q.latestError)?.latestError;
  const size = p.programs.filter((q) => q.needed && !q.installed).reduce((s, q) => s + (q.latestSize ?? 0), 0);
  const where = p.detected ?? '';
  const has = [where, held ? t('games.line.maps', held) : '', p.models?.entries.some((e) => e.state === 'current') ? t('games.line.models') : ''].filter(Boolean).join(' · ');
  const primary = ['add', 'finish', 'update', 'newMaps', 'changedMaps'].includes(step ?? '') && dot === 'todo';
  return (
    <section className={`game-line is-${dot}`} data-plugin={p.id} data-step={step ?? ''}>
      <div className="game-row">
        <button type="button" className="ghost game-fold" aria-expanded={open} aria-label={t('games.line.unfold', { name: p.name })} title={t('games.line.unfold', { name: p.name })} onClick={onOpen}>
          <Icon name="chevron" size={14} />
        </button>
        <i className={`game-dot ${dot}`} />
        <div className="game-name">
          <b>{p.name}</b>
          <small title={has || p.what}>{has || p.what}</small>
        </div>
        <span className="game-state" title={words}>
          {words}
        </span>
        {progress !== null && (
          <span className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
            <div style={{ width: `${Math.round(progress * 100)}%` }} />
          </span>
        )}
        {step && (
          <button
            type="button"
            className={primary ? 'primary' : ''}
            disabled={busy || waits || (!!notOut && holdOf(notOut) !== 'noNet' && !p.partial && !p.installed)}
            title={notOut && !p.installed ? (holdOf(notOut) ? errorSentence(notOut) : t('games.notOut', { why: notOut })) : step === 'add' && size > 0 ? formatBytes(size) : undefined}
            data-testid={`games-step-${p.id}`}
            onClick={() => {
              if (step === 'update') return setAsking(true);
              setBusy(true);
              void nextStep(p).finally(() => setBusy(false));
            }}
          >
            {stepWords(p)}
          </button>
        )}
      </div>
      {asking && <UpdateDialog p={p} onClose={() => setAsking(false)} />}
      {open && (
        <div className="game-open">
          <FolderOf p={p} />
          <Maps p={p} />
          <Card p={p} state={state} inside />
        </div>
      )}
    </section>
  );
}

/** A game's single maps: to fetch or to remove by themselves. */
function Maps({ p }: { p: Plugin }) {
  const [items, setItems] = useState<CatalogItem[] | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const games = p.maps?.status?.games;
  const held = p.maps?.counts?.current;
  // Read again once maps came or went.
  useEffect(() => {
    let gone = false;
    fetchCatalogIndex().then(
      (ix) => !gone && setItems(ix?.items ?? []),
      () => !gone && setItems([]),
    );
    return () => void (gone = true);
  }, [held]);
  const lines = useMemo(() => mapLines(games ?? [], items ?? []), [games, items]);
  if (!p.maps || !lines.length) return null;
  const key = (m: MapLineOf) => `${m.game}/${m.id}`;
  const picked = lines.filter((m) => ticked.has(key(m)));
  const program = encodeURIComponent(p.maps.program);
  const running = !!p.maps.extract?.running;
  const get = async () => {
    // One extract at a time: the ticked maps of one of the tool's games.
    const game = picked[0].game;
    await act(`/extract/${program}`, { game, maps: picked.filter((m) => m.game === game).map((m) => m.id) });
    setTicked(new Set(picked.filter((m) => m.game !== game).map(key)));
  };
  const remove = async (list: MapLineOf[]) => {
    const paths = list.map((m) => m.path!);
    const bytes = list.reduce((a, m) => a + (m.bytes ?? 0), 0);
    const again = useContent.getState().state?.autoExtractNew ? ` ${t('games.maps.removeAuto')}` : '';
    if (!(await confirmDialog(t('games.maps.removeAsk', { count: list.length, size: formatBytes(bytes) }) + again, t('games.remove')))) return;
    const { route, reload } = useGames.getState();
    if (!route) return;
    try {
      await ask(route, 'POST', `/levels/remove/${program}`, { paths });
      await ask(route, 'POST', `/status/${program}?fresh=1`);
      setTicked(new Set());
    } catch (e) {
      say(e);
    }
    await reload();
  };
  const there = lines.filter((m) => m.path);
  const pickedThere = picked.filter((m) => m.path);
  const doing = (f: () => Promise<void>) => () => {
    setBusy(true);
    void f().finally(() => setBusy(false));
  };
  return (
    <div className="game-maps" data-testid={`games-maps-${p.id}`}>
      <div className="row wrap">
        <button type="button" disabled={busy || running || !picked.length} onClick={doing(get)}>
          {t('games.maps.get')}
        </button>
        <button type="button" disabled={busy || running || !pickedThere.length} onClick={doing(() => remove(pickedThere))}>
          {t('games.maps.remove')}
        </button>
        <button
          type="button"
          className="ghost"
          disabled={busy || running || !there.length}
          title={t('games.maps.removeAllTitle', { size: formatBytes(there.reduce((a, m) => a + (m.bytes ?? 0), 0)) })}
          onClick={doing(() => remove(there))}
        >
          {t('games.maps.removeAll')}
        </button>
      </div>
      <div className="game-map-list">
        {lines.map((m) => (
          <label key={key(m)}>
            <input
              type="checkbox"
              checked={ticked.has(key(m))}
              disabled={m.state === 'missing' && !m.path}
              onChange={(e) => {
                const next = new Set(ticked);
                if (e.target.checked) next.add(key(m));
                else next.delete(key(m));
                setTicked(next);
              }}
            />
            <span className="name" title={m.id}>
              {m.title}
            </span>
            <span className="val">{m.bytes === null ? '' : formatBytes(m.bytes)}</span>
            <span className={`game-map-state s-${m.state}`}>{t(`games.maps.state.${m.state}`)}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

/** What happens by itself: the two settings, and what never does. */
function KeptCurrent({ state }: { state: PluginsState }) {
  const content = useContent((s) => s.state);
  const programs = state.plugins.flatMap((p) => p.programs).filter((x, i, a) => x.installed && a.findIndex((y) => y.id === x.id) === i);
  const old = programs.filter((x) => state.plugins.some((p) => p.updates.some((u) => u.id === x.id))).length;
  return (
    <div className="game-kept">
      <h4 className="dw-head">{t('games.kept.title')}</h4>
      {content && content.tools.length > 0 && (
        <div>
          <Check label={t('games.kept.maps')} checked={content.autoExtractNew} onChange={(on) => void setAutoExtract(on)} />
          <small>{t('games.kept.mapsWhy', { hours: content.everyHours })}</small>
        </div>
      )}
      <div>
        <Check label={t('games.kept.tools')} checked={state.settings.autoUpdate} onChange={(on) => void act(`/settings?autoUpdate=${on ? 1 : 0}`)} />
        <small>
          {t('games.kept.toolsWhy', { count: programs.length })} {programs.length ? (old ? t('games.kept.old', { count: old }) : t('games.kept.current')) : ''}
        </small>
      </div>
      <div className="game-asks">
        <span>
          <b>{t('games.kept.share')}</b>
          <small>{t('games.kept.shareWhy')}</small>
        </span>
        <span>{t('games.kept.shareAsks')}</span>
      </div>
      {state.free != null && <small>{t('games.free', { size: formatBytes(state.free) })}</small>}
    </div>
  );
}

