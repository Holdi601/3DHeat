/**
 * A match by its rounds, for every game that has them (CS2, Rainbow Six Siege,
 * Valorant...): the strip of rounds over the time bar (`RoundBar`) and the
 * round before, after and once more beside the play button (`RoundButton`).
 * Both hold nothing of their own and read the stores, so a layout may put them
 * where it likes; what a click does is in `match/roundPlay.ts`, what a round
 * was in `match/roundInfo.ts` (the table's own columns, no summary needed).
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { int, t } from '../../i18n';
import { isDraw, plantSite, type MatchDoc } from '../../match/matchDoc';
import { matchesOf } from '../../match/matches';
import { pickMatches } from '../../match/pick';
import { mayHaveRounds, roundEndKind, roundPlanSteps, type RoundEndKind, type RoundInfo, type RoundMatch, type RoundPlan } from '../../match/roundInfo';
import { compareRounds, roundsToCompare } from '../../match/roundSplit';
import { goToRound, matchPlayed, openRounds, roundPlayed, roundStep, setSkip } from '../../match/roundPlay';
import { teamCss } from '../../render/colors';
import { useMatchStore } from '../../state/matchStore';
import { useReplayStore } from '../../state/replayStore';
import { ROUND_ENDS, useRoundStore, type RoundEnd } from '../../state/roundStore';
import { useStore } from '../../state/store';
import type { Dataset } from '../../state/types';
import { useRowsDataset } from '../replay/hooks';
import { unitsOf } from '../replay/units';
import { comboText, runShortcut, shortcut } from '../shell/shortcuts';
import { useSoon } from '../useSoon';
import { useShell } from '../shell/shellStore';
import { toast } from '../shell/kit';
import { clickRound, dropGhost, ghostOf, useGhost } from '../docks/ghost';
import './rounds.css';

/** A side's score in its colour. */
const side = (team: number) => ({ color: teamCss(team), '--side': teamCss(team) }) as React.CSSProperties;

export interface RoundsShown {
  d: Dataset;
  plan: RoundPlan;
  match: RoundMatch;
  /** The round on, null while none is picked. */
  round: RoundInfo | null;
}

/** The rounds of the match in the figure replay; null for data without rounds, in another view, or not worked out yet. */
export function useRounds(): RoundsShown | null {
  const d = useRowsDataset();
  const mode = useStore((s) => s.mode);
  const session = useStore((s) => s.team.session);
  const number = useRoundStore((s) => s.round);
  const on = mode === 'team' && mayHaveRounds(d);
  const plan = useSoon(roundPlanSteps, on ? d : null);
  // Worked out: the round the time stands in is on.
  useEffect(() => {
    if (plan) openRounds();
  }, [plan]);
  if (!on || !d || !plan) return null;
  return { d, plan, match: matchPlayed(plan, session), round: roundPlayed(plan, session, number) };
}

/** The whole match a round is in, first round to last. */
export function wholeMatch({ plan, match }: Pick<RoundsShown, 'plan' | 'match'>): [number, number] {
  return [plan.rounds[match.rounds[0]].start, plan.rounds[match.rounds[match.rounds.length - 1]].end];
}

/** A shortcut's first key as text, "9". */
function keyOf(id: string): string {
  const k = shortcut(id)?.keys[0];
  return k ? comboText(k) : '';
}

const END_ICON: Record<RoundEndKind, string> = {
  // A skull, a burst, a pair of pliers, a clock, a flag, a white flag, an equals sign, a dot.
  elimination: 'M12 3a8 8 0 0 0-8 8c0 3 1.5 5 3.5 6v3h9v-3c2-1 3.5-3 3.5-6a8 8 0 0 0-8-8ZM9 13.2a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2Zm6 0a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2ZM10.5 20v-2.5m3 2.5v-2.5',
  bomb: 'M12 3v5m0 8v5M3 12h5m8 0h5M5.6 5.6l3.6 3.6m5.6 5.6 3.6 3.6m0-12.8-3.6 3.6m-5.6 5.6-3.6 3.6',
  defuse: 'M8 3l5 9m3-9-5 9m1 0-5 8m5-8 5 8M12 12h.01',
  time: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-14v5l3.5 2.5',
  objective: 'M6 21V4m0 0h12l-3 4 3 4H6',
  surrender: 'M6 21V4h11v8H6',
  draw: 'M5 9h14M5 15h14',
  other: 'M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z',
};

