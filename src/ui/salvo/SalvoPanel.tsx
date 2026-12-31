import { useLoadPart } from '../../load/useLoadPart';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { useStore } from '../../state/store';
import { useReplayStore } from '../../state/replayStore';
import { int, num, t, useLang } from '../../i18n';
import { useSoon } from '../useSoon';
import { usePlayhead } from '../replay/hooks';
import { unitsSteps, type Unit } from '../replay/units';
import { rowsOf } from '../../state/lineage';
import { matchOfSession } from '../../data/matchRows';
import { volleysOfMatch } from '../../damage/ofMatch';
import { useUnits } from '../../state/unitsStore';
import { formatDistance } from '../../units/format';
import { CloseX } from '../shell/wayBack';
import { useDamageUi } from '../damage/DamagePanel';
import { hasVolleys, volleyLogSteps, type Volley, type VolleyLog } from '../../salvo/volleys';
import { KEEP_MAX, KEEP_MIN, type EndKind } from '../../salvo/aimLines';
import { END_COLOURS } from '../../render/salvoLines';
import { isExact, isUpright, luckOfMany, ringRadius, shotBandKm, summarise, turnedKey, upLiftOf, verdictOf, type Summary, type Verdict } from '../../salvo/verdict';
import { InfluenceSign, ShotInfluences, useInfluences } from '../influence/ShotInfluences';
import { measuredSpread, spreadWith } from '../../influence/spread';
import { compareVolleys, FEW_VOLLEYS, volleysWith, type InfluenceCompare } from '../../influence/compare';
import { influenceStatus } from '../../influence/sideFile';
import { influenceName } from '../../influence/words';
import { inaccuracyParts, inaccuracyPartsMissing } from '../../salvo/inaccuracy';
import { gameNote, type NoteSlot } from '../../salvo/gameNotes';
import { gameOf } from '../../nearmiss/model';
import { formatOff, offDigits } from './SalvoLabels';
import './salvo.css';

/**
 * Aim and shells of a unit picked in Match replay: each volley it fired, where it aimed, how the shells spread and
 * whether a miss was the aim, the target turning or the spread, in a sentence a first-time player understands;
 * a picture of the volley as seen from the guns; and the same summed over the match, the recording player's
 * matches, or everyone. Numbers for experts fold out. What the recording cannot know is said plainly.
 */

type Scope = 'unit' | 'own' | 'all';

interface SalvoUi {
  unit: string | null;
  tab: 'volleys' | 'summary';
  scope: Scope;
  /** The volley picked (its row); null: the newest fired by the playhead. */
  picked: number | null;
  /** The summary's volleys only with (`on`) or without an influence; null: all. */
  infl: { id: string; on: boolean } | null;
  open: (unit: string) => void;
  close: () => void;
  set: (p: Partial<Pick<SalvoUi, 'tab' | 'scope' | 'picked' | 'infl'>>) => void;
}

export const useSalvoUi = create<SalvoUi>((set) => ({
  unit: null,
  tab: 'volleys',
  scope: 'unit',
  picked: null,
  infl: null,
  open: (unit) => {
    useDamageUi.getState().close();
    set((s) => ({ unit: s.unit === unit ? null : unit, picked: null, infl: null }));
  },
  close: () => set({ unit: null, picked: null, infl: null }),
  set: (p) => set(p),
}));

/** The volley log of the dataset on show, of all its matches, worked out between frames; undefined until then (or without volleys). */
function useWholeLog(): VolleyLog | undefined {
  const dataset = useStore((s) => s.dataset);
  const has = useMemo(() => hasVolleys(dataset), [dataset]);
  return useSoon(volleyLogSteps, has && dataset ? rowsOf(dataset) : null);
}

/** The volleys of the match on show (of all of them where all play at once); undefined until they are worked out. */
export function useVolleyLog(): VolleyLog | undefined {
  const dataset = useStore((s) => s.dataset);
  const session = useStore((s) => s.team.session);
  const log = useWholeLog();
  return log && dataset ? volleysOfMatch(dataset, log, matchOfSession(dataset, session)) : undefined;
}

/** How many volleys a unit fired, for the card's button (null while read or none). */
export function volleyCountOf(log: VolleyLog | undefined, unit: Unit | null): number | null {
  if (!log || !unit) return null;
  let n = 0;
  for (const p of unit.persons) n += log.byPerson.get(p)?.length ?? 0;
  return n;
}

export function SalvoWindow() {
  const unitKey = useSalvoUi((s) => s.unit);
  const mode = useStore((s) => s.mode);
  const [stage, setStage] = useState<Element | null>(null);
  useEffect(() => setStage(document.querySelector('.stage')), [unitKey]);
  if (!unitKey || mode !== 'team' || !stage) return null;
  return createPortal(<SalvoBody unitKey={unitKey} />, stage);
}

const clock = (s: number) => {
  const m = Math.floor(Math.max(0, s) / 60);
  const sec = Math.floor(Math.max(0, s) % 60);
  return `${m}:${String(sec).padStart(2, '0')}`;
};
const pct = (x: number) => (Number.isFinite(x) ? `${Math.round(x * 100)} %` : '—');
const one = (x: number) => (Number.isFinite(x) ? num(x, 1) : '—');

