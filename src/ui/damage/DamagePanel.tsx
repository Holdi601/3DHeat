import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { useStore } from '../../state/store';
import { rowsOf } from '../../state/lineage';
import { int as num, num as tenths, t, useLang } from '../../i18n';
import { useSoon } from '../useSoon';
import { usePlayhead } from '../replay/hooks';
import { partLabel as placeLabel } from '../replay/burning';
import { weaponWords, weaponWordsOf } from '../replay/killedText';
import { personAt, prettyVehicle, tracksShown, unitsSteps, vehicleOf, type Unit, type UnitIndex } from '../replay/units';
import { damageLogSteps } from '../../damage/read';
import { damageOfMatch } from '../../damage/ofMatch';
import { matchOfSession } from '../../data/matchRows';
import {
  COVERAGE_KEYS,
  DAMAGE_KINDS,
  isOverTime,
  isPlate,
  kindCss,
  kindFill,
  moduleStateAt,
  moduleTracks,
  summarise,
  type DamageEvent,
  type DamageKind,
  type DamageLog,
  type DamageNote,
  type ModuleRow,
  type ModuleTrack,
  type PartRow,
} from '../../damage/model';
import { partLabel, partList } from '../../damage/partName';
import { backTogether, burnsOf, disabledOf, outagesFor, type Outage } from '../../damage/repairs';
import { platesOf, platesVersion } from '../../vehicle/plates';
import { figureOfVehicle } from '../../vehicle/scene';
import { packGameOf } from '../../figures/figurepack';
import './damage.css';
import { CloseX } from '../shell/wayBack';
import { bodyShares } from './bodyShares';
import { BodyFigure } from './BodyFigure';

/**
 * The damage overview of a unit picked in Match replay: how much it took and
 * of what kind, on which part, from whom and with what; its modules at the
 * playhead; what was knocked out, for how long, and when it worked again;
 * a timeline and a list of every event, a click jumps there. The
 * same for the damage it dealt, and for every unit of its type over all the
 * loaded matches. Damage over time (fire, flooding, bleeding) is striped
 * everywhere, so it never reads as a hit. What the recording does not carry
 * is said in one line at the top.
 */

interface DamageUi {
  unit: string | null;
  side: 'taken' | 'dealt';
  scope: 'unit' | 'type';
  hidden: DamageKind[];
  open: (unit: string) => void;
  close: () => void;
  set: (p: Partial<Pick<DamageUi, 'side' | 'scope' | 'hidden'>>) => void;
}

export const useDamageUi = create<DamageUi>((set) => ({
  unit: null,
  side: 'taken',
  scope: 'unit',
  hidden: [],
  open: (unit) => set((s) => ({ unit: s.unit === unit ? null : unit })),
  close: () => set({ unit: null }),
  set: (p) => set(p),
}));

/** The damage log of the dataset on show, of all its matches, worked out between frames; undefined until then. */
function useWholeLog(): DamageLog | undefined {
  const dataset = useStore((s) => s.dataset);
  return useSoon(damageLogSteps, dataset ? rowsOf(dataset) : null);
}

/** The damage log of the match on show (of all of them where all play at once); undefined until it is worked out. */
export function useDamageLog(): DamageLog | undefined {
  const dataset = useStore((s) => s.dataset);
  const session = useStore((s) => s.team.session);
  const log = useWholeLog();
  return log && dataset ? damageOfMatch(dataset, log, matchOfSession(dataset, session)) : undefined;
}

/** How many damage events a unit took, for the card's button (null while the log is read). */
export function damageCountOf(log: DamageLog | undefined, unit: Unit | null): number | null {
  if (!log || !unit) return null;
  let n = 0;
  for (const p of unit.persons) n += log.byVictim.get(p)?.length ?? 0;
  return n;
}

export function DamageWindow() {
  const unitKey = useDamageUi((s) => s.unit);
  const mode = useStore((s) => s.mode);
  const [stage, setStage] = useState<Element | null>(null);
  useEffect(() => setStage(document.querySelector('.stage')), [unitKey]);
  if (!unitKey || mode !== 'team' || !stage) return null;
  return createPortal(<DamageBody unitKey={unitKey} />, stage);
}

const clock = (s: number) => {
  const m = Math.floor(Math.max(0, s) / 60);
  const sec = Math.floor(Math.max(0, s) % 60);
  return `${m}:${String(sec).padStart(2, '0')}`;
};

