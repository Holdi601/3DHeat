import { useMemo, useRef, useState } from 'react';
import { useStore } from '../../state/store';
import type { Dataset } from '../../state/types';
import { useReplayStore } from '../../state/replayStore';
import { rgbToCss, teamBaseColor } from '../../render/colors';
import type { Engine } from '../../render/engine';
import { t, useLang } from '../../i18n';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { datasetFields, fieldName, fieldShort, fieldText, inFieldOrder, stanceAssumed } from './fields';
import { FieldPicker } from './FieldPicker';
import { personAt, trackSlot, tracksShown, vehicleNow, vehicleOf, type Unit, unitsSteps } from './units';
import { rideAt, ridersSoon, vehicleKey } from '../../data/riders';
import { postureColumns, postureSign } from '../../figures/personMotion';
import { useSoon } from '../useSoon';
import { rowsOf } from '../../state/lineage';
import { groundProbe, teamName } from './replayView';
import { unitsPerMetre } from './replayData';
import { selectAndFollow } from './ReplayOverlay';
import { leanRawRows } from '../../overlay/lean/load';
import { unitPrefs } from '../../state/unitsStore';
import { RELATIVE_FIELDS } from './relative';
import { clearLook, lookAtUnit, lookTargets } from './pair';
import { usePlayhead } from './hooks';
import { personRows } from '../../data/flight';
import { NoteBadge } from '../notes/NoteBadge';
import { noteAbout } from '../notes/actions';
import { unitAnchorOf } from '../../notes/capture';
import { domainAt, isVehicleField, wrongForDomain, type Domain } from './kindFields';
import { damageCountOf, useDamageLog, useDamageUi } from '../damage/DamagePanel';
import { useSalvoUi, useVolleyLog, volleyCountOf } from '../salvo/SalvoPanel';
import { UnitInfluences } from '../influence/ShotInfluences';
import { influenceUnit } from '../influence/influenceUnit';
import { burningOn, firesSoon, type BurningOn } from '../../data/fires';
import { matchOfRow, matchOfSession } from '../../data/matchRows';
import { burningText } from './burning';
import { partsText } from './partsNow';
import { killedText, whoText } from './killedText';
import { Aboard } from './Aboard';
import { killedBy } from '../../damage/killedBy';
import { deadAt, deathsSoon } from '../../data/deaths';
import { useShell } from '../shell/shellStore';
import { headValues } from './rightNow';
import { meGame, meIn, useMe } from '../../state/meStore';
import { cell } from '../../data/packed';
import { workedOutAt, workedOutRows } from '../../data/workedOut';

/**
 * The selected unit's live data, top left of the view: the fields the viewer
 * chose (the gear changes them), updating as the replay plays - Tacview's
 * telemetry window. Written into the DOM each frame, not through React.
 *
 * While the camera looks from the followed unit (A) at a second one (B), the
 * values between them follow in a strip, and B's own card under it.
 */
export function UnitCard() {
  const selected = useReplayStore((s) => s.selected);
  const followUnit = useReplayStore((s) => s.followUnit);
  const target = useReplayStore((s) => s.target);
  const pair = !!followUnit && !!target && target !== followUnit;
  return (
    <>
      {selected && <UnitCardView unitKey={selected} second={false} />}
      {pair && <PairStrip a={followUnit!} b={target!} />}
      {pair && target !== selected && <UnitCardView unitKey={target!} second />}
    </>
  );
}

/** A unit's newest track, where a track that just ended is still drawn beside it. */
function liveTrackOf(engine: Engine, unit: Unit, now: number) {
  const now0 = personAt(unit, now);
  // The cut may have taken it away: it is in the match all the same.
  return engine.trackOf(now0) ?? engine.liveTracks.find((x) => trackSlot(unit, x.person) >= 0);
}

const isRelative = (f: string) => (RELATIVE_FIELDS as readonly string[]).includes(f);