/** The loaded match's game, for its own notes (salvo/gameNotes.ts). */
function useGame(): string | null {
  const dataset = useStore((s) => s.dataset);
  return dataset ? gameOf(rowsOf(dataset)) : null;
}

/** A game's note in a slot, translated; '' where it has none. */
function note(game: string | null, slot: NoteSlot, vals?: Record<string, string | number>): string {
  const k = gameNote(game, slot);
  return k ? t(k, vals) : '';
}

function SalvoBody({ unitKey }: { unitKey: string }) {
  useLang();
  const dataset = useStore((s) => s.dataset);
  const ui = useSalvoUi();
  const index = useSoon(unitsSteps, dataset ? rowsOf(dataset) : null) ?? null;
  const log = useVolleyLog();
  const whole = useWholeLog();
  // The volleys worked out: a part of the load line until they are.
  useLoadPart('aim', !!dataset && !log, { kind: 'aim' });
  const unit = index?.byKey.get(unitKey) ?? null;
  const now = usePlayhead(250);
  const game = useGame();
  // Whether the match's influences were read: then the cards below say what changed the spread, and the stock note is not needed.
  useInfluences(dataset ? rowsOf(dataset) : null);
  const mine = useMemo(() => {
    if (!log || !unit) return [];
    const out: Volley[] = [];
    for (const p of unit.persons) out.push(...(log.byPerson.get(p) ?? []));
    return out.sort((a, b) => a.time - b.time);
  }, [log, unit]);
  if (!dataset || !unit) return null;
  const seek = (time: number) => useStore.getState().seek(time);
  const aidsOff = useReplayStore.getState().aids.salvos === 'off';
  return (
    <div className="salvo-window" role="dialog" aria-label={t('salvo.title')}>
      <div className="salvo-head">
        <b>{t('salvo.title')}</b>
        <span className="salvo-unit">{unit.name}</span>
        <CloseX way="salvo" beside title={t('salvo.close')} onClose={ui.close} />
      </div>
      <div className="salvo-tools">
        <div className="seg">
          <button className={ui.tab === 'volleys' ? 'on' : ''} onClick={() => ui.set({ tab: 'volleys' })} title={t('salvo.tab.volleysTitle')}>
            {t('salvo.tab.volleys')}
          </button>
          <button className={ui.tab === 'summary' ? 'on' : ''} onClick={() => ui.set({ tab: 'summary' })} title={t('salvo.tab.summaryTitle')}>
            {t('salvo.tab.summary')}
          </button>
        </div>
        {aidsOff && (
          <button className="small" onClick={() => useReplayStore.getState().setAids({ salvos: 'selected' })} title={t('salvo.showInViewTitle')}>
            {t('salvo.showInView')}
          </button>
        )}
      </div>
      {ui.tab === 'volleys' && mine.length > 0 && <Legend shells={mine.every(isUpright)} />}
      {mine.some((v) => !isUpright(v)) && influenceStatus(rowsOf(dataset), -1) !== 'ok' && note(game, 'stock') && <div className="salvo-note">{note(game, 'stock')}</div>}
      {mine.some(isUpright) && note(game, 'note') && <div className="salvo-note">{note(game, 'note')}</div>}
      {!log ? (
        <div className="salvo-empty">{t('salvo.loading')}</div>
      ) : ui.tab === 'volleys' ? (
        <VolleysView volleys={mine} now={now} seek={seek} />
      ) : (
        <SummaryView log={whole ?? log} mine={mine} />
      )}
    </div>
  );
}

const KINDS: EndKind[] = ['hit', 'short', 'over', 'beside', 'other'];
const rgb = (k: EndKind) => `rgb(${END_COLOURS[k].map((x) => Math.round(x * 255)).join(',')})`;

