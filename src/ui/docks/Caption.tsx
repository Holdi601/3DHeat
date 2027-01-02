/**
 * The row above the view that says what is in it. The heat: what is counted (six
 * choices), that choice in words, and how many of the moments loaded are drawn.
 * The players: the row "On the map", each kind of thing drawn a switch with its
 * word (mapRow.ts), and in the Heatmap tab the count of the players' matches.
 */

import { useEffect, useMemo, useState } from 'react';
import { bandOf } from '../../cut/moves';
import { countBetween } from '../../cut/heights';
import { int, num, t, useLang } from '../../i18n';
import { roundsOfSplit } from '../../match/roundSplit';
import { SCOPE_ALL } from '../../match/together';
import { hasNearMisses } from '../../nearmiss/model';
import { rowsOf } from '../../state/lineage';
import { useNearMiss } from '../../state/nearMissStore';
import { useObjectivesStore } from '../../state/objectivesStore';
import { useRaceStore } from '../../state/raceStore';
import { useReplayStore } from '../../state/replayStore';
import { useStore, type TimelineSettings } from '../../state/store';
import type { Dataset } from '../../state/types';
import { useEngine } from '../EngineContext';
import { useObjectivesHeld } from '../match/ObjectivesPanel';
import { useShown, type Shown } from '../replay/EffectScope';
import { useRowsDataset } from '../replay/hooks';
import { filterWords } from './picture';
import { bindActions, hit, keyText } from '../shell/shortcuts';
import { Icon, type IconName } from '../shell/Icon';
import { typing } from '../viewKeys';
import { useSoon } from '../useSoon';
import { count, countedIn, countedNow, kindsSteps, type Counted } from './counted';
import { useCut } from './cut';
import { showingOf } from './Transport';
import { ReachArrow } from './ReachParts';
import { AbilityArrow, abilityWord } from './AbilityParts';
import { kindsHeld, matchesHeld, ROW_KEYS, settingsNow, stateOf, step, type RowKind } from './mapRow';
import './caption.css';

/** Fewer moments than this say little: the row says so. */
export const FEW = 100;

const TABS = new Set(['heat', 'match']);

const ICONS: Record<Counted, IconName> = { all: 'all', went: 'move', fired: 'cursor', hit: 'pin', out: 'close', made: 'flag' };

export function Caption() {
  useLang();
  const tab = useRaceStore((s) => s.tab);
  const team = useStore((s) => s.mode === 'team');
  // The heights a level's fit gives do not matter here: only new rows draw the row again.
  const d = useRowsDataset();
  if (!d || !TABS.has(tab)) return null;
  return (
    <div className="caption-row" data-testid="caption-row">
      {team ? <MapRow d={d} /> : <Counting d={d} />}
      {!(team && tab === 'match') && <Moments d={d} short={team} />}
    </div>
  );
}