/** The store's key for a domain's card fields: an aircraft's flight data, a tank's turret, gun and hits, a ship's, a person's. */
const CARD_KEY = { air: 'cardFields', ground: 'cardFieldsGround', sea: 'cardFieldsSea', person: 'cardFieldsPerson' } as const;

/**
 * A unit's card. The first is the selected unit's; `second` is B's, compact,
 * its values from A in the strip above it rather than again in the card.
 */
/** An ACMI flag's value at a row (Visible, Disabled); NaN where the recording does not say. */
function flagAt(d: Dataset, name: string, row: number): number {
  const a = d.attrs.find((x) => x.kind === 'number' && x.name === name);
  return a ? cell(a, row) : NaN;
}

/** A person's last row at or before `time`; -1 for none. */
function rowAt(d: Dataset, person: number, time: number): number {
  if (person < 0 || !d.time || !d.attrs.some((x) => x.name === 'Visible' || x.name === 'Disabled')) return -1;
  const idx = personRows(d);
  if (!idx) return -1;
  let lo = idx.start[person];
  let hi = idx.start[person + 1];
  if (hi <= lo || d.time[idx.rows[lo]] > time) return -1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (d.time[idx.rows[mid]] <= time) lo = mid;
    else hi = mid;
  }
  return idx.rows[lo];
}