/** A button's picture; its words go where there is no room for both (rounds.css). */
function Glyph({ d }: { d: string }) {
  return (
    <svg className="icon-svg" viewBox="0 0 24 24" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

function EndIcon({ kind }: { kind: RoundEndKind }) {
  return (
    <svg className="round-end" viewBox="0 0 24 24" aria-hidden="true" data-end={kind}>
      <path d={END_ICON[kind]} />
    </svg>
  );
}

/** What is known of a round: the table's word, and where it has none the match summary's, if one is loaded. */
interface Told {
  winner: number;
  draw: boolean;
  end: RoundEndKind | null;
  /** The reason in words, '' where nobody says. */
  reason: string;
  site: string;
}

export function told(r: RoundInfo, d: Pick<Dataset, 'teamLabels'>, docs: readonly MatchDoc[]): Told {
  const played = docs.find((x) => x.match === r.match)?.rounds.find((x) => x.number === r.number);
  const word = r.reason || played?.reason || '';
  const end = roundEndKind(word);
  const known = r.winner >= 0 || r.draw;
  return {
    winner: known || !played || isDraw(played) ? r.winner : d.teamLabels.indexOf(played.winner),
    draw: r.draw || (!known && !!played && isDraw(played)),
    end,
    reason: end ? t(`heat.filterPanel.reason.${end}`) : word,
    site: r.site || (played ? plantSite(played) : ''),
  };
}

/** Who a team is in a round, as people say it: its name and the side it plays, where the data has them. */
function teamSaid(d: Dataset, m: RoundMatch, r: RoundInfo, team: number): string {
  const sides = m.sides[m.rounds.indexOf(r.id)];
  const name = m.teams[sides?.[0] === team ? 0 : 1] || '';
  const side = d.teamLabels[team] ?? '';
  // "0" and "1" are no names.
  const label = /^\d*$/.test(side.trim()) ? '' : side;
  if (name && label && name !== label) return t('match.rounds.teamSide', { team: name, side: label });
  return name || label || int(team + 1);
}

/** The scroll that puts a round in the middle of its strip. Both are placed in the bar, so the strip's own place comes off. */
export function scrollTo(cell: Pick<HTMLElement, 'offsetLeft' | 'offsetWidth'>, strip: Pick<HTMLElement, 'offsetLeft' | 'clientWidth'>): number {
  return Math.max(0, cell.offsetLeft - strip.offsetLeft - (strip.clientWidth - cell.offsetWidth) / 2);
}

/** The strip of the match's rounds, with the score and what happens at a round's end. */
export function RoundBar() {
  const shown = useRounds();
  if (!shown) return null;
  return <Bar {...shown} />;
}

function Bar({ d, plan, match, round }: RoundsShown) {
  const docs = useMatchStore((s) => s.docs);
  // The colours are read from the palette in use.
  const palette = useStore((s) => s.heat.teamPaletteActive);
  const { end, skip, whole, patch } = useRoundStore();
  const strip = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState<{ id: number; x: number } | null>(null);
  const cells = useMemo(() => match.rounds.map((id) => ({ r: plan.rounds[id], told: told(plan.rounds[id], d, docs) })), [plan, match, d, docs]);
  const on = round?.id ?? -1;
  const docks = useShell((s) => s.layout === 'docks');
  const ghost = useGhost((g) => ghostOf(g, d));

  // The heat's Difference starts with these two.
  const second = ghost !== null ? plan.rounds[ghost]?.number : undefined;
  useEffect(() => {
    if (docks) useGhost.setState({ pair: round && second !== undefined ? [round.number, second] : null });
  }, [docks, round, second]);

  // The round on stays in sight in a strip longer than its place (a long overtime on a narrow window).
  useLayoutEffect(() => {
    const box = strip.current;
    const cell = box?.querySelector<HTMLElement>('.round-tab.on');
    if (!box || !cell || box.scrollWidth <= box.clientWidth) return;
    box.scrollLeft = scrollTo(cell, box);
  }, [on]);

  const point = (id: number, el: HTMLElement) => {
    const bar = el.closest('.round-bar')!.getBoundingClientRect();
    const c = el.getBoundingClientRect();
    setOver({ id, x: c.left + c.width / 2 - bar.left });
  };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('.round-tab')];
    all[all.indexOf(document.activeElement as HTMLButtonElement) + step]?.focus();
    e.preventDefault();
  };
  const score = round?.before ?? null;
  const sides = round ? match.sides[match.rounds.indexOf(round.id)] : null;

  return (
    <div className="round-bar" data-testid="round-bar" data-palette={palette} onMouseLeave={() => setOver(null)}>
      {plan.matches.length > 1 && (
        <select
          className="round-match"
          aria-label={t('match.rounds.match')}
          title={match.id}
          value={match.id}
          onChange={(e) => {
            const m = plan.matches.find((x) => x.id === e.target.value);
            if (!m) return;
            // As the list of matches picks it, where that is by a filter: else its units stay hidden.
            const entry = matchesOf(d).entries.find((x) => x.id === m.id);
            if (entry) pickMatches(d, [entry.index]);
            goToRound(plan, plan.rounds[m.rounds[0]]);
          }}
        >
          {plan.matches.map((m) => (
            <option key={m.id} value={m.id}>
              {m.id}
            </option>
          ))}
        </select>
      )}
      <span className="round-now" data-testid="round-now">
        {round ? t('match.rounds.of', { round: int(round.number), count: match.rounds.length }) : t('match.rounds.none')}
      </span>
      {score && sides && (
        <span className="round-score" data-testid="round-score" title={t('match.rounds.scoreTitle')}>
          <b style={side(sides[0])}>{int(score[0])}</b>
          <i>:</i>
          <b style={side(sides[1])}>{int(score[1])}</b>
        </span>
      )}
      <div className="round-tabs" ref={strip} role="group" aria-label={t('match.rounds.strip')} onKeyDown={keys}>
        {cells.map(({ r, told: k }, i) => (
          <button
            key={r.id}
            type="button"
            data-round={r.number}
            data-usage="cmd:roundCell"
            className={`round-tab${r.id === on ? ' on' : ''}${docks && r.id === ghost ? ' second' : ''}${r.swap ? ' swap' : ''}${r.overtime && !cells[i - 1]?.r.overtime ? ' ot' : ''}${k.draw ? ' draw' : ''}`}
            style={k.winner >= 0 ? ({ '--won': teamCss(k.winner) } as React.CSSProperties) : undefined}
            aria-label={cardLines(d, match, r, k).join('. ')}
            aria-pressed={r.id === on}
            tabIndex={r.id === on || (on < 0 && i === 0) ? 0 : -1}
            onClick={(e) => (docks && clickRound(d, r.id, on, e.ctrlKey || e.metaKey)) || goToRound(plan, r)}
            onMouseEnter={(e) => point(r.id, e.currentTarget)}
            onFocus={(e) => point(r.id, e.currentTarget)}
            onBlur={() => setOver(null)}
          >
            <span className="n">{int(r.number)}</span>
            {k.end && <EndIcon kind={k.end} />}
          </button>
        ))}
      </div>
      {docks && round && match.rounds.length > 1 && <SecondRound number={second ?? null} now={round.number} />}
      {docks && round && second !== undefined && roundsToCompare(d) && (
        <button type="button" className="round-second" title={t('docks.ghost.heatTitle', { a: int(round.number), b: int(second) })} data-usage="cmd:compareRounds" data-testid="round-compare" onClick={() => compareRounds(d, match.id, round.number, second)}>
          <Glyph d="M12 3v18M4 8h5m-2.5-2.5v5M15 8h5" />
          <span className="txt">{t('docks.ghost.heat')}</span>
        </button>
      )}
      <span className="round-choices">
        <select data-testid="round-end" aria-label={t('match.rounds.endTitle')} title={t('match.rounds.endTitle')} value={end} onChange={(e) => patch({ end: e.target.value as RoundEnd })}>
          {ROUND_ENDS.map((x) => (
            <option key={x} value={x}>
              {t(`match.rounds.end.${x}`)}
            </option>
          ))}
        </select>
        {plan.prepared && (
          <button type="button" data-testid="round-skip" className={skip ? 'on' : ''} aria-pressed={skip} aria-label={t('match.rounds.skip')} title={t(skip ? 'match.rounds.fullTitle' : 'match.rounds.skipTitle')} onClick={() => setSkip(!skip)}>
            <Glyph d="M4 6l6 6-6 6V6Zm7 0 6 6-6 6V6Zm9 0v12" />
            <span className="txt">{t('match.rounds.skip')}</span>
          </button>
        )}
        <button type="button" data-testid="round-whole" className={whole ? 'on' : ''} aria-pressed={whole} aria-label={t('match.rounds.whole')} title={t('match.rounds.wholeTitle')} onClick={() => patch({ whole: !whole })}>
          <Glyph d="M3 5v14M21 5v14M7 12h10M10 9l-3 3 3 3m4-6 3 3-3 3" />
          <span className="txt">{t('match.rounds.whole')}</span>
        </button>
      </span>
      {over && plan.rounds[over.id] && <Card d={d} match={match} r={plan.rounds[over.id]} k={told(plan.rounds[over.id], d, docs)} x={over.x} />}
    </div>
  );
}