/** The kinds that are there, and their switches as they stand. */
/** `keys`: the row over the view owns the keys; the copy at the top of the Display page (DESIGN.md RA-22) only shows and switches. */
export function MapRow({ d, keys: owner = true }: { d: Dataset; keys?: boolean }) {
  const engine = useEngine();
  const shown = useShown();
  const objectives = useObjectivesHeld();
  const kinds = useMemo(() => kindsHeld(d, { objectives }), [d, objectives]);
  // What the switches read: drawn again when one of these changes, wherever it was changed.
  useStore((s) => s.team);
  useObjectivesStore((s) => s.on);
  useReplayStore((s) => `${s.overlayLabels}${s.labels}${s.aids.look}${s.aids.vectors}${s.ranges.on}${JSON.stringify(s.dropLines)}`);
  const now = settingsNow(d, shown);

  useEffect(() => {
    if (!engine || !owner) return;
    const press = (key: string) => {
      const kind = kinds.find((k) => ROW_KEYS[k] === key);
      if (kind) step(kind, d, engine.effectsShown);
      return !!kind;
    };
    const keys = [...new Set(Object.values(ROW_KEYS))];
    const onKey = (e: KeyboardEvent) => {
      if (typing(e)) return;
      const key = keys.find((k) => hit(k, e));
      if (!key || !press(key)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const unbind = bindActions(Object.fromEntries(keys.map((k) => [k, () => void press(k)])));
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      unbind();
    };
  }, [engine, d, kinds, owner]);

  if (!kinds.length) return null;
  return (
    <div className="map-row" role="group" aria-label={t('docks.row.label')} data-testid="map-row">
      <span className="map-row-head">{t('docks.row.label')}</span>
      {kinds.map((k) => {
        const s = stateOf(k, now);
        const key = ROW_KEYS[k];
        // Rainbow Six says "Gadgets" for the abilities' switch.
        const word = (x: string) => (k === 'abilities' ? abilityWord(d, `docks.row.${x}`) : t(`docks.row.${x}`));
        const button = (
          <button
            key={k}
            type="button"
            className={s.on ? 'on' : ''}
            aria-pressed={s.on}
            title={`${word(`${k}Title`)}${key ? ` (${keyText(key)})` : ''}`}
            data-usage={`row:${k}`}
            data-testid={`row-${k}`}
            onClick={() => step(k, d, shown)}
          >
            <i aria-hidden />
            {word(k)}
            {s.word && <small>{` · ${wordOf(k, s.word, d, shown)}`}</small>}
          </button>
        );
        return k !== 'abilities' && k !== 'reach' ? (
          button
        ) : (
          <span key={k} className="map-row-pair">
            {button}
            {k === 'reach' ? <ReachArrow d={d} /> : <AbilityArrow d={d} />}
          </span>
        );
      })}
    </div>
  );
}

const wordOf = (k: RowKind, word: string, d: Dataset, shown: Shown) =>
  k !== 'explosions' ? t(`docks.row.${word}`) : word === 'all' ? t('docks.row.all', { count: matchesHeld(d) }) : shown.scope === SCOPE_ALL || shown.scope >= 0 ? t('docks.row.one') : t('docks.row.pick');

/** What is counted: six choices, and the one in force in words. */
function Counting({ d }: { d: Dataset }) {
  const filters = useStore((s) => s.filters);
  const mode = useStore((s) => s.mode);
  const split = useStore((s) => s.split);
  const session = useStore((s) => s.team.session);
  const held = useSoon(kindsSteps, rowsOf(d) as Dataset);
  // The choice under the pointer says its sentence in the place of the one beside the strip (DESIGN.md R3-13).
  const [over, setOver] = useState<Counted | null>(null);
  const choices = held ? countedIn(held) : [];
  const now = held ? countedNow(filters, held) : (['all'] as Counted[]);
  const counts = now ? now.map((c, i) => t(i ? `docks.counted.${c}Also` : `docks.counted.${c}`)).join(', ') : t('docks.counted.some');
  // The near-miss heat (docs/near-misses.md) draws near misses alone, or with the hits: "Where players were" would be untrue.
  const near = useNearMiss((s) => (s.on ? s.show : null));
  const what = near && hasNearMisses(d) ? t(near === 'misses' ? 'nearmiss.title' : `nearmiss.show.${near}`) : counts;
  const matches = matchesHeld(d);
  const of = session >= 0 && d.sessionLabels[session] ? d.sessionLabels[session] : matches > 1 ? t('docks.counted.matches', { count: matches }) : d.name;
  // Who the picture leaves out is said: only these players, only that team.
  const who = filters.filter((f) => f.kind === 'persons' || f.kind === 'teams').map((f) => filterWords(d, f));
  const two = roundsOfSplit(split, d);
  const sides = mode !== 'heat-difference' || split.kind === 'teams' ? [] : two ? [t('docks.counted.rounds', { a: int(two[0]), b: int(two[1]) })] : split.kind === 'categories' && split.pair ? [t('docks.counted.pair', { a: split.pair.groups[0].label, b: split.pair.groups[1].label })] : [t('docks.counted.compared', { column: split.column })];
  const words = [...sides, ...who, of].join(' · ');
  return (
    <>
      {choices.length > 0 && held && (
        <div className="counted" role="group" aria-label={t('docks.counted.label')} data-testid="counted">
          {/* Six bare icons read as tools: the word says they choose what the heat counts. */}
          <span className="counted-head" title={t('docks.counted.label')}>
            {t('docks.counted.head')}
          </span>
          {choices.map((c) => {
            const on = !!now?.includes(c);
            return (
              <button
                key={c}
                type="button"
                className={on ? 'on' : ''}
                aria-pressed={on}
                aria-label={t(`docks.counted.${c}`)}
                title={`${t(`docks.counted.${c}`)}${c === 'all' ? '' : `\n${t('docks.counted.also')}`}`}
                data-usage={`counted:${c}`}
                data-testid={`counted-${c}`}
                onClick={(e) => useStore.getState().setFilters(count(useStore.getState().filters, held, c, e.ctrlKey || e.metaKey))}
                onPointerEnter={() => setOver(c)}
                onPointerLeave={() => setOver(null)}
              >
                <Icon name={ICONS[c]} size={14} />
                {/* From 1600 px each says its word beside its icon (DESIGN.md R3-13). */}
                <span className="counted-word">{t(`docks.counted.word.${c}`)}</span>
              </button>
            );
          })}
        </div>
      )}
      <span className="caption-words" title={`${what} · ${words}`} data-testid="caption-words">
        {over ? (
          <b>{t(`docks.counted.${over}`)}</b>
        ) : (
          <>
            <b>{what}</b>
            {` · ${words}`}
          </>
        )}
      </span>
    </>
  );
}

/** How many of the moments loaded are drawn, exactly; counted while the time stands (CutBar.tsx, `useCounts`). */
function Moments({ d, short }: { d: Dataset; short: boolean }) {
  const drawn = useCut((s) => s.drawn);
  const slice = useStore((s) => s.slice);
  const when = useStore((s) => whenWords(s.timeline));
  const all = d.native?.rows ?? d.count;
  if (short) return <span className="caption-count">{`${t('docks.counted.matches', { count: matchesHeld(d) })} · ${t('docks.counted.moments', { count: all })}`}</span>;
  if (!drawn) return null;
  const band = slice.clipHeat ? bandOf(slice) : null;
  const n = slice.clipHeat && slice.under && drawn.under !== undefined ? drawn.under : band ? countBetween(drawn, band.lo, band.hi) : drawn.total;
  // Of a load too big for the page only every so many-th moment is here to count: said as about.
  const about = drawn.about ? '≈ ' : '';
  return (
    <span className="caption-count" data-testid="caption-count">
      {n < FEW && <em title={t('docks.counted.fewTitle')}>{t('docks.counted.few')}</em>}
      <b>{`${about}${int(n)}`}</b> {when && `${when} · `}
      {t('docks.counted.of', { count: all })}
    </span>
  );
}

/** Of a part of the time, which part: "0 up to now" before the first kill is no riddle. Empty for the whole. */
export function whenWords(tl: Pick<TimelineSettings, 'mode' | 'window' | 'span' | 'windowSeconds'>): string {
  const s = showingOf(tl);
  if (s === 'whole') return '';
  if (s === 'last') return t('docks.counted.last', { s: num(tl.windowSeconds, tl.windowSeconds < 10 ? 1 : 0) });
  return t(`docks.counted.${s}`);
}