/** What the lines in the view mean, and how many volleys stay drawn there. */
function Legend({ shells }: { shells: boolean }) {
  const keep = useReplayStore((s) => s.aids.salvoKeep);
  const keeps: number[] = [];
  for (let i = KEEP_MIN; i <= KEEP_MAX; i++) keeps.push(i);
  return (
    <div className="salvo-legend">
      <div className="salvo-legend-kinds">
        {KINDS.map((k) => (
          <span key={k} className="salvo-legend-kind" title={t(`salvo.legend.${k}Title`)}>
            <i style={{ background: rgb(k) }} />
            {t(`salvo.legend.${k}`)}
          </span>
        ))}
      </div>
      <div className="salvo-legend-line">
        <i className="solid" /> {t('salvo.legend.solid')}
      </div>
      <div className="salvo-legend-line">
        <i className="dashed" /> {t('salvo.legend.dashed')}
      </div>
      {!shells && (
        <div className="salvo-legend-line" data-legend="spread-with">
          <i className="violet" /> {t('salvo.legend.spreadWith')}
        </div>
      )}
      <label className="salvo-keep" title={t('salvo.keepTitle')}>
        {t(shells ? 'salvo.keepShots' : 'salvo.keep')}{' '}
        <select value={keep} onChange={(e) => useReplayStore.getState().setAids({ salvoKeep: Number(e.target.value) })}>
          {keeps.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

function VolleysView({ volleys, now, seek }: { volleys: Volley[]; now: number; seek: (t: number) => void }) {
  const game = useGame();
  const ui = useSalvoUi();
  if (!volleys.length) return <div className="salvo-empty">{t('salvo.none')}</div>;
  let shown = volleys.find((v) => v.row === ui.picked) ?? null;
  if (!shown) {
    for (const v of volleys) if (v.time <= now + 0.05) shown = v;
    shown ??= volleys[0];
  }
  return (
    <div className="salvo-body">
      <VolleyDetail v={shown} />
      <div className="salvo-list" role="list">
        {volleys.map((v) => {
          const w = verdictOf(v);
          return (
            <button
              key={v.row}
              role="listitem"
              className={`salvo-row${v === shown ? ' on' : ''} grade-${w.grade}`}
              onClick={() => {
                ui.set({ picked: v.row });
                seek(v.time);
              }}
              title={sayWords(v, w, game)}
            >
              <span className="salvo-time">{clock(v.time)}</span>
              <span className={`salvo-dot grade-${w.grade}`} />
              <span className="salvo-target">{v.target || t(isUpright(v) ? 'salvo.noEnemyShort' : 'salvo.noTargetShort')}</span>
              <span className="salvo-hits">{Number.isFinite(v.hits) ? `${v.hits}/${v.shells}` : `?/${v.shells}`}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** A verdict in one sentence. A single shell is fired at a tank, a plane or a person: the words of a ship are not for it. */
export function sayWords(v: Volley, w: Verdict, game: string | null = null): string {
  if (isUpright(v) && w.say === 'noTarget') return t('salvo.noEnemyShort');
  if (w.say === 'goodMissShell') return note(game, 'goodMiss', sayValues(v, w));
  if (w.say === 'stopped') return note(game, 'stopped') || t('nearmiss.legend.cover');
  const led = isUpright(v) && (w.say === 'ledLittle' || w.say === 'ledMuch');
  return t(`salvo.say.${led ? 'offSide' : w.say}`, sayValues(v, w));
}

/** The values a verdict's words take. */
function sayValues(v: Volley, w: Verdict): Record<string, string | number> {
  const dir = [w.range ? t(`salvo.dir.${w.range}`) : '', w.side ? t(`salvo.dir.${w.side}`) : ''].filter(Boolean).join(', ');
  return {
    m: Number.isFinite(w.offMetres) ? num(w.offMetres, offDigits(w.offMetres)) : '—',
    lengths: Number.isFinite(w.offLengths) ? num(w.offLengths, 1) : '—',
    dir,
    hits: Number.isFinite(v.hits) ? v.hits : '?',
    shells: v.shells,
    expected: one(v.hitsExpected),
    deg: Number.isFinite(v.turnDegrees) ? Math.round(v.turnDegrees) : 0,
    km: num(v.distance / 1000, 1),
  };
}

/** What affected the volley: the shooter's influences at the moment and the target's on shells fired at it. */
function VolleyInfluences({ v }: { v: Volley }) {
  const dataset = useStore((s) => s.dataset);
  const d = dataset ? rowsOf(dataset) : null;
  return (
    <>
      <ShotInfluences dataset={d} session={v.session} shooter={v.person} target={v.targetPerson} targetName={v.target} time={v.time} />
      <VolleySpread v={v} dataset={d} />
      <ShotInaccuracyCard v={v} />
    </>
  );
}

/**
 * A CS2 shot's spread: the server's own total, and its parts with where each comes from (the game's files, worked out,
 * or the rest), each as the radius it gives at the target's range. Recoil: the weapon's values, no sum.
 */
function ShotInaccuracyCard({ v }: { v: Volley }) {
  const u = useUnits();
  const parts = inaccuracyParts(v.inacc);
  if (!parts.length || !v.inacc) return null;
  const range = Number.isFinite(v.distance) ? v.distance * v.unitMetres : NaN;
  const at = (x: number) => (Number.isFinite(range) ? `${x < 0 ? '−' : ''}${formatDistance(Math.abs(x) * range, u, 2)}` : num(x, 4));
  const i = v.inacc;
  return (
    <div className="infl-card infl-inacc" data-influence-card="inaccuracy">
      <div className="infl-title">{t('salvo.inacc.title')}</div>
      <table>
        <tbody>
          {parts.map((p) => (
            <tr key={p.key} className={`inacc-${p.source}`}>
              <th>{t(`salvo.inacc.${p.key}`)}</th>
              <td>{at(p.value)}</td>
              <td className="inacc-source">{t(`salvo.inacc.from.${p.source}`)}</td>
            </tr>
          ))}
          {Number.isFinite(i.recoilMagnitude) && (
            <tr className="inacc-files">
              <th>{t('salvo.inacc.recoil', { n: Number.isFinite(i.recoilIndex) ? i.recoilIndex + 1 : '?' })}</th>
              <td>{t('salvo.inacc.recoilValues', { kick: num(i.recoilMagnitude, 1), spread: num(i.recoilAngleVariance, 0) })}</td>
              <td className="inacc-source">{t('salvo.inacc.from.files')}</td>
            </tr>
          )}
        </tbody>
      </table>
      {inaccuracyPartsMissing(i) && <div className="infl-none">{t('salvo.inacc.noParts')}</div>}
    </div>
  );
}

/**
 * The spread across the line of fire three ways, never mixed: from the gun (the game files), with what was on (the
 * game's factors applied: worked out), and measured (the farthest shell end of this volley).
 */
function VolleySpread({ v, dataset }: { v: Volley; dataset: ReturnType<typeof rowsOf> | null }) {
  const u = useUnits();
  const set = useInfluences(dataset);
  if (isUpright(v) || !(v.dispH > 0)) return null;
  const w = spreadWith(set, v.session, v.person, v.targetPerson, v.time);
  if (!w.by.length && !w.unsized.length) return null;
  const m = measuredSpread(v);
  const names = (list: typeof w.by) => list.map((s) => influenceName(s)).join(', ');
  return (
    <div className="infl-card infl-spread" data-influence-card="spread">
      <div className="infl-title">{t('influence.spread.title')}</div>
      <table>
        <tbody>
          <tr><th>{t('influence.spread.gun')}</th><td>± {formatDistance(v.dispH, u, 0)}</td></tr>
          {w.by.length > 0 && (
            <tr title={names(w.by)}><th>{t('influence.spread.with')}</th><td>± {formatDistance(v.dispH * w.factor, u, 0)}</td></tr>
          )}
          {Number.isFinite(m.side) && (
            <tr><th>{t('influence.spread.measured', { n: m.ends })}</th><td>± {formatDistance(m.side, u, 0)}</td></tr>
          )}
        </tbody>
      </table>
      {w.unsized.length > 0 && <div className="infl-none">{t('influence.spread.unsized', { list: names(w.unsized) })}</div>}
    </div>
  );
}

/** What stood in the way before the target: the ground (War Thunder), or a wall, said for a miss only. A hit proves the
 *  way was open: a rough path (War Thunder's gun angles) that dips into the ground before a hit says nothing. */
export function SalvoNotes({ v, game }: { v: Volley; game: string | null }) {
  const u = useUnits();
  if (!coverSaid(v)) return null;
  return <div className="salvo-flag">{note(game, 'coverFlag', { m: formatDistance(v.coverAt * v.unitMetres, u, 0) })}</div>;
}

/** Whether a shot's "in the way" flag is shown: only for a shot that did not hit. */
export const coverSaid = (v: Pick<Volley, 'cover' | 'hits'>): boolean => !!v.cover && !(v.hits > 0);

/** What the misses came from, a bar each: single shots have bad luck only where their spread is known, and walls or the ground. */
export function causeRows(s: Summary, vs: readonly Volley[], game: string | null): { label: string; n: number; cls: string }[] {
  const shots = vs.length > 0 && vs.every(isUpright);
  const exact = shots && vs.some(isExact);
  // Volleys on the water list cover only where some were stopped (World of Warships: an island).
  const causes = shots
    ? exact
      ? (['aim', 'turn', 'luck', 'cover', 'none'] as const)
      : (['aim', 'turn', 'cover', 'none'] as const)
    : s.causes.cover > 0
      ? (['aim', 'turn', 'luck', 'cover', 'none'] as const)
      : (['aim', 'turn', 'luck', 'none'] as const);
  return causes.map((c) => ({ label: c === 'cover' ? note(game, 'coverCause') : t(`salvo.cause.${c}`), n: s.causes[c], cls: `cause-${c}` }));
}

function VolleyDetail({ v }: { v: Volley }) {
  const u = useUnits();
  const game = useGame();
  const w = verdictOf(v);
  const vals = sayValues(v, w);
  const metres = (units: number) => formatOff(Math.abs(units) * v.unitMetres, u);
  const sideWord = (x: number) => (x < 0 ? t('salvo.dir.left') : t('salvo.dir.right'));
  const upright = isUpright(v);
  const rangeWord = (x: number) => (upright ? (x < 0 ? t('salvo.dir.low') : t('salvo.dir.high')) : x < 0 ? t('salvo.dir.short') : t('salvo.dir.long'));
  const err = (s: number, r: number) =>
    Number.isFinite(s) && Number.isFinite(r) ? t('salvo.errPair', { side: metres(s), sideDir: sideWord(s), range: metres(r), rangeDir: rangeWord(r) }) : '—';
  const side1 = (x: number) => (Number.isFinite(x) ? `${metres(x)} ${sideWord(x)}` : '—');
  // A single shell: its error up and down against the hits' middle, its lead and turn side to side only.
  const vert = upright ? v.aimUp - upLiftOf(v) : v.aimRange;
  return (
    <div className="salvo-detail">
      <div className="salvo-when">
        {upright
          ? t('salvo.shotAt', { time: clock(v.time), m: formatDistance(v.distance * v.unitMetres, u, 0) })
          : t('salvo.volleyAt', { time: clock(v.time), n: v.shells, km: num(v.distance / 1000, 1) })}
        {v.target ? <> → <b>{v.target}</b></> : null}
      </div>
      <div className={`salvo-say grade-${w.grade}`}>{sayWords(v, w, game)}</div>
      {v.target && (
        <div className="salvo-line">
          {Number.isFinite(v.hits)
            ? t(w.say === 'stopped' ? 'salvo.hitsLineCover' : w.say === 'targetSunk' ? 'salvo.hitsLineSunk' : 'salvo.hitsLine', { hits: v.hits, shells: v.shells, expected: one(v.hitsExpected), best: one(v.hitsBest) })
            : note(game, 'hitsUnknown', { expected: one(v.hitsExpected), best: one(v.hitsBest) })}
        </div>
      )}
      {v.targetHow.includes('ambiguous') && v.alsoNear && <div className="salvo-flag">{t(v.targetHow.startsWith('hit') ? 'salvo.ambiguousHit' : 'salvo.ambiguousNear', { other: v.alsoNear })}</div>}
      {v.turned && v.target && <div className="salvo-flag">{t(turnedKey(v), { deg: vals.deg, speed: pct(v.speedChange) })}</div>}
      {v.close && <div className="salvo-flag">{t('salvo.closeFlag')}</div>}
      {v.target && !v.luckJudged && !upright && note(game, 'near') && <div className="salvo-note">{note(game, 'near')}</div>}
      <SalvoNotes v={v} game={game} />
      {v.target && v.endsSeen === 0 && Number.isFinite(v.hits) && <div className="salvo-note">{note(game, 'noEnds')}</div>}
      <VolleyInfluences v={v} />
      {upright ? <ShellBoard v={v} /> : <TargetBoard v={v} />}
      <div className="salvo-caption">{note(game, 'caption')}</div>
      <details className="salvo-experts">
        <summary>{t('salvo.experts')}</summary>
        <p className="salvo-note">{note(game, 'luckModel')}</p>
        <table>
          <tbody>
            <tr title={t('salvo.x.qualityTitle')}><th>{t('salvo.x.quality')}</th><td>{pct(w.quality)}</td></tr>
            <tr title={t('salvo.x.aimTitle')}><th>{t('salvo.x.aim')}</th><td>{err(v.aimSide, vert)}</td></tr>
            <tr title={t('salvo.x.leadTitle')}><th>{t('salvo.x.lead')}</th><td>{upright ? side1(v.leadSide) : err(v.leadSide, v.leadRange)}</td></tr>
            <tr title={t('salvo.x.turnTitle')}><th>{t('salvo.x.turn')}</th><td>{upright ? side1(v.turnSide) : err(v.turnSide, v.turnRange)}</td></tr>
            {upright ? (
              <tr title={note(game, 'readingTitle')}><th>{t(isExact(v) ? 'salvo.x.ellipse' : 'salvo.x.reading')}</th><td>{Number.isFinite(v.dispH) ? `± ${formatDistance(v.dispH, u, 1)} · ± ${formatDistance(v.dispV, u, 1)}` : '—'}</td></tr>
            ) : (
              <>
                <tr title={t('salvo.x.sideErrTitle')}><th>{t('salvo.x.sideErr')}</th><td>± {formatDistance(v.aimSideError, u, 0)}</td></tr>
                <tr title={t('salvo.x.luckTitle')}><th>{t('salvo.x.luck')}</th><td>{Number.isFinite(v.luckP) ? `p = ${num(v.luckP, 2)} (${t(`salvo.luck.${w.luck}`)})` : '—'}</td></tr>
                <tr title={t('salvo.x.groupTitle')}><th>{t('salvo.x.group')}</th><td>{Number.isFinite(v.spreadP) ? `p = ${num(v.spreadP, 2)} (${t(`salvo.group.${w.grouping}`)})` : '—'}</td></tr>
                <tr title={t('salvo.x.ellipseTitle')}><th>{t('salvo.x.ellipse')}</th><td>{formatDistance(v.dispH, u, 0)} × {formatDistance(v.dispV, u, 0)}, σ {num(v.sigma, 2)}</td></tr>
              </>
            )}
            <tr title={t('salvo.x.fallTitle')}><th>{t('salvo.x.fall')}</th><td>{Number.isFinite(v.fall) ? `${num((v.fall * 180) / Math.PI, 1)}°` : '—'}{Number.isFinite(v.seconds) ? `, ${num(v.seconds, 1)} s` : ''}</td></tr>
            <tr title={t('salvo.x.endsTitle')}><th>{t('salvo.x.ends')}</th><td>{v.endsSeen} / {v.shells}{v.hitsOther ? ` · ${t('salvo.x.hitsOther', { n: v.hitsOther })}` : ''}</td></tr>
            <tr title={t('salvo.x.targetTitle')}><th>{t('salvo.x.target')}</th><td>{t(`salvo.how.${v.targetHow.split('+')[0]}`)}</td></tr>
          </tbody>
        </table>
        <p className="salvo-explain">{note(game, 'explain')}</p>
      </details>
    </div>
  );
}

/**
 * The volley as seen from the guns, in the upright plane at the aim point: the dispersion ellipse with the rings
 * half and nine in ten of all shells fall within, each shell where the game sent it (dots), and the target where
 * it was when they arrived (the band a shell must pass through to strike it: its silhouette across the line of
 * fire, moved up or down by the range error over the fall angle).
 */
export function TargetBoard({ v }: { v: Volley }) {
  const W = 300;
  const H = 150;
  const m = v.unitMetres;
  const hx = v.dispH;
  const hy = v.dispV;
  if (!(hx > 0 && hy > 0)) return null;
  // Fit the ellipse and the target in view.
  const tanF = Math.tan(Number.isFinite(v.fall) ? v.fall : 0.2);
  let spanX = hx * 1.25;
  let spanY = hy * 1.25;
  let box: { x0: number; x1: number; y0: number; y1: number } | null = null;
  if (v.target && Number.isFinite(v.aimSide) && Number.isFinite(v.aimRange) && v.targetLength > 0) {
    // Across the line of fire the target shows its length times the sine of its angle to it, plus its beam.
    const a = v.targetFwd ? Math.abs(v.targetFwd[0] * v.right[0] + v.targetFwd[1] * v.right[1]) : 1;
    const beam = Number.isFinite(v.targetBeam) ? v.targetBeam : v.targetLength / 8;
    const half = ((v.targetLength * a + beam * Math.sqrt(Math.max(0, 1 - a * a))) / 2) * m;
    const cx = -v.aimSide * m;
    const low = -v.aimRange * tanF * m;
    const tall = (Number.isFinite(v.targetHeight) ? v.targetHeight : v.targetLength / 15) * m;
    box = { x0: cx - half, x1: cx + half, y0: low, y1: low + tall };
    spanX = Math.max(spanX, Math.abs(box.x0) * 1.1, Math.abs(box.x1) * 1.1);
    spanY = Math.max(spanY, Math.abs(box.y0) * 1.1, Math.abs(box.y1) * 1.1);
  }
  const k = Math.min(W / 2 / spanX, H / 2 / spanY);
  const X = (x: number) => W / 2 + x * k;
  const Y = (y: number) => H / 2 - y * k;
  const half = ringRadius(v.sigma, 0.5);
  const nine = ringRadius(v.sigma, 0.9);
  const water = Y(0);
  return (
    <svg className="salvo-board" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('salvo.boardLabel')}>
      {water > 0 && water < H && <line x1={0} x2={W} y1={water} y2={water} className="water" />}
      {box && <rect x={X(box.x0)} y={Y(box.y1)} width={Math.max(1, (box.x1 - box.x0) * k)} height={Math.max(1, (box.y1 - box.y0) * k)} className="target" />}
      <ellipse cx={X(0)} cy={Y(0)} rx={hx * k} ry={hy * k} className="ring" />
      <ellipse cx={X(0)} cy={Y(0)} rx={hx * k * nine} ry={hy * k * nine} className="ring soft" />
      <ellipse cx={X(0)} cy={Y(0)} rx={hx * k * half} ry={hy * k * half} className="ring half" />
      <line x1={X(0) - 6} x2={X(0) + 6} y1={Y(0)} y2={Y(0)} className="aim" />
      <line x1={X(0)} x2={X(0)} y1={Y(0) - 6} y2={Y(0) + 6} className="aim" />
      {v.shellH.map((h, i) => (
        <circle key={i} cx={X(h * hx)} cy={Y(v.shellV[i] * hy)} r={2.6} className="shell" />
      ))}
    </svg>
  );
}

/**
 * A single shell as seen from the gun, in the upright plane at its target (War Thunder): the target's box as the
 * shell saw it (its width across the line of fire, its height), where the shell passed (+), and round it the
 * reading's own spread (one standard deviation each way: the replay's gun angles are only so exact).
 */
export function ShellBoard({ v }: { v: Volley }) {
  const W = 300;
  const H = 150;
  if (!Number.isFinite(v.aimSide) || !Number.isFinite(v.aimUp)) return null;
  const a = v.targetFwd ? Math.abs(v.targetFwd[0] * v.right[0] + v.targetFwd[1] * v.right[1]) : 1;
  // Data units throughout; the spread (dispH, dispV) is in metres.
  const m = v.unitMetres || 1;
  const L = v.targetLength > 0 ? v.targetLength : 6.5 / m;
  const B = v.targetBeam > 0 ? v.targetBeam : 3.3 / m;
  const T = v.targetHeight > 0 ? v.targetHeight : 2.4 / m;
  const half = (L * a + B * Math.sqrt(Math.max(0, 1 - a * a))) / 2;
  const sx = Number.isFinite(v.dispH) ? v.dispH / m : 0;
  const sy = Number.isFinite(v.dispV) ? v.dispV / m : 0;
  // Where the shell or bullet really went, where the converter says (CS2: the shot's own spread): the aim moved by it.
  const bx = v.shellH.length ? v.aimSide + v.shellH[0] * sx : NaN;
  const by = v.shellV.length ? v.aimUp + v.shellV[0] * sy : NaN;
  // The target's box from its ground (-T/2) to its top, the shell where it passed.
  const pad = Math.max(half, T / 2) * 0.25;
  const spanX = Math.max(half * 1.6, Math.abs(v.aimSide) + sx + pad, Number.isFinite(bx) ? Math.abs(bx) + pad : 0);
  const spanY = Math.max(T, Math.abs(v.aimUp) + sy + pad, Number.isFinite(by) ? Math.abs(by) + pad : 0);
  const k = Math.min(W / 2 / spanX, H / 2 / spanY);
  const X = (x: number) => W / 2 + x * k;
  const Y = (y: number) => H / 2 - y * k;
  return (
    <svg className="salvo-board" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('salvo.shellLabel')}>
      {Y(-T / 2) < H && <line x1={0} x2={W} y1={Y(-T / 2)} y2={Y(-T / 2)} className="water" />}
      <rect x={X(-half)} y={Y(T / 2)} width={Math.max(1, 2 * half * k)} height={Math.max(1, T * k)} className="target" />
      {sx > 0 && sy > 0 && <ellipse cx={X(v.aimSide)} cy={Y(v.aimUp)} rx={sx * k} ry={sy * k} className="ring soft" />}
      <line x1={X(v.aimSide) - 6} x2={X(v.aimSide) + 6} y1={Y(v.aimUp)} y2={Y(v.aimUp)} className="aim" />
      <line x1={X(v.aimSide)} x2={X(v.aimSide)} y1={Y(v.aimUp) - 6} y2={Y(v.aimUp) + 6} className="aim" />
      {Number.isFinite(bx) ? <circle cx={X(bx)} cy={Y(by)} r={3} className="shell" /> : v.hits > 0 && <circle cx={X(v.aimSide)} cy={Y(v.aimUp)} r={3} className="shell" />}
    </svg>
  );
}

/** Each influence on at some of the volleys and off at others: the volleys, hits and expected hits each way. */
function InfluenceCompareTable({ rows }: { rows: InfluenceCompare[] }) {
  const side = (key: 'with' | 'without', x: InfluenceCompare['with']) =>
    t(`influence.compare.${key}`, { n: x.volleys, hits: x.judged ? x.hits : '—', expected: x.judged ? one(x.expected) : '—' });
  return (
    <div className="infl-card infl-compare" data-influence-card="compare">
      <div className="infl-title">{t('influence.compare.title')}</div>
      <ul>
        {rows.map((c) => (
          <li key={c.id} className="infl-line" data-influence={c.id}>
            <InfluenceSign effect={c.span.effect} mixed={!!c.span.mixed} />
            <span className="infl-name">{influenceName(c.span)}</span>
            <span className="infl-size">{side('with', c.with)} · {side('without', c.without)}</span>
            {c.few && <span className="infl-few" data-influence-few="">{t('influence.compare.few', { n: FEW_VOLLEYS })}</span>}
          </li>
        ))}
      </ul>
      <div className="infl-none">{t('influence.compare.note')}</div>
    </div>
  );
}

function SummaryView({ log, mine }: { log: VolleyLog; mine: Volley[] }) {
  const game = useGame();
  const ui = useSalvoUi();
  const u = useUnits();
  const dataset = useStore((st) => st.dataset);
  const influences = useInfluences(dataset ? rowsOf(dataset) : null);
  const scoped = useMemo(() => (ui.scope === 'unit' ? mine : ui.scope === 'own' ? log.volleys.filter((v) => v.own) : log.volleys), [ui.scope, mine, log]);
  // With and without what was on: each influence on at some of these volleys and off at others.
  const recorded = useMemo(() => (s: number) => ((x) => x && x === 'ok')(influenceStatus(dataset, s)), [dataset]);
  const compared = useMemo(() => compareVolleys(influences, scoped, recorded), [influences, scoped, recorded]);
  const infl = ui.infl && compared.some((c) => c.id === ui.infl!.id) ? ui.infl : null;
  const vs = useMemo(() => (infl ? volleysWith(influences, scoped, infl.id, infl.on, recorded) : scoped), [influences, scoped, infl, recorded]);
  const shellsOnly = useMemo(() => vs.length > 0 && vs.every(isUpright), [vs]);
  const s: Summary = useMemo(() => summarise(vs, shellsOnly ? shotBandKm(vs) : 4), [vs, shellsOnly]);
  const hasOwn = useMemo(() => log.volleys.some((v) => v.own), [log]);
  return (
    <div className="salvo-body">
      <select value={ui.scope} onChange={(e) => ui.set({ scope: e.target.value as Scope })} title={t('salvo.scopeTitle')}>
        <option value="unit">{t('salvo.scope.unit')}</option>
        {hasOwn && <option value="own">{t('salvo.scope.own')}</option>}
        <option value="all">{t('salvo.scope.all')}</option>
      </select>
      {compared.length > 0 && (
        <select
          value={infl ? `${infl.on ? '+' : '-'}${infl.id}` : ''}
          onChange={(e) => ui.set({ infl: e.target.value ? { id: e.target.value.slice(1), on: e.target.value[0] === '+' } : null })}
          title={t('influence.filterTitle')}
          data-influence-filter=""
        >
          <option value="">{t('influence.filterAll')}</option>
          {compared.map((c) => (
            <Fragment key={c.id}>
              <option value={`+${c.id}`}>{t('influence.filterWith', { name: influenceName(c.span) })}</option>
              <option value={`-${c.id}`}>{t('influence.filterWithout', { name: influenceName(c.span) })}</option>
            </Fragment>
          ))}
        </select>
      )}
      {!s.volleys ? (
        <div className="salvo-empty">{t('salvo.none')}</div>
      ) : (
        <>
          <div className="salvo-line">{t(shellsOnly ? 'salvo.sum.countsShots' : 'salvo.sum.counts', { volleys: s.volleys, shells: s.shells, judged: s.judged })}</div>
          <div className="salvo-say">
            {t('salvo.sum.hits', { hits: s.hits, expected: one(s.expected), best: one(s.best) })}
          </div>
          {!shellsOnly && <div className="salvo-line">{t(`salvo.sum.${luckOfMany(s)}Luck`)}</div>}
          <div className="salvo-line">{t('salvo.sum.aimShare', { aim: pct(s.best > 0 ? s.expected / s.best : NaN) })}</div>
          {compared.length > 0 && !infl && <InfluenceCompareTable rows={compared} />}
          <h4>{t(shellsOnly ? 'salvo.sum.gradesShots' : 'salvo.sum.grades')}</h4>
          <Bars
            rows={(['good', 'fair', 'off'] as const).map((g) => ({ label: t(`salvo.grade.${g}`), n: s.grades[g], cls: `grade-${g}` }))}
          />
          <h4>{t(shellsOnly ? 'salvo.sum.causesShots' : 'salvo.sum.causes')}</h4>
          <Bars
            rows={causeRows(s, vs, game)}
          />
          {!shellsOnly && (
            <>
              <h4 title={t('salvo.sum.luckTitle')}>{t('salvo.sum.luck')}</h4>
              <Histogram bins={s.luck} left={t('salvo.sum.unlucky')} right={t('salvo.sum.lucky')} />
              <h4 title={t('salvo.sum.groupTitle')}>{t('salvo.sum.group')}</h4>
              <Histogram bins={s.grouping} left={t('salvo.group.tight')} right={t('salvo.group.wide')} />
            </>
          )}
          <h4>{t('salvo.sum.byRange')}</h4>
          <table className="salvo-bands">
            <thead>
              <tr>
                <th>{t('salvo.sum.range')}</th>
                <th>{t('salvo.sum.volleys')}</th>
                <th>{t('salvo.sum.aimOff')}</th>
                <th>{t('salvo.sum.aimQuality')}</th>
                <th>{t('salvo.sum.hitsExp')}</th>
              </tr>
            </thead>
            <tbody>
              {s.bands.map((b) => (
                <tr key={b.from}>
                  <td>{bandWords(b)}</td>
                  <td>{b.volleys}</td>
                  <td>{formatOff(b.offMetres, u)}</td>
                  <td>{pct(b.quality)}</td>
                  <td>{`${b.hits} / ${one(b.expected)}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!shellsOnly && (
            <>
              <h4 title={t('salvo.sum.heatTitle')}>{t('salvo.sum.heat')}</h4>
              <SpreadHeat s={s} sigma={vs[0]?.sigma ?? 2} />
            </>
          )}
        </>
      )}
    </div>
  );
}

/** A range band as written: in metres where the bands are short. */
export function bandWords(b: { from: number; to: number }): string {
  return b.to - b.from < 0.1 ? `${int(b.from * 1000)}–${int(b.to * 1000)} m` : `${num(b.from, Number.isInteger(b.from) ? 0 : 1)}–${num(b.to, Number.isInteger(b.to) ? 0 : 1)} km`;
}

function Bars({ rows }: { rows: { label: string; n: number; cls: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  return (
    <div className="salvo-bars">
      {rows.map((r) => (
        <div key={r.label} className="salvo-bar">
          <span className="salvo-bar-label">{r.label}</span>
          <span className="salvo-bar-track">
            <i className={r.cls} style={{ width: `${(100 * r.n) / max}%` }} />
          </span>
          <span className="salvo-bar-n">{r.n}</span>
        </div>
      ))}
    </div>
  );
}

function Histogram({ bins, left, right }: { bins: number[]; left: string; right: string }) {
  const max = Math.max(1, ...bins);
  return (
    <div className="salvo-hist">
      <div className="salvo-hist-bars">
        {bins.map((n, i) => (
          <i key={i} style={{ height: `${(100 * n) / max}%` }} title={String(n)} />
        ))}
      </div>
      <div className="salvo-hist-ends">
        <span>{left}</span>
        <span>{right}</span>
      </div>
    </div>
  );
}

/** Where the shells fell inside the ellipse, all volleys stacked (each in its own ellipse's units). */
function SpreadHeat({ s, sigma }: { s: Summary; sigma: number }) {
  const W = 300;
  const H = 150;
  const g = s.grid;
  const max = Math.max(1, ...s.heat);
  const cw = W / g;
  const ch = H / g;
  const half = ringRadius(sigma, 0.5);
  return (
    <svg className="salvo-board" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('salvo.sum.heat')}>
      {s.heat.map((n, i) =>
        n ? <rect key={i} x={(i % g) * cw} y={H - (Math.floor(i / g) + 1) * ch} width={cw} height={ch} className="heat" style={{ opacity: 0.15 + (0.85 * n) / max }} /> : null,
      )}
      <ellipse cx={W / 2} cy={H / 2} rx={W / 2} ry={H / 2} className="ring" />
      <ellipse cx={W / 2} cy={H / 2} rx={(W / 2) * half} ry={(H / 2) * half} className="ring half" />
    </svg>
  );
}