function DamageBody({ unitKey }: { unitKey: string }) {
  useLang();
  const dataset = useStore((s) => s.dataset);
  const ui = useDamageUi();
  const index = useSoon(unitsSteps, dataset ? rowsOf(dataset) : null) ?? null;
  const log = useDamageLog();
  const whole = useWholeLog();
  const unit = index?.byKey.get(unitKey) ?? null;
  const now = usePlayhead(250);
  const view = useMemo(() => (log && unit ? viewOf(log, unit, ui.side, ui.scope, whole) : null), [log, whole, unit, ui.side, ui.scope]);
  const hidden = useMemo(() => new Set(ui.hidden), [ui.hidden]);
  const nameOf = useCallback((person: number, raw: string, vehicle: string) => unitName(index, person) || raw || (vehicle ? prettyVehicle(vehicle) : ''), [index]);

  if (!dataset || !unit) return null;
  const seek = (time: number) => useStore.getState().seek(time);
  const vehicleName = (person: number, id: string) => vehicleSaid(index, person) || prettyVehicle(id);

  return (
    <div className="dmg-window" role="dialog" aria-label={t('damage.title')}>
      <div className="dmg-head">
        <b>{t('damage.title')}</b>
        <span className="dmg-unit">{unit.name}</span>
        <CloseX way="damage" beside title={t('damage.close')} onClose={ui.close} />
      </div>
      <div className="dmg-tools">
        <div className="seg">
          <button className={ui.side === 'taken' ? 'on' : ''} onClick={() => ui.set({ side: 'taken' })} title={t('damage.takenTitle')}>
            {t('damage.taken')}
          </button>
          <button className={ui.side === 'dealt' ? 'on' : ''} onClick={() => ui.set({ side: 'dealt' })} title={t('damage.dealtTitle')}>
            {t('damage.dealt')}
          </button>
        </div>
        {view && view.typeName && view.typeCount > 1 && (
          <select value={ui.scope} onChange={(e) => ui.set({ scope: e.target.value as 'unit' | 'type' })} title={t('damage.scopeTitle')}>
            <option value="unit">{t('damage.scope.unit')}</option>
            <option value="type">{t('damage.scope.type', { vehicle: vehicleName(view.typeTrack, view.typeName) })}</option>
          </select>
        )}
      </div>
      {!log || !view ? (
        <div className="dmg-empty">{t('damage.loading')}</div>
      ) : (
        <DamageView log={log} view={view} unit={unit} now={now} hidden={hidden} seek={seek} nameOf={nameOf} vehicleName={vehicleName} />
      )}
    </div>
  );
}

export interface DamageViewData {
  events: DamageEvent[];
  notes: DamageNote[];
  /** The parts knocked out on them, and until when (damage taken only). */
  outages: Outage[];
  /** The parts' changes of state (damage taken only). */
  modules: ModuleRow[];
  /** The persons whose damage this is (the unit's, or every unit of its type). */
  persons: number[];
  typeName: string;
  /** A track of the unit's in that vehicle, -1 none: its name as the card says it. */
  typeTrack: number;
  typeCount: number;
  /** The span of time drawn in the timeline. */
  t0: number;
  t1: number;
}

/**
 * The events on show: the unit's damage taken or dealt in the match on show (`log`), or its type's in all of them
 * (`whole`): there only what the players did and took in one of the type, not in what else they drove.
 */