/** A second round over the one watched, without a key: pressed, then the round clicked; and away again. */
function SecondRound({ number, now }: { number: number | null; now: number }) {
  const waiting = useGhost((g) => g.waiting);
  const press = () => {
    if (number !== null || waiting) return dropGhost();
    useGhost.setState({ waiting: true });
    toast(t('docks.ghost.pick', { n: int(now) }), 'info', 5000, 'ghost');
  };
  const text = number !== null ? t('docks.ghost.with', { n: int(number) }) : t('docks.ghost.label');
  return (
    <button type="button" className={`round-second${number !== null || waiting ? ' on' : ''}`} aria-pressed={number !== null || waiting} aria-label={text} title={t(number !== null ? 'docks.ghost.awayTitle' : 'docks.ghost.title')} data-usage="cmd:secondRound" data-testid="round-second" onClick={press}>
      <Glyph d="M4 9l8-5 8 5-8 5-8-5Zm0 5 8 5 8-5" />
      <span className="txt">{text}</span>
      {number !== null && <span aria-hidden="true">×</span>}
    </button>
  );
}

/** What a round's card says, a line each; only what the data tells. */
export function cardLines(d: Dataset, m: RoundMatch, r: RoundInfo, k: Told): string[] {
  const out = [t('match.rounds.of', { round: int(r.number), count: m.rounds.length })];
  if (r.swap) out.push(t('match.rounds.swap'));
  if (r.overtime) out.push(t('match.rounds.overtime'));
  if (r.score) out.push(t('match.rounds.score', { a: int(r.score[0]), b: int(r.score[1]) }));
  if (k.winner >= 0) out.push(t('match.rounds.wonBy', { team: teamSaid(d, m, r, k.winner) }));
  if (k.draw && k.end !== 'draw') out.push(t('match.reason.draw'));
  if (k.reason) out.push(k.reason);
  if (k.site) out.push(t('match.rounds.site', { site: k.site }));
  if (r.first) out.push(t('match.rounds.first', { killer: d.personLabels[r.first.killer] ?? '?', victim: r.first.victim || '?' }));
  return out;
}

