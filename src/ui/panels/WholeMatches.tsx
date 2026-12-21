import { useMemo, useState } from 'react';
import { countBy, dayOf, passesFilter, type MatchOrder, type MatchUnit, type SubsetChoice } from '../../data/wholeMatches';
import { formatBytes } from '../../data/memory';
import { formatCount } from '../../data/synth';
import { useMatchSubset, useSubsetNow } from '../../state/matchSubset';
import { openMass, useMass } from '../../mass/client';
import { int, list, t, useLang } from '../../i18n';
import { Check } from '../controls';
import { reveal } from '../shell/commands';
import { useShell } from '../shell/shellStore';

/**
 * The data panel's choice of matches (`data/wholeMatches.ts`): whole matches
 * or every Nth row when a pick is too big, which matches, and how many. Also
 * the lines that say, once loaded, that the data is some of the pick's matches.
 */

export interface WholeMatchesProps {
  units: MatchUnit[];
  /** The matches the choice allows, in the order they are taken. */
  ordered: MatchUnit[];
  /** What would load now; null while every row of every match does. */
  chosen: MatchUnit[] | null;
  /** How many of `ordered` fit, whole. */
  maxFit: number;
  /** Whether loading everything needs a stride. */
  strideNeeded: boolean;
  /** The stride that would make everything fit. */
  stride: number;
  /** What all of it needs, and the budget it is held to. */
  need: number;
  budget: number;
  /** For picking by hand: the matches newest first would load (as many as fit). */
  suggest: string[];
  /** Its own choice between whole matches and all of them; false where the choice is above it (ui/docks/HowMuch.tsx). */
  ways?: boolean;
}

const SHOWN = 150;