export function viewOf(log: DamageLog, unit: Pick<Unit, 'persons' | 'spans' | 'shown'>, side: 'taken' | 'dealt', scope: 'unit' | 'type', whole: DamageLog = log): DamageViewData {
  const own = new Set(unit.persons);
  // The unit's vehicle as its rows name it, for "every unit of this type".
  const vehicles = new Map<string, number>();
  const count = (v: string) => vehicles.set(v, (vehicles.get(v) ?? 0) + 1);
  for (const p of unit.persons) for (const i of log.byVictim.get(p) ?? []) count(log.events.textAt('victimVehicle', i));
  for (const p of unit.persons) for (const i of log.byAttacker.get(p) ?? []) count(log.events.textAt('attackerVehicle', i));
  vehicles.delete('');
  const type = [...vehicles.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
  const sameType = new Set<number>();
  // The matches and lives in which they were in one of the type.
  const lives = new Set<string>();
  if (type) {
    const ev = whole.events;
    for (let i = 0; i < ev.length; i++) {
      const [victim, attacker] = [ev.personAt('victimPerson', i), ev.personAt('attackerPerson', i)];
      if (victim >= 0 && ev.textAt('victimVehicle', i) === type) {
        sameType.add(victim);
        lives.add(`${victim}|${ev.textAt('match', i)}|${ev.textAt('life', i)}`);
        lives.add(`${victim}|${ev.textAt('match', i)}`);
      }
      if (attacker >= 0 && ev.textAt('attackerVehicle', i) === type) sameType.add(attacker);
    }
  }
  const typeTrack = unit.persons.find((p) => (log.byVictim.get(p) ?? []).some((i) => log.events.textAt('victimVehicle', i) === type) || (log.byAttacker.get(p) ?? []).some((i) => log.events.textAt('attackerVehicle', i) === type)) ?? -1;
  const ofType = scope === 'type' && !!type;
  if (ofType) log = whole;
  const inIt = (x: { person: number; match: string; life: string }) => !ofType || lives.has(x.life ? `${x.person}|${x.match}|${x.life}` : `${x.person}|${x.match}`);
  const persons = ofType ? [...sameType] : [...own];
  const map = side === 'taken' ? log.byVictim : log.byAttacker;
  const idx: number[] = [];
  for (const p of persons) for (const i of map.get(p) ?? []) idx.push(i);
  idx.sort((a, b) => a - b);
  const events = log.events.of(ofType ? idx.filter((i) => log.events.textAt(side === 'taken' ? 'victimVehicle' : 'attackerVehicle', i) === type) : idx);
  const notes: DamageNote[] = [];
  if (side === 'taken') for (const p of persons) for (const i of log.notesBy.get(p) ?? []) if (inIt(log.notes[i])) notes.push(log.notes[i]);
  notes.sort((a, b) => a.time - b.time);
  const outages = side === 'taken' ? persons.flatMap((p) => outagesFor(log, p)).filter(inIt).sort((a, b) => a.t0 - b.t0) : [];
  const modules = side === 'taken' ? persons.flatMap((p) => (log.moduleRowsBy.get(p) ?? []).map((i) => log.moduleRows[i])).filter(inIt) : [];
  let t0 = Infinity;
  let t1 = -Infinity;
  for (const [a, b] of tracksShown(unit).spans) {
    t0 = Math.min(t0, a);
    t1 = Math.max(t1, b);
  }
  for (const e of events) {
    t0 = Math.min(t0, e.time);
    t1 = Math.max(t1, e.end ?? e.time);
  }
  if (!Number.isFinite(t0)) [t0, t1] = [0, 1];
  return { events, notes, outages, modules, persons, typeName: type, typeTrack: type ? typeTrack : -1, typeCount: sameType.size, t0, t1: Math.max(t1, t0 + 1) };
}

/** The vehicle of a track in the words of its card: the recording's or the catalogue's name, '' where it has none. */
function vehicleSaid(index: UnitIndex | null, person: number): string {
  if (!index || person < 0 || person >= index.personUnit.length) return '';
  const u = index.units[index.personUnit[person]];
  return u ? vehicleOf(u, person) : '';
}

function unitName(index: UnitIndex | null, person: number): string {
  if (!index || person < 0 || person >= index.personUnit.length) return '';
  const u = index.units[index.personUnit[person]];
  return u ? u.name : '';
}

function DamageView({
  log,
  view,
  unit,
  now,
  hidden,
  seek,
  nameOf,
  vehicleName,
}: {
  log: DamageLog;
  view: DamageViewData;
  unit: Unit;
  now: number;
  hidden: Set<DamageKind>;
  seek: (t: number) => void;
  nameOf: (person: number, raw: string, vehicle: string) => string;
  vehicleName: (person: number, id: string) => string;
}) {
  const ui = useDamageUi();
  const side = ui.side;
  const shown = useMemo(() => view.events.filter((e) => !hidden.has(e.kind)), [view.events, hidden]);
  const sum = useMemo(() => summarise(shown, side, (p) => nameOf(p, '', '')), [shown, side, nameOf]);
  const all = useMemo(() => summarise(view.events, side), [view.events, side]);
  const missing = COVERAGE_KEYS.filter((k) => !log.has[k]);
  const missingLine = missing.length > 0 && <div className="dmg-missing">{t('damage.missing', { what: missing.map((k) => t(`damage.cov.${k}`)).join(', ') })}</div>;

  if (!view.events.length && !view.notes.length && !view.outages.length) {
    return (
      <div className="dmg-body">
        {missingLine}
        <div className="dmg-empty">{t(side === 'taken' ? 'damage.noneTaken' : 'damage.noneDealt')}</div>
      </div>
    );
  }
  const toggle = (k: DamageKind) => ui.set({ hidden: hidden.has(k) ? ui.hidden.filter((x) => x !== k) : [...ui.hidden, k] });
  // Bars by damage where the data has it, else by count.
  const measure = (r: { amount: number | null; count: number }) => (log.has.amount ? (r.amount ?? 0) : r.count);
  const maxKind = Math.max(1, ...sum.byKind.map(measure));
  const partRows = partsAlike(sum.byPart).slice(0, 8).map((p) => ({ ...p, value: measure(p) }));
  const maxWho = Math.max(1, ...sum.byAttacker.map(measure));

  return (
    <div className="dmg-body">
      {missingLine}
      <div className="dmg-total">
        {/* Hits, fires and floods each by their own count: a fire is not a hit. */}
        <b>{t('damage.hits', { n: sum.byKind.reduce((s, k) => s + (isOverTime(k.key) ? 0 : k.count), 0) })}</b>
        {sum.byKind.filter((k) => isOverTime(k.key)).map((k) => <b key={k.key}>{t(`damage.times.${k.key}`, { n: k.count })}</b>)}
        {sum.total !== null && <b>{t('damage.points', { n: num(sum.total) })}</b>}
        {sum.overTimeTotal !== null && sum.overTimeTotal > 0 && <span>{((k) => t(k.length === 1 ? `damage.from.${k[0].key}` : 'damage.overTimeShare', { n: num(sum.overTimeTotal!) }))(sum.byKind.filter((k) => isOverTime(k.key) && k.amount))}</span>}
        {side === 'taken' && view.persons.length > 1 && ui.scope === 'unit' && <span>{t('damage.lives', { n: view.persons.length })}</span>}
      </div>

      {/* The kinds: legend, filter and the first breakdown in one. */}
      <Section title={t('damage.byKind')}>
        <div className="dmg-rows" title={t('damage.filterTitle')}>
          {all.byKind.map((r) => {
            const off = hidden.has(r.key);
            return (
              <button key={r.key} className={`dmg-row dmg-kindrow${off ? ' off' : ''}`} onClick={() => toggle(r.key)} aria-pressed={!off}>
                <span className="dmg-chip" style={{ background: kindFill(r.key) }} />
                <span className="dmg-label">{t(`damage.kind.${r.key}`)}</span>
                <span className="dmg-bar">
                  <i style={{ width: `${off ? 0 : (100 * measure(r)) / maxKind}%`, background: kindFill(r.key) }} />
                </span>
                <span className="dmg-num">
                  {r.count}
                  {r.amount !== null && <em> · {num(r.amount)}</em>}
                  {isOverTime(r.key) && r.seconds > 0 && <em> · {t('damage.seconds', { n: Math.round(r.seconds) })}</em>}
                </span>
              </button>
            );
          })}
          {ui.hidden.length > 0 && (
            <button className="link small" onClick={() => ui.set({ hidden: [] })}>
              {t('damage.showAll')}
            </button>
          )}
        </div>
      </Section>

      {log.has.part && (
        <Section title={t('damage.byPart')}>
          {((body) =>
            body.length ? (
              // A person's: the small figure beside the list, each part in the colour of the damage it took.
              <div className="dmg-body-row">
                <BodyFigure shares={body} />
                <Bars rows={partRows.map((p) => (p.label ? p : { ...p, label: t('damage.unknownPart') }))} />
              </div>
            ) : (
              <Bars rows={partRows.map((p) => (p.label ? p : { ...p, label: t('damage.unknownPart') }))} />
            ))(bodyShares(sum.byPart.map((p) => ({ key: p.key, value: measure(p), count: p.count, amount: p.amount }))))}
        </Section>
      )}

      {log.has.attacker && (
        <Section title={t(side === 'taken' ? 'damage.byEnemy' : 'damage.byTarget')}>
          <div className="dmg-rows">
            {sum.byAttacker.slice(0, 8).map((a) => {
              const name = a.key || nameOf(a.person, '', '');
              const who = name || a.vehicle ? [name, a.vehicle && ((v) => (v === name ? '' : v))(vehicleName(a.person, a.vehicle))].filter(Boolean).join(' · ') : t('damage.unknownEnemy');
              const weapons = a.weapons.filter((w) => weaponWords(w.key)).slice(0, 3);
              return (
                <div key={`${a.key}|${a.person}|${a.vehicle}`} className="dmg-row dmg-enemy">
                  <span className="dmg-label" title={who}>
                    {who}
                  </span>
                  <span className="dmg-bar">
                    <i style={{ width: `${(100 * measure(a)) / maxWho}%` }} />
                  </span>
                  <span className="dmg-num">
                    {a.count}
                    {a.amount !== null && <em> · {num(a.amount)}</em>}
                  </span>
                  {weapons.length > 0 && (
                    <span className="dmg-weapons">
                      {weapons.map((w) => `${(DAMAGE_KINDS as readonly string[]).includes(w.key) ? t(`damage.kind.${w.key}`) : weaponWordsOf(w.key, name)} ×${w.count}`).join(', ')}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </Section>
      )}

      {side === 'taken' && ui.scope === 'unit' && <Modules log={log} unit={unit} now={now} />}

      {side === 'taken' && ui.scope === 'unit' && <Repairs log={log} view={view} now={now} seek={seek} nameOf={nameOf} vehicleName={vehicleName} />}

      <Section title={t('damage.timeline')}>
        <Timeline view={view} events={shown} now={now} seek={seek} />
      </Section>

      <Section title={t('damage.list')} open={false}>
        <EventRows modules={view.modules} events={shown} notes={view.notes} side={side} seek={seek} nameOf={nameOf} now={Math.floor(now)} />
      </Section>
    </div>
  );
}

/** A part of the panel that folds away; folded, its body is not built at all. */
function Section({ title, children, open = true }: { title: string; children: React.ReactNode; open?: boolean }) {
  const [isOpen, setOpen] = useState(open);
  return (
    <details className="dmg-section" open={isOpen} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>{title}</summary>
      {isOpen && children}
    </details>
  );
}

/** The parts struck by their name: two plates of one name are one line. */
export function partsAlike(parts: readonly PartRow[]): (PartRow & { label: string })[] {
  const out = new Map<string, PartRow & { label: string }>();
  for (const p of parts) {
    const label = p.key ? partLabel(p.key) : '';
    const had = out.get(label);
    if (!had) {
      out.set(label, { ...p, label });
      continue;
    }
    had.count += p.count;
    had.amount = p.amount === null ? had.amount : (had.amount ?? 0) + p.amount;
    had.kinds = DAMAGE_KINDS.filter((k) => had.kinds.includes(k) || p.kinds.includes(k));
  }
  return [...out.values()].sort((a, b) => (a.key === '' ? 1 : 0) - (b.key === '' ? 1 : 0) || (b.amount ?? 0) - (a.amount ?? 0) || b.count - a.count);
}

function Bars({ rows }: { rows: { key: string; label: string; kinds: DamageKind[]; value: number; count: number; amount: number | null }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="dmg-rows">
      {rows.map((r) => (
        <div key={r.key} className="dmg-row">
          <span className="dmg-label" title={r.key}>
            {r.label}
          </span>
          <span className="dmg-bar">
            <i style={{ width: `${(100 * r.value) / max}%`, background: r.kinds.length === 1 ? kindFill(r.kinds[0]) : undefined }} />
          </span>
          <span className="dmg-num">
            {r.count}
            {r.amount !== null && <em> · {num(r.amount)}</em>}
          </span>
          <span className="dmg-kinds">
            {r.kinds.map((k) => (
              <span key={k} className="dmg-dot" style={{ background: kindFill(k) }} title={t(`damage.kind.${k}`)} />
            ))}
          </span>
        </div>
      ))}
    </div>
  );
}

/** The events of the life on show at `now` (a unit's modules are fresh each life). */
export function lifeEvents(log: DamageLog, person: number, now: number): number[] {
  const ev = log.byVictim.get(person) ?? [];
  let life: string | null = null;
  for (const i of ev) if (log.events.timeAt(i) <= now) life = log.events.textAt('life', i);
  if (life === null && ev.length) life = log.events.textAt('life', ev[0]);
  return ev.filter((i) => log.events.textAt('life', i) === life);
}

/** Modules of one name in one state as one chip: a ship's six anti-air guns, not the same words six times. */
export function alike(tracks: readonly ModuleTrack[], now: number): { label: string; state: ReturnType<typeof moduleStateAt>; ids: string[] }[] {
  const out = new Map<string, { label: string; state: ReturnType<typeof moduleStateAt>; ids: string[] }>();
  for (const m of tracks) {
    const state = moduleStateAt(m, now);
    const label = partLabel(m.id);
    const had = out.get(`${label}|${state}`);
    if (had) had.ids.push(m.id);
    else out.set(`${label}|${state}`, { label, state, ids: [m.id] });
  }
  return [...out.values()];
}

function Modules({ log, unit, now }: { log: DamageLog; unit: Unit; now: number }) {
  const person = personAt(unit, now);
  const idx = useMemo(() => lifeEvents(log, person, now), [log, person, now]);
  // The unit's whole module list from its model, where a local model pack has one (asked once, arrives later).
  const vehicle = idx.length ? log.events.textAt('victimVehicle', idx[0]) : '';
  const pv = platesVersion();
  const known = useMemo(() => {
    if (!vehicle) return [];
    const plates = platesOf(figureOfVehicle({ id: vehicle, name: '', kind: '' }, packGameOf([vehicle])));
    if (!plates) return [];
    return [...new Set(plates.filter((p) => /_dm$/i.test(p.name) && p.mm === null).map((p) => p.name))];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vehicle, pv]);
  // The module rows of the same life (World of Warships writes each change of state).
  const life = idx.length ? log.events.textAt('life', idx[idx.length - 1]) : null;
  const rows = useMemo(() => (log.moduleRowsBy.get(person) ?? []).map((i) => log.moduleRows[i]).filter((m) => life === null || m.life === life), [log, person, life]);
  const tracks: ModuleTrack[] = useMemo(() => moduleTracks(log, idx, known, rows).filter((m) => !isPlate(m.id)), [log, idx, known, rows]);
  if (!tracks.length) return null;
  const groups = new Map<string, ModuleTrack[]>();
  for (const m of tracks) {
    let l = groups.get(m.group);
    if (!l) groups.set(m.group, (l = []));
    l.push(m);
  }
  return (
    <Section title={t('damage.modules')}>
      <div className="dmg-modules" title={t('damage.modulesTitle')}>
        {[...groups.entries()].map(([g, list]) => (
          <div key={g} className="dmg-mgroup">
            <span className="dmg-mname">{t(`damage.group.${g}`)}</span>
            {alike(list, now).map((m) => (
              <span key={m.ids[0]} className={`dmg-mod st-${m.state}`} title={`${m.ids.join(', ')} · ${t(`damage.state.${m.state}`)}`}>
                {m.label}
                {m.ids.length > 1 && ` ×${m.ids.length}`}
              </span>
            ))}
          </div>
        ))}
        {known.length > 0 && <div className="dmg-hint">{t('damage.modulesFromModel')}</div>}
      </div>
    </Section>
  );
}

/** How an outage ended: how long it lasted where the part worked again, else what ended it. */
function lasted(o: Pick<Outage, 'ended' | 't0' | 'until'>): string {
  const s = Math.max(0, o.until - o.t0);
  return o.ended === 'repaired' ? t('damage.out.for', { s: s < 10 ? tenths(s, s % 1 ? 1 : 0) : Math.round(s) }) : t(o.ended === 'death' ? 'damage.out.untilDeath' : 'damage.out.open');
}

/**
 * What was knocked out and when it worked again: first the times the vehicle could not drive or shoot, then each part.
 * A file that does not follow this unit's parts says so, and why; it never reads as "nothing was repaired". Then its
 * fires and floods, with who caused them where the file names them.
 */
function Repairs({ log, view, now, seek, nameOf, vehicleName }: { vehicleName: (person: number, id: string) => string; log: DamageLog; view: DamageViewData; now: number; seek: (t: number) => void; nameOf: (person: number, raw: string, vehicle: string) => string }) {
  const disabled = useMemo(() => disabledOf(view.outages), [view.outages]);
  const burns = useMemo(() => burnsOf(view.events, view.notes), [view.events, view.notes]);
  const followed = view.persons.some((p) => log.followed.has(p));
  // Only the games whose files can say it, and any file that does.
  if (log.game !== 'warthunder' && log.game !== 'wows' && log.game !== 'wot' && !followed && !burns.length) return null;
  const line = (key: string, o: Pick<Outage, 'ended' | 't0' | 'until'>, what: string, parts: string, strong: boolean) => (
    <button key={key} className={`dmg-line${o.t0 > now ? ' later' : ''}`} onClick={() => seek(o.t0)} title={t('damage.jump')}>
      <span className="dmg-t">{clock(o.t0)}</span>
      {strong ? <b>{what}</b> : <span>{what}</span>}
      <span className={o.ended === 'repaired' ? 'dmg-back' : 'dmg-res bad'}>{lasted(o)}</span>
      {o.ended === 'repaired' && <span className="dmg-w">{t('damage.until', { t: clock(o.until) })}</span>}
      {parts && <span className="dmg-w">{parts}</span>}
    </button>
  );
  return (
    <Section title={t('damage.out.title')}>
      {!followed && !log.game ? null : !followed ? (
        <div className="dmg-hint">{t(log.game === 'wot' && !log.moduleRows.length ? 'damage.out.tankNone' : log.partStates ? 'damage.out.notFollowed' : 'damage.out.old')}</div>
      ) : view.outages.length === 0 ? (
        <div className="dmg-hint">{t('damage.out.none')}</div>
      ) : (
        <div className="dmg-list">
          {disabled.map((x, i) => line(`d${i}`, { ended: x.ended, t0: x.t0, until: x.t1 }, t(`damage.out.could.${x.what}`), partList(x.parts), true))}
          {gather(view.outages).map((g, i) => line(`o${i}`, g, partList(g.ids), '', false))}
        </div>
      )}
      {log.game === 'wot' && followed && view.outages.some((o) => /^(module|crew)_\d/.test(o.id)) && <div className="dmg-hint">{t('damage.out.numbers')}</div>}
      {burns.length > 0 && (
        <div className="dmg-list" data-testid="damage-burns">
          {burns.map((b, i) => (
            <button key={`f${i}`} className={`dmg-line${b.t0 > now ? ' later' : ''}`} onClick={() => seek(b.t0)} title={t('damage.jump')}>
              <span className="dmg-t">{clock(b.t0)}</span>
              <span className="dmg-chip" style={{ background: kindFill(b.kind) }} />
              <span>
                {t(`damage.kind.${b.kind}`)}
                {((words) => words && ` (${words})`)([b.vehicle && vehicleName(b.person, b.vehicle), b.part && placeLabel(b.part)].filter(Boolean).join(', '))}
              </span>
              <span className={b.died ? 'dmg-res bad' : 'dmg-w'}>{b.died ? t('damage.out.untilDeath') : t('damage.out.for', { s: Math.round(b.t1 - b.t0) })}</span>
              {b.amount !== null && <span className="dmg-amt">{t('damage.points', { n: num(b.amount) })}</span>}
              {((who) => who && <span>{t('damage.note.by', { who })}</span>)(nameOf(b.byPerson, b.by, b.byVehicle))}
            </button>
          ))}
        </div>
      )}
    </Section>
  );
}

/** Of a long list 400 lines round the playhead; past the last one, the last 400. */
export function roundNow<T extends { time: number }>(lines: T[], now: number): T[] {
  if (lines.length <= 400) return lines;
  const next = lines.findIndex((l) => l.time > now);
  const at = Math.min(Math.max(0, (next < 0 ? lines.length : next) - 200), lines.length - 400);
  return lines.slice(at, at + 400);
}

/** Outages of the same moments as one line: a crew of four lost to one shell, an aircraft made whole on its airfield. */
export function gather(outages: readonly Outage[]): { t0: number; until: number; ended: Outage['ended']; ids: string[] }[] {
  const out: { t0: number; until: number; ended: Outage['ended']; ids: string[] }[] = [];
  const by = new Map<string, (typeof out)[number]>();
  for (const o of outages) {
    const k = `${o.person}|${o.life}|${o.t0.toFixed(1)}|${o.until.toFixed(1)}|${o.ended}`;
    const g = by.get(k);
    if (g) g.ids.push(o.id);
    else {
      const n = { t0: o.t0, until: o.until, ended: o.ended, ids: [o.id] };
      by.set(k, n);
      out.push(n);
    }
  }
  return out;
}

/** Hits as ticks, damage over time as striped bars, deaths as crosses, parts knocked out as bars under them that end green where they worked again, the playhead as a line. Click: jump there. */
function Timeline({ view, events, now, seek }: { view: DamageViewData; events: DamageEvent[]; now: number; seek: (t: number) => void }) {
  const W = 340;
  // The lane of parts knocked out only where there are any.
  const H = view.outages.length || view.notes.some((n) => n.what === 'repair') ? 44 : 34;
  const span = view.t1 - view.t0;
  const x = (time: number) => ((time - view.t0) / span) * W;
  // The marks drawn once per list; only the playhead line moves as the replay plays.
  const marks = useMemo(
    () => (
      <>
        {events
          .filter((e) => e.end !== null)
          .map((e, i) => (
            <rect key={`s${i}`} x={x(e.time)} y={22} width={Math.max(2, x(e.end!) - x(e.time))} height={9} fill={`url(#dmg-stripe-${e.kind})`} />
          ))}
        {events
          .filter((e) => e.end === null)
          .map((e, i) => (
            <rect key={`h${i}`} x={x(e.time) - 1} y={e.result === 'kill' ? 1 : 5} width={2} height={e.result === 'kill' ? 19 : 14} fill={kindCss(e.kind)} />
          ))}
        {view.notes
          .filter((n) => n.what === 'death')
          .map((n, i) => (
            <text key={`d${i}`} x={x(n.time)} y={14} className="dmg-tl-death" textAnchor="middle">
              ✕
            </text>
          ))}
        {view.notes
          .filter((n) => n.what === 'repair')
          .map((n, i) => (
            <rect key={`r${i}`} x={x(n.time) - 1} y={34} width={3} height={8} className="dmg-tl-back" />
          ))}
        {view.outages.map((o, i) => (
          <g key={`o${i}`}>
            <rect x={x(o.t0)} y={35} width={Math.max(1.5, x(o.until) - x(o.t0))} height={6} className="dmg-tl-out" />
            {o.t1 !== null && <rect x={x(o.t1) - 1} y={34} width={2} height={8} className="dmg-tl-back" />}
          </g>
        ))}
      </>
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [events, view],
  );
  return (
    <svg
      className="dmg-timeline"
      viewBox={`0 0 ${W} ${H}`}
      style={{ height: H }}
      preserveAspectRatio="none"
      onClick={(ev) => {
        const r = (ev.currentTarget as SVGSVGElement).getBoundingClientRect();
        seek(view.t0 + ((ev.clientX - r.left) / r.width) * span);
      }}
    >
      <title>{t('damage.timelineTitle')}</title>
      <defs>
        {DAMAGE_KINDS.filter(isOverTime).map((k) => (
          <pattern key={k} id={`dmg-stripe-${k}`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" fill={kindCss(k)} />
            <rect width="2.5" height="6" fill="rgba(0,0,0,0.5)" />
          </pattern>
        ))}
      </defs>
      <rect x="0" y="0" width={W} height={H} className="dmg-tl-bg" />
      {marks}
      <line x1={x(now)} x2={x(now)} y1={0} y2={H} className="dmg-tl-now" />
    </svg>
  );
}

/** Every event as a line; drawn again once a second at most as the replay plays (`now` in whole seconds). */
const EventRows = memo(EventLines, (a, b) => a.modules === b.modules && a.events === b.events && a.notes === b.notes && a.side === b.side && a.now === b.now);

function EventLines({
  modules,
  events,
  notes,
  side,
  seek,
  nameOf,
  now,
}: {
  modules: ModuleRow[];
  events: DamageEvent[];
  notes: DamageNote[];
  side: 'taken' | 'dealt';
  seek: (t: number) => void;
  nameOf: (person: number, raw: string, vehicle: string) => string;
  now: number;
}) {
  type Line = { time: number; e?: DamageEvent; n?: DamageNote; back?: string[] };
  const lines: Line[] = useMemo(() => {
    // Parts that worked again, those of one moment on one line; an aircraft made whole has its own line for it.
    const units = new Map<string, ModuleRow[]>();
    for (const m of modules) {
      const k = `${m.person}|${m.match}`;
      const l = units.get(k);
      if (l) l.push(m);
      else units.set(k, [m]);
    }
    const back = [...units.values()].flatMap((l) => backTogether(l));
    return [
      ...events.map((e) => ({ time: e.time, e })),
      ...notes.map((n) => ({ time: n.time, n })),
      ...back.map((b) => ({ time: b.time, back: b.parts.map((p) => p.id) })),
    ].sort((a, b) => a.time - b.time);
  }, [modules, events, notes]);
  const shown = roundNow(lines, now);
  return (
    <div className="dmg-list">
      {shown.map((l, i) => {
        if (l.back)
          return (
            <button key={`b${i}`} className={`dmg-line${l.time > now ? ' later' : ''}`} onClick={() => seek(l.time)} title={t('damage.jump')}>
              <span className="dmg-t">{clock(l.time)}</span>
              <span className="dmg-back">{t('damage.out.back', { parts: partList(l.back, 8) })}</span>
            </button>
          );
        if (l.n) {
          const n = l.n;
          return (
            <button key={`n${i}`} className="dmg-line dmg-note" onClick={() => seek(n.time)} title={t('damage.jump')}>
              <span className="dmg-t">{clock(n.time)}</span>
              <b className={n.what === 'repair' ? 'dmg-back' : undefined} title={n.what === 'repair' ? t('damage.note.repairTitle') : undefined}>{t(`damage.note.${n.what}`)}</b>
              {n.by && <span>{t('damage.note.by', { who: nameOf(-1, n.by, '') })}</span>}
              {n.weapon && <span className="dmg-w">{weaponWords(n.weapon)}</span>}
            </button>
          );
        }
        const e = l.e!;
        const who = side === 'taken' ? nameOf(e.attackerPerson, e.attacker, e.attackerVehicle) : nameOf(e.victimPerson, e.victim, e.victimVehicle);
        const result = e.result === 'kill' || e.result === 'destroyed' || e.result === 'critical' || e.result === 'none' ? t(`damage.result.${e.result}`) : '';
        return (
          <button key={i} className={`dmg-line${e.time > now ? ' later' : ''}`} onClick={() => seek(e.time)} title={t('damage.jump')}>
            <span className="dmg-t">{clock(e.time)}</span>
            <span className="dmg-chip" style={{ background: kindFill(e.kind) }} />
            <b>{t(`damage.kind.${e.kind}`)}</b>
            {e.end !== null && e.end > e.time && <span className="dmg-w">{t('damage.until', { t: clock(e.end) })}</span>}
            {e.amount !== null && (
              <span className="dmg-amt">
                {num(e.amount)}
                {e.amountShells > 1 && <em> {t('damage.together', { n: e.amountShells })}</em>}
              </span>
            )}
            {who && (
              <span className={e.attackerRecorded ? '' : 'dmg-derived'} title={e.attackerRecorded ? undefined : t('damage.litBy')}>
                {who}
              </span>
            )}
            {((w) => w && w !== t(`damage.kind.${e.kind}`) && <span className="dmg-w">{w}</span>)(weaponWordsOf(e.ammo || e.weapon, e.attacker))}
            {e.part && <span className="dmg-part">{partLabel(e.part)}</span>}
            {e.knockedOut.length > 0 && (
              <span className="dmg-res bad">
                {partList(e.knockedOut, 6)} ({t('damage.state.out')})
              </span>
            )}
            {e.destroyed.length > 0 && <span className="dmg-res bad">{partList(e.destroyed, 6)} ✕</span>}
            {e.damaged.length > 0 && <span className="dmg-res">{partList(e.damaged, 6)}</span>}
            {e.partsKnown && !e.damaged.length && !e.knockedOut.length && !e.destroyed.length && e.result !== 'none' && <span className="dmg-w">{t('damage.partsNone')}</span>}
            {e.crew !== null && e.crew > 0 && <span className="dmg-res">{t('damage.crew', { n: e.crew })}</span>}
            {result && <span className={`dmg-res${e.result === 'kill' ? ' bad' : ''}`}>{result}</span>}
            {!e.kindRecorded && (
              <span className="dmg-derived" title={t('damage.derived')}>
                *
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