/** The card over a round of the strip, with the followed (or picked) player's kills and deaths in it. */
function Card({ d, match, r, k, x }: { d: Dataset; match: RoundMatch; r: RoundInfo; k: Told; x: number }) {
  const unit = useReplayStore((s) => s.followUnit ?? s.selected);
  const box = useRef<HTMLDivElement>(null);
  // Inside the window's edges, whatever the round.
  useLayoutEffect(() => {
    const el = box.current;
    const bar = el?.parentElement;
    if (!el || !bar) return;
    const w = el.offsetWidth;
    el.style.left = `${Math.max(0, Math.min(bar.clientWidth - w, x - w / 2))}px`;
  });
  const [head, ...lines] = cardLines(d, match, r, k);
  let own: { name: string; kills: number; deaths: number } | null = null;
  if (unit) {
    const index = unitsOf(d);
    const u = index.byKey.get(unit);
    if (u) {
      let kills = 0;
      let deaths = 0;
      let known = false;
      for (const [p, n] of r.people) if (index.units[index.personUnit[p]]?.key === unit) [kills, deaths, known] = [kills + n[0], deaths + n[1], true];
      // Neither killed nor died: said where the round has kills at all.
      if (known || r.marks.length) own = { name: u.name, kills, deaths };
    }
  }
  return (
    <div className="round-card" ref={box} data-testid="round-card" aria-hidden="true">
      <b>{head}</b>
      {lines.map((l, i) => (
        <span key={i}>{l}</span>
      ))}
      {own && <span className="own">{t('match.rounds.kd', own)}</span>}
    </div>
  );
}

const BUTTONS = {
  prev: { id: 'prevRound', icon: 'M7 5v14M19 5l-9 7 9 7V5Z' },
  next: { id: 'nextRound', icon: 'M17 5v14M5 5l9 7-9 7V5Z' },
  again: { id: 'replayRound', icon: 'M4 5v5h5M4.6 14.5A8 8 0 1 0 6 7L4 10m7-1 5 3-5 3V9Z' },
} as const;

/** The round before, the round after, or this one once more: a button for beside the play button, with its key on it. */
export function RoundButton({ what }: { what: keyof typeof BUTTONS }) {
  const shown = useRounds();
  if (!shown) return null;
  const { plan, match, round } = shown;
  const key = keyOf(BUTTONS[what].id);
  const can = what === 'again' ? !!round : !!roundStep(plan, match, round, what === 'next' ? 1 : -1);
  return <GoButton what={what} can={can} label={what === 'prev' ? t('match.rounds.prevTitle', { key }) : what === 'next' ? t('match.rounds.nextTitle', { key }) : t('match.rounds.replayTitle', { key })} />;
}

function GoButton({ what, can, label }: { what: keyof typeof BUTTONS; can: boolean; label: string }) {
  const { id, icon } = BUTTONS[what];
  return (
    <button type="button" className="round-go" data-testid={`round-${what}`} data-usage={`cmd:${id}`} disabled={!can} title={label} aria-label={label} onClick={() => runShortcut(id)}>
      <Glyph d={icon} />
      {what !== 'again' && <kbd>{keyOf(id)}</kbd>}
    </button>
  );
}