function UnitCardView({ unitKey, second }: { unitKey: string; second: boolean }) {
  const engine = useEngine();
  const dataset = useStore((s) => s.dataset);
  const mode = useStore((s) => s.mode);
  const followUnit = useReplayStore((s) => s.followUnit);
  const target = useReplayStore((s) => s.target);
  const [config, setConfig] = useState(false);
  const [raw, setRaw] = useState(false);
  const damageLog = useDamageLog();
  const damageOpen = useDamageUi((s) => s.unit === unitKey);
  const volleyLog = useVolleyLog();
  const salvoOpen = useSalvoUi((s) => s.unit === unitKey);
  const body = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLSpanElement>(null);
  const rawBody = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLDivElement>(null);
  const burning = useRef<HTMLDivElement>(null);
  const parts = useRef<HTMLDivElement>(null);
  const killed = useRef<HTMLDivElement>(null);
  const own = useMe((s) => meIn(s, meGame(dataset)));
  const burningScratch = useRef<BurningOn>({ fires: [], floods: [] });
  useLang();
  const index = useSoon(unitsSteps, dataset ? rowsOf(dataset) : null) ?? null;
  const unit = index?.byKey.get(unitKey) ?? null;
  const fields = useMemo(() => (dataset ? datasetFields(dataset) : []), [dataset]);
  const following = !!unit && followUnit === unit.key;
  // The look-at list, renewed now and then for the weapons that fly.
  const now = usePlayhead(1000);
  // How the person holds themselves, said in the status line while not standing: the columns the figures move by.
  const postures = useMemo(() => (dataset ? postureColumns(dataset) : null), [dataset]);
  const on = !!engine && !!dataset && !!unit && mode === 'team';
  // Air, ground, sea or on foot, by the life on show: a player who swaps a tank for an aircraft gets the aircraft's card.
  const domain: Domain = dataset && unit ? domainAt(dataset, personAt(unit, now), now) : 'air';
  const cardFields = useReplayStore((s) => s[CARD_KEY[domain]]);
  // The new layout: the values are the folded part "Right now", its header saying the two main ones (DELTA4.md, 4).
  const docks = useShell((s) => s.layout === 'docks');
  const nowOpen = useShell((s) => s.more.rightNow ?? false);
  const folded = docks && !second && !nowOpen;

  useAnimationFrame(() => {
    if (!engine || !dataset || !unit || (!body.current && !head.current)) return;
    const r = useReplayStore.getState();
    const now = engine.live.playhead;
    const tr = liveTrackOf(engine, unit, now);
    const k = unitsPerMetre(dataset);
    const refTr = !second && r.follow !== null && r.followUnit !== unit.key ? engine.trackOf(r.follow) : undefined;
    let html = '';
    let headText = '';
    if (tr) {
      const dom = domainAt(dataset, tr.person, now);
      const prefs = unitPrefs();
      const c = {
        d: dataset,
        unit,
        person: tr.person,
        time: now,
        session: useStore.getState().team.session,
        // A ship's speed in knots, as at sea.
        units: dom === 'sea' ? { ...prefs, speed: 'kt' as const } : prefs,
        pos: tr,
        k,
        ref: refTr ? { person: refTr.person, pos: refTr } : null,
        groundAt: groundProbe(engine, dataset),
      };
      if (head.current) headText = headValues(dom, fields, (f) => ((v) => (v && f === 'health' ? `${fieldName(f)} ${v}` : v))(fieldText(c, f, (i) => teamName(dataset, i)))).join(' · ');
      // Folded, the values are not worked out at all: only the header's two.
      if (body.current) for (const f of inFieldOrder(r[CARD_KEY[dom]])) {
        // Only what this data can have: no row of dashes for a recording without fuel, no Mach number for a tank.
        if (f === 'name' || !fields.includes(f) || wrongForDomain(f, dom)) continue;
        // Range, bearing and aspect are from the followed unit: nothing to say without one.
        if (!c.ref && isRelative(f)) continue;
        const v = fieldText(c, f, (i) => teamName(dataset, i));
        // Who it is says nothing when empty; a flight value says it has none now.
        if (!v && (isVehicleField(f) || f === 'health' || f === 'vehicle' || f === 'team' || f === 'kind' || f === 'stance' || f === 'weapon' || f === 'state' || f === 'side')) continue;
        html += `<span>${esc(fieldName(f))}</span><b>${v ? esc(v) : '—'}</b>`;
      }
    }
    if (body.current && body.current.innerHTML !== html) body.current.innerHTML = html;
    if (head.current && head.current.textContent !== headText) head.current.textContent = headText;
    // Every column the recording has at this row, as Tacview's raw telemetry: what no field reads too.
    if (rawBody.current) {
      // A lean overlay keeps no rows: the unit's own, read from its file when first asked for.
      const rows = tr && raw && tr.row >= 0 ? (leanRawRows(dataset, tr.person, now) ?? rawRows(dataset, tr.row)) : [];
      const rawHtml = rows.map(([k, v]) => `<span>${esc(k)}</span><b>${esc(v)}</b>`).join('');
      if (rawBody.current.innerHTML !== rawHtml) rawBody.current.innerHTML = rawHtml;
    }
    if (status.current) {
      // Tacview's Visible 0 and Disabled 1 at the unit's row now: hidden or out of combat, not destroyed.
      const at = tr ? tr.row : rowAt(dataset, personAt(unit, now), now);
      // Who sits in a vehicle does not stand, crouch or lie: the lines below say what they sit in.
      const ride = tr ? rideAt(ridersSoon(dataset), tr.person, now, useStore.getState().team.session) : null;
      const rides = !!ride;
      const guessed = !!tr && !rides && stanceAssumed(dataset, tr.person, at);
      const s =
        at >= 0 && flagAt(dataset, 'Visible', at) < 0.5
          ? t('replay.card.hidden')
          : at >= 0 && flagAt(dataset, 'Disabled', at) >= 0.5
            ? t('replay.card.disabled')
            : ride
              ? ride.seat
                ? ''
                : t('docks.stance.sitsAssumed')
              : tr
                ? ((sign) => (sign ? t(`docks.stance.${sign}`) : guessed ? t('docks.stance.assumed') : ''))(postureSign(postures, at))
                : t(now < tracksShown(unit).spans[0][0] ? 'replay.card.notYet' : 'replay.card.gone');
      // A place the replay does not hold is said to be one before anything else of it.
      const rows = tr ? workedOutRows(dataset) : null;
      const about = !!rows && workedOutAt(dataset, rows, tr!.person, now, matchOfRow(dataset, tr!.row));
      const words = about ? [t('replay.workedOut.card'), s].filter(Boolean).join(' · ') : s;
      if (status.current.textContent !== words) status.current.textContent = words;
      status.current.classList.toggle('uc-guess', about || (guessed && s === t('docks.stance.assumed')) || (rides && s === t('docks.stance.sitsAssumed')));
    }
    if (burning.current) {
      // Its fires and floods now, each on its part: never counted as hits (`data/fires.ts`).
      const p = tr ? tr.person : personAt(unit, now);
      const s = p >= 0 ? burningText(burningOn(firesSoon(dataset), p, now, burningScratch.current, tr ? matchOfRow(dataset, tr.row) : matchOfSession(dataset, useStore.getState().team.session))) : '';
      if (burning.current.textContent !== s) burning.current.textContent = s;
    }
    if (parts.current) {
      // The parts and crew knocked out now, whether it can drive and shoot, and what has just come back.
      const over = tr ? deathsSoon(dataset) : null;
      const s = damageLog && tr && !(over && deadAt(over, tr.person, now, matchOfRow(dataset, tr.row))) ? partsText(damageLog, tr.person, now) : '';
      if (parts.current.textContent !== s) parts.current.textContent = s;
    }
    if (killed.current) {
      // From its death until it is back: what killed it, as far as the file says.
      const p = personAt(unit, now);
      const deaths = damageLog && index ? deathsSoon(dataset) : null;
      const s =
        damageLog && index && deaths && deadAt(deaths, p, now, matchOfSession(dataset, useStore.getState().team.session))
          ? killedText(killedBy(damageLog, dataset, p, now), !!own && own === unit.name, (q, raw, vehicle) => {
              const u = q >= 0 ? index.units[index.personUnit[q]] : undefined;
              return whoText(u?.name || raw, u ? vehicleNow(dataset, u, q, now) : vehicle);
            })
          : '';
      if (killed.current.textContent !== s) killed.current.textContent = s;
    }
  }, on);

  if (!on || !unit || !dataset || !index) return null;
  const color = unit.team >= 0 ? rgbToCss(teamBaseColor(unit.team)) : '#9aa3ad';
  // A vehicle's own track is no player, though the file says of nobody in it that they are not one (Arma Reforger).
  const isVehicle = ((p, riders) => !!riders && !riders.byRider.has(p) && !!vehicleKey(riders, p, -1))(personAt(unit, now), ridersSoon(dataset));
  const r = useReplayStore.getState;
  const playhead = () => engine?.live.playhead ?? 0;
  return (
    <div className={`unit-card${second ? ' uc-second' : ''}`}>
      <div className="uc-head">
        <span className="swatch" style={{ background: color }} />
        {second && (
          <span className="uc-role" title={t('replay.lookAt.bTitle')}>
            {t('replay.lookAt.b')}
          </span>
        )}
        <b>{unit.name}</b>
        <span className="uc-actions">
          {second ? (
            <button className="small" onClick={() => r().swapTarget()} title={t('replay.target.swapTitle')}>
              {t('replay.target.swap')}
            </button>
          ) : (
            <button
              className={`small${following ? ' on' : ''}`}
              onClick={() => {
                if (following) r().stopFollow();
                else selectAndFollow(unit, personAt(unit, playhead()));
              }}
              title={following ? t('replay.card.stopTitle') : t('replay.card.followTitle')}
            >
              {following ? t('replay.card.following') : t('replay.card.follow')}
            </button>
          )}
          {!second && unit.kind === 'player' && !isVehicle && <MeButton name={unit.name} game={meGame(dataset)} />}
          {!second && (
            <button className={`small uc-dmg${damageOpen ? ' on' : ''}`} onClick={() => useDamageUi.getState().open(unit.key)} title={t('damage.openTitle')}>
              {t('damage.open')}
              {((n) => (n ? <em>{n}</em> : null))(damageCountOf(damageLog, unit))}
            </button>
          )}
          {!second && !!volleyCountOf(volleyLog, unit) && (
            <button className={`small uc-dmg${salvoOpen ? ' on' : ''}`} onClick={() => useSalvoUi.getState().open(unit.key)} title={t('salvo.openTitle')}>
              {t('salvo.open')}
              <em>{volleyCountOf(volleyLog, unit)}</em>
            </button>
          )}
          <NoteBadge anchor={`unit:${unit.key}`} />
          <button className="small" onClick={() => noteAbout(engine, unitAnchorOf(unit.key, engine, unit.name)!, '', null)} title={t('notes.noteOnUnitTitle')}>
            {t('notes.noteShort')}
          </button>
          {/* "Raw" is a workshop word: behind More in the new layout (DESIGN.md RA-6). */}
          {docks ? (
            <button className={`small${raw ? ' on' : ''}`} aria-expanded={raw} onClick={() => setRaw(!raw)} title={t('replay.card.rawTitle')} data-testid="card-more">
              {t(raw ? 'shell.more.less' : 'shell.more.more')}
            </button>
          ) : (
            <button className={`small${raw ? ' on' : ''}`} onClick={() => setRaw(!raw)} title={t('replay.card.rawTitle')}>
              {t('replay.card.raw')}
            </button>
          )}
          {!second && !docks && (
            <button className={`small${config ? ' on' : ''}`} onClick={() => setConfig(!config)} title={t('replay.card.fieldsTitle')}>
              ⚙
            </button>
          )}
          <button
            className="link"
            onClick={() => (second ? clearLook() : r().closeCard(unit.key))}
            title={second ? t('replay.lookAt.clearTitle') : t('replay.card.close')}
          >
            ×
          </button>
        </span>
      </div>
      <div className="uc-sub">
        {[vehicleNow(dataset, unit, personAt(unit, now), now), unit.team >= 0 ? teamName(dataset, unit.team) : '', t(`replay.kind.${isVehicle ? 'vehicle' : unit.kind}`)].filter(Boolean).join(' · ')}
      </div>
      {following && !second && (
        <label className="uc-look" title={t('replay.lookAt.pickTitle')}>
          <span>{t('replay.lookAt.pick')}</span>
          <select
            value={target ?? ''}
            onChange={(e) => {
              const u = e.target.value ? index.byKey.get(e.target.value) : undefined;
              if (u) lookAtUnit(u, personAt(u, playhead()));
              else clearLook();
            }}
          >
            <option value="">{t('replay.target.none')}</option>
            {lookTargets(index, followUnit, now).map((u) => (
              <option key={u.key} value={u.key}>
                {u.name}
                {((v) => (v && !u.name.startsWith(v) ? ` · ${v}` : ''))(vehicleOf(u, personAt(u, playhead())))}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="uc-status" ref={status} />
      <Aboard dataset={dataset} index={index} unit={unit} />
      <div className="uc-burning" ref={burning} />
      <div className="uc-parts" ref={parts} />
      <div className="uc-killed" ref={killed} data-testid="card-killed" />
      <UnitInfluences {...influenceUnit(dataset, unit, now, useStore.getState().team.session)} now={now} />
      {docks && !second && (
        <button type="button" className="uc-now" aria-expanded={nowOpen} data-usage="card:rightNow" data-testid="card-right-now" onClick={() => useShell.getState().setMore('rightNow', !nowOpen)}>
          <span className="uc-now-arrow" aria-hidden="true">{nowOpen ? '▾' : '▸'}</span>
          <span>{t('docks.card.rightNow')}</span>
          <span className="uc-now-values" ref={head} />
        </button>
      )}
      {!folded && <div className="uc-grid" ref={body} />}
      {docks && !second && nowOpen && (
        <button type="button" className={`small link uc-choose${config ? ' on' : ''}`} data-usage="card:values" onClick={() => setConfig(!config)}>
          {t('docks.card.choose')}
        </button>
      )}
      {raw && <div className="uc-grid uc-raw" ref={rawBody} />}
      {config && !folded && (
        <FieldPicker
          available={fields.filter((f) => f !== 'name' && !wrongForDomain(f, domain))}
          chosen={cardFields}
          onChange={(next) => useReplayStore.getState().patchSaved({ [CARD_KEY[domain]]: inFieldOrder(next) })}
        />
      )}
    </div>
  );
}

/**
 * The values between A and B, between their cards: range, bearing, aspect,
 * closure, the height between them and the line-of-sight rate, every frame.
 */
function PairStrip({ a, b }: { a: string; b: string }) {
  const engine = useEngine();
  const dataset = useStore((s) => s.dataset);
  const mode = useStore((s) => s.mode);
  const body = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLSpanElement>(null);
  useLang();
  const index = useSoon(unitsSteps, dataset ? rowsOf(dataset) : null) ?? null;
  const fields = useMemo(() => (dataset ? datasetFields(dataset) : []), [dataset]);
  const ua = index?.byKey.get(a) ?? null;
  const ub = index?.byKey.get(b) ?? null;
  const on = !!engine && !!dataset && !!ua && !!ub && mode === 'team';

  useAnimationFrame(() => {
    if (!engine || !dataset || !ua || !ub || !body.current) return;
    const now = engine.live.playhead;
    const ta = liveTrackOf(engine, ua, now);
    const tb = liveTrackOf(engine, ub, now);
    const c =
      ta && tb
        ? {
            d: dataset,
            unit: ub,
            person: tb.person,
            time: now,
            session: useStore.getState().team.session,
            units: unitPrefs(),
            pos: tb,
            k: unitsPerMetre(dataset),
            ref: { person: ta.person, pos: ta },
          }
        : null;
    let html = '';
    for (const f of RELATIVE_FIELDS) {
      if (!fields.includes(f)) continue;
      const v = c ? fieldText(c, f, (i) => teamName(dataset, i)) : '';
      html += `<span title="${esc(fieldName(f))}">${esc(fieldShort(f))}</span><b>${v ? esc(v) : '—'}</b>`;
    }
    if (body.current.innerHTML !== html) body.current.innerHTML = html;
    if (status.current) {
      // B lost: the camera still looks where it was for a moment, then follows A alone.
      const s = ta && !tb ? t('replay.lookAt.lost') : '';
      if (status.current.textContent !== s) status.current.textContent = s;
    }
  }, on);

  if (!on || !ua || !ub) return null;
  return (
    <div className="pair-strip" title={t('replay.lookAt.stripTitle')}>
      <div className="ps-head">
        <b>{ua.name}</b>
        <span className="ps-arrow">→</span>
        <b>{ub.name}</b>
        <span className="ps-status" ref={status} />
      </div>
      <div className="ps-grid" ref={body} />
    </div>
  );
}

/** A row's every column as name and text: categories by their label, numbers as recorded. */
export function rawRows(d: Dataset, row: number): [string, string][] {
  const out: [string, string][] = [];
  for (const a of d.attrs) {
    let v: string;
    if (a.kind === 'category') v = a.categories?.[cell(a, row)] ?? '';
    else {
      const x = cell(a, row);
      v = Number.isFinite(x) ? String(Math.round(x * 1000) / 1000) : '';
    }
    if (v.trim() && a.name !== 'RecordingInfo') out.push([a.name, v.length > 80 ? `${v.slice(0, 79)}…` : v]);
  }
  return out;
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;'));
}

/** "This is me": who "you" are in this game, kept in this browser only (DESIGN.md R3-2); not offered where the file names its recording player. */
export function MeButton({ name, game }: { name: string; game: string }) {
  const me = useMe((s) => meIn(s, game));
  const recorded = useMe((s) => !!s.recorded);
  if (recorded) return me === name ? <span className="uc-me">{t('replay.me.you')}</span> : null;
  const on = me === name;
  return (
    <button
      type="button"
      className={`small${on ? ' on' : ''}`}
      aria-pressed={on}
      title={t(on ? 'replay.me.notMeTitle' : 'replay.me.isMeTitle')}
      data-usage="card:me"
      data-testid="card-me"
      onClick={() => useMe.getState().setMine(game, on ? null : name)}
    >
      {on ? t('replay.me.you') : t('replay.me.isMe')}
    </button>
  );
}