/** The data panel's choice of matches, opened and in view: beside "How much to load" in the docks' window. */
export function showMatchChoice(): void {
  const label = useShell.getState().layout === 'docks' ? 'wholeMatches.title' : undefined;
  void reveal({ path: ['heat.sourcePanel.title'], label }).then(() => document.querySelector<HTMLElement>('[data-testid="whole-matches"]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
}

const orderLabel = (o: MatchOrder): string => t(`wholeMatches.order.${o}`);

/** Two digits of a time, for the hand-pick list (UTC, as the files name it). */
const when = (ms: number | null) => (ms === null ? '—' : new Date(ms).toISOString().slice(0, 16).replace('T', ' '));

export function WholeMatchesField(p: WholeMatchesProps) {
  useLang();
  const choice = useMatchSubset((s) => s.choice);
  const setMode = useMatchSubset((s) => s.setMode);
  const patchChoice = useMatchSubset((s) => s.patchChoice);
  // Choosing matches is choosing whole matches, also where they were only on offer.
  const patch = (x: Partial<SubsetChoice>) => {
    patchChoice(x);
    if (useMatchSubset.getState().mode === 'auto') setMode('whole');
  };
  const [showAll, setShowAll] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const { units, ordered, chosen, maxFit, strideNeeded } = p;
  // How many whole matches fit at all: picked by hand, as many as newest first would load.
  const fitAll = choice.order === 'hand' ? p.suggest.length : maxFit;
  const maps = useMemo(() => countBy(units, 'map').filter(([m]) => m), [units]);
  const modes = useMemo(() => countBy(units, 'mode').filter(([m]) => m), [units]);
  const hasPlayers = useMemo(() => units.some((u) => u.players.length > 0), [units]);
  const on = !!chosen;
  const f = choice.filter;
  const setFilter = (x: Partial<SubsetChoice['filter']>) => patch({ filter: { ...f, ...x } });
  const filtered = f.map || f.mode || f.from || f.to || f.player || f.name;

  const tick = (id: string, yes: boolean) => {
    const have = new Set(choice.hand);
    if (yes) have.add(id);
    else have.delete(id);
    patch({ hand: [...have] });
  };
  // The list to tick from: every match the filter lets through, newest first.
  const handList = useMemo(
    () => (choice.order === 'hand' ? units.filter((u) => passesFilter(u, choice.filter)).sort((a, b) => (b.started ?? 0) - (a.started ?? 0)) : []),
    [units, choice.order, choice.filter],
  );
  const ticked = new Set(choice.hand);

  // How the matches loaded spread: over maps, or over modes when the pick is on one map.
  const byMap = maps.length > 1;
  const chosenMaps = chosen ? countBy(chosen, byMap ? 'map' : 'mode').filter(([m]) => m) : [];
  const days = chosen
    ? chosen
        .map((u) => dayOf(u.started))
        .filter(Boolean)
        .sort()
    : [];

  return (
    <div className="field whole-matches" data-testid="whole-matches">
      <div className="label">
        <span>{t('wholeMatches.title')}</span>
        <span className="val">
          {on
            ? t('wholeMatches.ofTotal', {
                count: chosen.length,
                total: units.length,
              })
            : t('wholeMatches.all', { total: units.length })}
        </span>
      </div>
      {strideNeeded && (
        <div className="hint" style={{ color: 'var(--warm)' }}>
          {fitAll > 0
            ? t('wholeMatches.tooBig', {
                total: units.length,
                need: formatBytes(p.need),
                budget: formatBytes(p.budget),
                fit: fitAll,
              })
            : t('wholeMatches.noneFits', {
                total: units.length,
                need: formatBytes(p.need),
                budget: formatBytes(p.budget),
              })}
        </div>
      )}
      {p.ways !== false && (
      <div className="whole-matches-ways" role="radiogroup" aria-label={t('wholeMatches.how')}>
        <label className={on ? 'on' : ''}>
          <input type="radio" name="whole-matches-way" checked={on} disabled={strideNeeded && fitAll === 0} onChange={() => setMode('whole')} />
          <span>
            <b>{strideNeeded ? t('wholeMatches.way.whole') : t('wholeMatches.way.some')}</b>
            {strideNeeded && fitAll > 0 && <span className="whole-tag">{t('wholeMatches.recommended')}</span>}
            <br />
            <span className="hint">{t('wholeMatches.way.wholeHint')}</span>
          </span>
        </label>
        <label className={!on ? 'on' : ''}>
          <input type="radio" name="whole-matches-way" checked={!on} onChange={() => setMode('stride')} />
          <span>
            <b>
              {strideNeeded
                ? t('wholeMatches.way.stride', {
                    total: units.length,
                    stride: int(p.stride),
                  })
                : t('wholeMatches.way.all', { total: units.length })}
            </b>
            <br />
            <span className="hint">{strideNeeded ? t('wholeMatches.way.strideHint') : t('wholeMatches.way.allHint')}</span>
          </span>
        </label>
      </div>
      )}

      {on && (
        <>
          <div className="row wrap" style={{ gap: 6 }}>
            <label className="whole-matches-pick">
              <span>{t('wholeMatches.which')}</span>
              <select data-testid="whole-matches-order" value={choice.order} onChange={(e) => patch({ order: e.target.value as MatchOrder })}>
                {(['newest', 'oldest', 'random', 'hand'] as MatchOrder[]).map((o) => (
                  <option key={o} value={o}>
                    {orderLabel(o)}
                  </option>
                ))}
              </select>
            </label>
            {choice.order === 'random' && (
              <button type="button" title={t('wholeMatches.reshuffleTitle', { seed: choice.seed })} onClick={() => patch({ seed: (choice.seed % 999_999) + 1 })}>
                {t('wholeMatches.reshuffle')}
              </button>
            )}
            {choice.order !== 'hand' && (
              <label className="whole-matches-pick">
                <span>{t('wholeMatches.howMany')}</span>
                <input
                  className="narrow"
                  type="number"
                  min={0}
                  step={1}
                  data-testid="whole-matches-count"
                  value={choice.count > 0 ? choice.count : ''}
                  placeholder={String(maxFit)}
                  onChange={(e) =>
                    patch({
                      count: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                    })
                  }
                />
              </label>
            )}
          </div>
          {choice.order !== 'hand' && (
            <div className="hint">
              {choice.count > 0 ? (
                <>
                  {t('wholeMatches.countSet', { fit: maxFit })}{' '}
                  <button type="button" className="link" onClick={() => patch({ count: 0 })}>
                    {t('wholeMatches.asManyAsFit')}
                  </button>
                </>
              ) : (
                t('wholeMatches.countFit', {
                  fit: maxFit,
                  filtered: ordered.length,
                })
              )}
            </div>
          )}
          {choice.order !== 'hand' && (maps.length > 1 || modes.length > 1) && (
            <div className="row wrap" style={{ gap: 6 }}>
              {maps.length > 1 && <Check label={t('wholeMatches.spreadMaps')} checked={choice.balance === 'maps'} onChange={(v) => patch({ balance: v ? 'maps' : 'none' })} />}
              {modes.length > 1 && <Check label={t('wholeMatches.spreadModes')} checked={choice.balance === 'modes'} onChange={(v) => patch({ balance: v ? 'modes' : 'none' })} />}
            </div>
          )}

          <button type="button" className="link" aria-expanded={filterOpen || !!filtered} onClick={() => setFilterOpen(!filterOpen)}>
            {filtered
              ? t('wholeMatches.filterOn', {
                  count: ordered.length,
                  total: units.length,
                })
              : t('wholeMatches.filter')}
          </button>
          {(filterOpen || filtered) && (
            <div className="whole-matches-filter">
              {maps.length > 1 && (
                <label>
                  <span>{t('wholeMatches.map')}</span>
                  <select value={f.map} onChange={(e) => setFilter({ map: e.target.value })}>
                    <option value="">{t('wholeMatches.any')}</option>
                    {maps.map(([m, n]) => (
                      <option key={m} value={m}>{`${m} (${n})`}</option>
                    ))}
                  </select>
                </label>
              )}
              {modes.length > 1 && (
                <label>
                  <span>{t('wholeMatches.mode')}</span>
                  <select value={f.mode} onChange={(e) => setFilter({ mode: e.target.value })}>
                    <option value="">{t('wholeMatches.any')}</option>
                    {modes.map(([m, n]) => (
                      <option key={m} value={m}>{`${m} (${n})`}</option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                <span>{t('wholeMatches.from')}</span>
                <input type="date" value={f.from} onChange={(e) => setFilter({ from: e.target.value })} />
              </label>
              <label>
                <span>{t('wholeMatches.to')}</span>
                <input type="date" value={f.to} onChange={(e) => setFilter({ to: e.target.value })} />
              </label>
              {hasPlayers && (
                <label>
                  <span>{t('wholeMatches.player')}</span>
                  <input type="text" value={f.player} placeholder={t('wholeMatches.playerHint')} onChange={(e) => setFilter({ player: e.target.value })} />
                </label>
              )}
              <label>
                <span>{t('wholeMatches.name')}</span>
                <input type="text" value={f.name} placeholder={t('wholeMatches.nameHint')} onChange={(e) => setFilter({ name: e.target.value })} />
              </label>
              {filtered && (
                <button
                  type="button"
                  className="link"
                  onClick={() =>
                    patch({
                      filter: {
                        map: '',
                        mode: '',
                        from: '',
                        to: '',
                        player: '',
                        name: '',
                      },
                    })
                  }
                >
                  {t('wholeMatches.clearFilter')}
                </button>
              )}
            </div>
          )}

          {choice.order === 'hand' && (
            <div className="whole-matches-hand" data-testid="whole-matches-hand">
              <div className="row wrap" style={{ gap: 6 }}>
                <button type="button" onClick={() => patch({ hand: p.suggest })}>
                  {t('wholeMatches.tickNewest')}
                </button>
                <button type="button" onClick={() => patch({ hand: [] })}>
                  {t('wholeMatches.tickNone')}
                </button>
              </div>
              <div className="whole-matches-list" role="list">
                {(showAll ? handList : handList.slice(0, SHOWN)).map((u) => (
                  <label key={u.id} role="listitem" className={ticked.has(u.id) ? 'on' : ''} title={u.id}>
                    <input type="checkbox" checked={ticked.has(u.id)} onChange={(e) => tick(u.id, e.target.checked)} />
                    <span className="when">{when(u.started)}</span>
                    <span className="what">{(maps.length > 1 ? [u.map, u.mode].filter(Boolean).join(' · ') : '') || (modes.length > 1 ? u.mode : '') || u.id}</span>
                    <span className="size">{t('wholeMatches.rows', { rows: formatCount(u.rows) })}</span>
                  </label>
                ))}
              </div>
              {!showAll && handList.length > SHOWN && (
                <button type="button" className="link" onClick={() => setShowAll(true)}>
                  {t('wholeMatches.showAll', { count: handList.length })}
                </button>
              )}
            </div>
          )}

          {chosen.length > 0 ? (
            <div className="hint" data-testid="whole-matches-summary">
              {t('wholeMatches.summary', {
                count: chosen.length,
                total: units.length,
                order: orderLabel(choice.order),
                rows: formatCount(chosen.reduce((s, u) => s + u.rows, 0)),
              })}
              {chosenMaps.length > 1 && (
                <>
                  <br />
                  {list(
                    // By map, or by mode where all are on one map: each in its own words.
                    chosenMaps.slice(0, 6).map(([m, n]) => (byMap ? t('wholeMatches.onMap', { count: n, map: m }) : t('wholeMatches.inMode', { count: n, mode: m }))),
                    'unit',
                  )}
                  {chosenMaps.length > 6 ? ` ${t(byMap ? 'wholeMatches.moreMaps' : 'wholeMatches.moreModes', { count: chosenMaps.length - 6 })}` : ''}
                </>
              )}
              {days.length > 0 && (
                <>
                  <br />
                  {days[0] === days[days.length - 1]
                    ? t('wholeMatches.oneDay', { day: days[0] })
                    : t('wholeMatches.days', {
                        from: days[0],
                        to: days[days.length - 1],
                      })}
                </>
              )}
            </div>
          ) : (
            <div className="hint" style={{ color: 'var(--bad)' }}>
              {choice.order === 'hand' ? t('wholeMatches.noneTicked') : t('wholeMatches.noneLeft')}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Under "Loaded": which part of the pick the data is, a way to choose again, and more when more fits now. */
export function SubsetLoadedLine() {
  useLang();
  const sub = useSubsetNow();
  const offer = useMatchSubset((s) => s.offer);
  if (!sub) return null;
  const more = offer && offer.fit > Math.max(sub.loaded, sub.fitAtLoad) && sub.order !== 'hand' ? Math.min(offer.fit, sub.total) : 0;
  return (
    <div className="hint subset-loaded" data-testid="subset-loaded">
      <b>{t('wholeMatches.loaded', { count: sub.loaded, total: sub.total })}</b> {t('wholeMatches.loadedHow', { order: orderLabel(sub.order) })}
      <div className="row wrap" style={{ gap: 6, marginTop: 4 }}>
        {offer?.change && (
          <button type="button" onClick={offer.change}>
            {t('wholeMatches.change')}
          </button>
        )}
        {more > 0 && offer?.loadMore && (
          <button type="button" className="primary" data-testid="subset-load-more" onClick={offer.loadMore}>
            {more >= sub.total ? t('wholeMatches.loadAll', { total: sub.total }) : t('wholeMatches.loadMore', { count: more })}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * For a panel that sums matches up (insights, outcome, win rate): it covers
 * the matches loaded, not every match picked. Nothing while the data is all of them.
 */
export function SubsetNote() {
  useLang();
  const sub = useSubsetNow();
  if (!sub) return null;
  return (
    <div className="hint subset-note" data-testid="subset-note" style={{ color: 'var(--warm)' }}>
      {t('wholeMatches.note', { count: sub.loaded, total: sub.total })}
    </div>
  );
}

/** In mass analysis: it reads match summaries, so it can take every match picked, not only those loaded. */
export function MassSubsetNote() {
  useLang();
  const sub = useSubsetNow();
  const matches = useMass((s) => s.facets?.matches ?? 0);
  if (!sub || matches >= sub.total) return null;
  return (
    <div className="hint subset-note" data-testid="mass-subset-note">
      {t('wholeMatches.massNote', { count: sub.loaded, total: sub.total })}{' '}
      <button
        type="button"
        onClick={() =>
          void openMass(sub.allFiles.map((file) => ({ file, path: file.name }))).then((ok) => {
            if (ok) useMass.getState().set({ open: true });
          })
        }
      >
        {t('wholeMatches.massAll', { total: sub.total })}
      </button>
    </div>
  );
}
