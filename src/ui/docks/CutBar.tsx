/**
 * The cut bar at the view's left edge: the height of the map as a ruler with its storeys, the band that is cut to,
 * and what the cut takes. Everything on it is one action (work/ui-rework SLICE.md); its keys are in `cutKeys.ts`,
 * what they do in `cut.ts`. React draws it when the cut or the place changes; the dots, the button at a hidden
 * player and the counts are written each frame straight to the page, or not at all when they are as they were.
 */

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { cutDrawFor, cutKey, insideCut } from '../../cut/draw';
import { countBetween, heightSteps } from '../../cut/heights';
import { anyCut } from '../../cut/side';
import { deadAt, deathsSoon } from '../../data/deaths';
import { matchOfRow } from '../../data/matchRows';
import { bandOf, storeysOfBand, toBand, type Band } from '../../cut/moves';
import { bars, placeOf, type CutPlace } from '../../cut/place';
import { underFlags, underOf, underSteps } from '../../cut/under';
import { storeyAt } from '../../cut/storeys';
import { int, num, t, useLang } from '../../i18n';
import { runSliced } from '../../render/inspector';
import { useInspectStore } from '../../state/inspectStore';
import { useRaceStore } from '../../state/raceStore';
import { useReplayStore } from '../../state/replayStore';
import { useStore } from '../../state/store';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { unitsPerMetre } from '../replay/replayData';
import { rowAtTime } from '../replay/kindFields';
import { personAt, unitsReady } from '../replay/units';
import { Icon } from '../shell/Icon';
import { browserLayoutMap, layoutFromLanguage, printed } from '../shell/keyboardLayout';
import { clearCut, cutToHeight, cutToSpot, cutToStoreys, cutUnder, cutWords, drag, eyeLevel, following, followLook, putBand, setCutEngine, setTakes, slabDeep, spots, storeyName, toggleBox, toggleCut, toggleFollowFloor, toggleSide, useCut, type Spot } from './cut';
import { cutWheel, installCutKeys } from './cutKeys';
import { CutAside } from './CutAside';
import { cutAtRest, cutMoreShown } from './cutRest';
import { useEyeLevel } from './eyeLevel';
import { hasBuildings, isModel, nextWalls, wallsOf, wallsPatch } from './walls';
import './cut.css';

const TABS = new Set(['heat', 'match', 'plan']);
/** Bars of data on the ruler. */
const BARS = 32;
/** How often what stands in the cut is counted, ms. */
const COUNT_MS = 250;
/** The drawn rows are counted by height anew at most this often, and only while time stands still, ms. */
const DRAWN_MS = 400;
/** The caption is one short line this long after the last change of the cut, ms; the pointer on the bar opens it. */
const BRIEF_MS = 4000;

/** What the user's key left of 1 prints: ` or ^ or ². */
function useCutCap(): string {
  const [cap, setCap] = useState(() => printed('Backquote', layoutFromLanguage(navigator.language ?? 'en'), null) ?? '`');
  useEffect(() => {
    let live = true;
    void browserLayoutMap().then((m) => live && m && setCap(printed('Backquote', layoutFromLanguage(navigator.language ?? 'en'), m) ?? '`'));
    return () => void (live = false);
  }, []);
  return cap;
}

export function CutBar() {
  useLang();
  const tab = useRaceStore((s) => s.tab);
  const dataset = useStore((s) => s.dataset);
  const level = useStore((s) => s.level);
  const place = useCut((s) => s.place);
  useEffect(() => installCutKeys(), []);
  // Worked out once a data set, not in the frame it arrives in.
  useEffect(() => {
    let live = true;
    const id = window.setTimeout(() => live && useCut.setState({ place: placeOf(dataset, level, dataset ? unitsPerMetre(dataset) : 1), drawn: null, units: null }), 0);
    return () => {
      live = false;
      window.clearTimeout(id);
      // Nothing of a data set is kept past it.
      useCut.setState({ place: null, under: null, drawn: null, units: null });
      spots.list = [];
    };
  }, [dataset, level]);
  const engine = useEngine();
  const under = useCut((s) => s.under);
  const wanted = useStore((s) => s.slice.enabled && !!s.slice.under);
  // Whether anything lies under the ground: looked at once the level and the data are there.
  useEffect(() => {
    // A streamed landscape of a whole country has no tunnels of its own.
    if (!dataset || level?.kind !== 'model' || level.stream) return;
    let live = true;
    void runSliced(underSteps(dataset, level, unitsPerMetre(dataset)), () => !live, undefined, 5, true).then((u) => live && u && useCut.setState({ under: u }));
    return () => void (live = false);
  }, [dataset, level]);
  // The rows' flags, the first time it is asked for: from then on it is one filter more.
  useEffect(() => {
    if (!wanted || !under || under.flags || !dataset) return;
    let live = true;
    void runSliced(underFlags(dataset, under), () => !live, undefined, 8).then((f) => live && f && engine?.invalidate(2));
    return () => void (live = false);
  }, [wanted, under, dataset, engine]);
  // Standing on open ground there is no storey to go to.
  if (!TABS.has(tab) || !place) return null;
  return <Bar place={place} />;
}

/** Metres for the narrow bar. */
const short = (v: number) => num(v, Math.abs(v) < 10 ? 1 : 0);

const same = (a: Spot[], b: Spot[]) => a.length === b.length && a.every((x, i) => x.kind === b[i].kind && x.y === b[i].y && x.name === b[i].name && x.under === b[i].under);

function Bar({ place }: { place: CutPlace }) {
  const engine = useEngine();
  const slice = useStore((s) => s.slice);
  const cut = useCut();
  const cap = useCutCap();
  const ruler = useRef<HTMLDivElement>(null);
  const dots = useRef<Partial<Record<Spot['kind'], HTMLButtonElement | null>>>({});
  const pill = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const band = bandOf(slice);
  const at = storeysOfBand(place, band);
  const on = anyCut(slice);
  const span = place.maxY - place.minY;
  const share = (y: number) => Math.max(0, Math.min(1, (y - place.minY) / span));
  const heights = cut.drawn ?? place.heights;
  const hist = useMemo(() => (heights ? bars(place, heights, BARS) : []), [place, heights]);
  const follow = following(cut);

  const eye = useEyeLevel((s) => !!s.from);
  const [stood, setStood] = useState(-1);
  useEffect(() => {
    eyeLevel(eye);
    return () => {
      if (eye) eyeLevel(false);
    };
  }, [eye]);
  useEffect(() => {
    setCutEngine(engine);
    return () => setCutEngine(null);
  }, [engine]);

  useCounts();

  const [brief, setBrief] = useState(false);
  // R3-1: Side, Box and the walls stand behind one "More" row until opened (for this bar's life) or in use.
  const [moreOpen, setMoreOpen] = useState(false);
  const wallsOff = useStore((s) => isModel(s.level) && wallsOf(s.level) !== 'solid');
  const more = cutMoreShown({ open: moreOpen, side: !!slice.side, box: !!slice.box || !!cut.boxing, walls: wallsOff });
  // Once shown (one of them was in use), the row stays: switching Side off must not take the row from under the pointer.
  useEffect(() => {
    if (more && !moreOpen) setMoreOpen(true);
  }, [more, moreOpen]);
  useEffect(() => {
    setBrief(false);
    const id = window.setTimeout(() => setBrief(true), BRIEF_MS);
    return () => window.clearTimeout(id);
  }, [slice, cut.followed, cut.fell]);

  useAnimationFrame(() => {
    if (!engine) return;
    if (eye) {
      const k = storeyAt(place.storeys, engine.cameraPose().position.y);
      if (k !== stood) setStood(k);
    }
    const r = useReplayStore.getState();
    const d = useStore.getState().dataset;
    const index = d && unitsReady(d);
    const find = (person: number) => engine.trackOf(person);
    const nameOf = (person: number) => index?.units[index.personUnit[person]]?.name ?? '';
    const list: Spot[] = [];
    const f = r.follow !== null ? find(r.follow) : undefined;
    const below = useCut.getState().under;
    const isBelow = (x: { x: number; y: number; z: number }) => !!below?.at(x.x, x.y, x.z);
    const deaths = d && r.follow !== null ? deathsSoon(d) : null;
    const row = f && place.outside && d ? rowAtTime(d, f.person, engine.live.playhead, matchOfRow(d, f.row)) : -1;
    const out = row >= 0 && place.outside!(row);
    dots.current.followed?.classList.toggle('outside', out);
    followLook(r.follow, r.follow !== null ? nameOf(r.follow) : null, f ? f.y : null, engine.live.playhead, !!f && isBelow(f), !!deaths && deadAt(deaths, r.follow!, engine.live.playhead, f && d ? matchOfRow(d, f.row) : undefined), out);
    if (f) list.push({ kind: 'followed', y: f.y, name: nameOf(f.person), under: isBelow(f) });
    const u = r.selected ? index?.byKey.get(r.selected) : undefined;
    const sel = u ? find(personAt(u, engine.live.playhead)) : undefined;
    if (sel && sel !== f) list.push({ kind: 'selected', y: sel.y, name: u!.name, under: isBelow(sel) });
    const p = useInspectStore.getState().pick;
    if (p?.point && p.kind !== 'pending') list.push({ kind: 'spot', y: p.point.y, name: t('docks.cut.spot'), under: isBelow(p.point) });
    if (!same(spots.list, list)) {
      spots.list = list;
      for (const kind of ['followed', 'selected', 'spot'] as const) {
        const el = dots.current[kind];
        if (!el) continue;
        const s = list.find((x) => x.kind === kind);
        el.hidden = !s;
        if (!s) continue;
        el.style.bottom = `${(share(s.y) * 100).toFixed(1)}%`;
        const title = t('docks.cut.dot', { name: s.name });
        if (el.title !== title) el.title = title;
      }
    }
    // The one selected, somewhere the cut has taken away: a way to there, where they are.
    const b = pill.current;
    if (!b) return;
    const s = useStore.getState().slice;
    const data = engine.cutDrawn?.data ?? null;
    const gone = sel && ((s.enabled && data && !insideCut(data, sel.x, sel.y, sel.z)) || (s.enabled && s.clipHeat && !!s.under && !isBelow(sel)) || (!s.under && !place.storeys.length && isBelow(sel)));
    const q = gone ? engine.toScreen(sel.x, sel.y, sel.z) : null;
    b.hidden = !q;
    if (!q) return;
    b.style.transform = `translate(${Math.round(q[0])}px, ${Math.round(q[1])}px)`;
    const k = storeyAt(place.storeys, sel!.y);
    const text = k < 0 && isBelow(sel!) ? t('docks.cut.to', { storey: t('docks.cut.under') }) : k >= 0 ? t('docks.cut.to', { storey: storeyName(place.storeys[k], k) }) : t('docks.cut.toHere');
    const label = b.querySelector('.to')!;
    if (label.textContent !== text) label.textContent = text;
    const who = b.querySelector('.who')!;
    if (who.textContent !== u!.name) who.textContent = u!.name;
  });

  /** The wheel over the bar is the bar's, as over any slider. */
  useEffect(() => {
    const el = root.current!;
    const wheel = (ev: WheelEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      cutWheel(ev);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);

  const heightAt = (clientY: number) => {
    const r = ruler.current!.getBoundingClientRect();
    return place.minY + (1 - (clientY - r.top) / r.height) * span;
  };
  /** A drag on the ruler: the whole band, an edge, or a new band drawn on the empty part. */
  const grab = (part: 'lo' | 'hi' | 'all' | 'new') => (ev: ReactPointerEvent) => {
    if (ev.button !== 0) return;
    ev.stopPropagation();
    ev.preventDefault();
    const y0 = heightAt(ev.clientY);
    const y1 = ev.clientY;
    const from: Band = band ?? { lo: place.minY, hi: place.maxY };
    const shown: Band = { lo: Math.max(from.lo, place.minY), hi: Math.min(from.hi, place.maxY) };
    let moved = false;
    const el = ruler.current!;
    el.setPointerCapture(ev.pointerId);
    const move = (e: PointerEvent) => {
      if (!moved && Math.abs(e.clientY - y1) < 3) return;
      if (!moved) setDragging(true);
      moved = true;
      const y = heightAt(e.clientY);
      if (part === 'new') putBand(toBand({ lo: Math.max(place.minY, Math.min(y0, y)), hi: Math.min(place.maxY, Math.max(y0, y) + 0.2 * place.unitsPerMetre) }));
      else drag(shown, part, y - y0);
    };
    const end = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      setDragging(false);
      if (!moved && part === 'new') cutToHeight(y0);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  };

  const map = slice.clipLevel ?? true;
  const lo = band ? share(band.lo) : 0;
  const hi = band ? share(band.hi) : 1;
  const out = follow && cut.outside && !on;
  const words = on ? cutWords(place, slice) : null;
  // Told by height alone, a storey followed is a guess, and says so.
  const guess = follow && !!at && place.storeys[at[0]].guessed;
  const m = place.unitsPerMetre;
  // Not in use, the bar is only its ruler, so units and their names at the view's left edge stay in sight; the pointer or the keyboard opens it.
  const rest = cutAtRest({ on, outside: !!out, follow: !!follow, dragging, held: !!cut.held, exact: !!cut.exact, boxing: !!cut.boxing, side: !!slice.side, box: !!slice.box });
  return (
    <>
      {/* A click leaves the keyboard where it was, with the view: a focused storey button would keep a frame round a storey that is no longer the one cut to. */}
      <div onMouseDown={(e) => !(e.target as Element).closest('input, label') && e.preventDefault()} ref={root} className={`cut-bar${eye ? ' eye' : ''}${on ? ' on' : ''}${dragging ? ' dragging' : ''}${cut.held ? ' held' : ''}${rest ? ' rest' : ''}${place.storeys.length ? '' : ' flat'}`} role="group" aria-label={t('docks.cut.title')} data-testid="cut-bar">
        <div className="cut-head">
          <span title={t('docks.cut.keys', { key: cap })}>
            <Icon name="layers" size={15} className="cut-icon" />
            {t('docks.cut.title')}
          </span>
          <button type="button" className={on ? '' : 'on'} aria-pressed={!on} title={`${t(on ? 'docks.cut.allTitle' : 'docks.cut.backTitle')} (${cap})`} data-usage="cut:all" data-testid="cut-all" onClick={toggleCut}>
            {t('docks.cut.all')}
          </button>
        </div>
        <div className="cut-ruler" ref={ruler} onPointerDown={grab('new')} onDoubleClick={clearCut}>
          {place.storeys.map((s, k) => {
            const from = k === 0 ? 0 : share(s.floor);
            const to = Number.isFinite(s.top) ? share(s.top) : 1;
            const name = storeyName(s, k);
            const lit = eye ? k === stood : at && k >= at[0] && k <= at[1];
            return (
              <button
                key={k}
                type="button"
                className={`cut-storey${lit ? ' on' : ''}${s.guessed ? ' guessed' : ''}`}
                aria-pressed={!!lit}
                style={{ bottom: `${from * 100}%`, height: `${(to - from) * 100}%` }}
                title={`${name} · ${t('docks.cut.metres', { from: num(Math.max(place.minY, s.floor) / m, 1), to: num(Math.min(place.maxY, s.top) / m, 1) })}${s.guessed ? `\n${t('docks.cut.guessed')}` : ''}`}
                data-usage="cut:storey"
                data-testid={`cut-storey-${k}`}
                onPointerDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onClick={() => cutToStoreys(k)}
              >
                <span className="short">{s.short}</span>
                <span className="long">{name}</span>
              </button>
            );
          })}
          <div className="cut-rail" />
          <div className={`cut-band${slice.enabled ? '' : ' off'}`} style={{ bottom: `${lo * 100}%`, height: `${(hi - lo) * 100}%` }} title={t('docks.cut.bandTitle')} onPointerDown={slice.enabled ? grab('all') : undefined} data-testid="cut-band">
            <i className="cut-edge hi" onPointerDown={grab('hi')} title={t('docks.cut.edgeTitle')} data-testid="cut-edge-hi" />
            <i className="cut-edge lo" onPointerDown={grab('lo')} title={t('docks.cut.edgeTitle')} data-testid="cut-edge-lo" />
          </div>
          <div className="cut-data" aria-hidden="true">
            {hist.map((v, k) => (
              <i key={k} className={(k + 0.5) / BARS >= lo && (k + 0.5) / BARS <= hi ? 'in' : ''} style={{ width: `${Math.round(v * 100)}%` }} />
            ))}
          </div>
          {(['followed', 'selected', 'spot'] as const).map((kind) => (
            <button key={kind} type="button" hidden ref={(el) => void (dots.current[kind] = el)} className={`cut-dot ${kind}`} aria-label={t('docks.cut.toHere')} data-usage="cut:dot" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onClick={() => cutToSpot(kind)} />
          ))}
          {out && (
            <div className="cut-tag" style={{ bottom: '50%' }} data-testid="cut-outside">
              <p>
                <Icon name="follow" size={12} /> {t('docks.cut.isOutside', { name: cut.followed ?? '' })}
              </p>
            </div>
          )}
          {words && (
            <div className={`cut-tag${brief ? ' brief' : ''}`} style={{ bottom: `${((lo + hi) / 2) * 100}%` }} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} data-testid="cut-tag">
              <div>
                <p>
                  <b>{words.name}</b>
                  {words.metres && <span>{words.metres}</span>}
                  {guess && <span title={t('docks.cut.guessed')}>{t('docks.cut.guess')}</span>}
                  {follow && (
                    <em>
                      <Icon name="follow" size={12} /> {t(cut.fell ? 'docks.cut.fell' : 'docks.cut.followsName', { name: cut.followed ?? '' })}
                    </em>
                  )}
                </p>
                <Counted band={band} />
              </div>
              <button type="button" aria-label={t('docks.cut.allTitle')} title={`${t('docks.cut.allTitle')} (${cap})`} data-usage="cut:close" data-testid="cut-close" onClick={clearCut}>
                <Icon name="close" size={12} />
              </button>
            </div>
          )}
        </div>
        {cut.under && (
          <button type="button" className={`cut-under${slice.enabled && slice.under ? ' on' : ''}`} aria-pressed={slice.enabled && !!slice.under} title={t('docks.cut.underTitle')} data-usage="cut:under" data-testid="cut-under" onClick={() => (slice.enabled && slice.under ? clearCut() : cutUnder())}>
            {t('docks.cut.under')}
          </button>
        )}
        <button type="button" className={`cut-read${cut.exact ? ' on' : ''}`} aria-expanded={cut.exact} title={t('docks.cut.exactTitle')} data-usage="cut:exact" data-testid="cut-exact" onClick={() => useCut.setState({ exact: !cut.exact })}>
          {band ? `${short(Math.max(band.lo, place.minY) / m)} … ${short(Math.min(band.hi, place.maxY) / m)} m` : t('docks.cut.exact')}
        </button>
        <div className="cut-row">
          <button type="button" className={map ? 'on' : ''} aria-pressed={map} title={t('docks.cut.mapTitle')} data-usage="cut:map" data-testid="cut-map" onClick={() => setTakes('map')}>
            {t('docks.cut.map')}
          </button>
          <button type="button" className={slice.clipHeat ? 'on' : ''} aria-pressed={slice.clipHeat} title={t('docks.cut.dataTitle')} data-usage="cut:data" data-testid="cut-data" onClick={() => setTakes('data')}>
            {t('docks.cut.data')}
          </button>
        </div>
        {!eye && !more && (
          <button type="button" className="cut-more" aria-expanded={false} title={t('docks.cut.moreTitle')} data-usage="cut:more" data-testid="cut-more" onClick={() => setMoreOpen(true)}>
            {t('docks.cut.more')}
          </button>
        )}
        {!eye && more && (
          <div className="cut-row">
            <button type="button" className={slice.side ? 'on' : ''} aria-pressed={!!slice.side} title={`${t('docks.cut.sideTitle')} (\\)`} data-usage="cut:side" data-testid="cut-side" onClick={toggleSide}>
              {t('docks.cut.side')}
            </button>
            <button type="button" className={slice.box || cut.boxing ? 'on' : ''} aria-pressed={!!slice.box || cut.boxing} title={t('docks.cut.boxTitle')} data-usage="cut:box" data-testid="cut-box" onClick={toggleBox}>
              {t('docks.cut.box')}
            </button>
          </div>
        )}
        {cut.followed !== null && (place.storeys.length > 0 || cut.under) && (
          <button type="button" className={`cut-follow${follow ? ' on' : ''}`} aria-pressed={follow} title={`${t('docks.cut.followTitle')} (Ctrl+${cap})`} data-usage="cut:follow" data-testid="cut-follow" onClick={toggleFollowFloor}>
            <Icon name="follow" size={13} />
            <span>{t('docks.cut.follow')}</span>
          </button>
        )}
        {(eye || more) && <WallsButton />}
        {cut.exact && <Exact place={place} band={band} />}
      </div>
      {!eye && <CutAside place={place} />}
      <button ref={pill} type="button" hidden className="cut-to" data-usage="cut:toHidden" data-testid="cut-to" onClick={() => cutToSpot('selected')}>
        <i />
        <span>
          <b className="who" /> <span className="to" /> <kbd>⇧{cap}</kbd>
        </span>
      </button>
    </>
  );
}

/** How many are in the cut and outside it: the moments the heat draws, or the players there now. */
function Counted({ band }: { band: Band | null }) {
  const slice = useStore((s) => s.slice);
  const drawn = useCut((s) => s.drawn);
  const units = useCut((s) => s.units);
  if (!slice.clipHeat) return <small>{t('docks.cut.mapOnly')}</small>;
  const whole = slice.clipLevel === false ? ` · ${t('docks.cut.dataOnly')}` : '';
  if (units) return <small data-testid="cut-counts">{t('docks.cut.players', { count: units.inside })}<i>{` · ${t('docks.cut.outside', { n: int(units.outside) })}${whole}`}</i></small>;
  if (drawn && slice.under && drawn.under !== undefined) return <small data-testid="cut-counts">{t('docks.cut.moments', { count: drawn.under })}<i>{` · ${t('docks.cut.outside', { n: int(drawn.total - drawn.under) })}${whole}`}</i></small>;
  if (!drawn || (slice.enabled && !band)) return whole ? <small>{whole.slice(3)}</small> : null;
  const inside = band ? countBetween(drawn, band.lo, band.hi) : drawn.sums[drawn.counts.length];
  return <small data-testid="cut-counts">{t('docks.cut.moments', { count: inside })}<i>{` · ${t('docks.cut.outside', { n: int(drawn.total - inside) })}${whole}`}</i></small>;
}

/** Counts what is drawn now by height, and who stands in the cut: a few times a second, in pieces, off the frames. */
function useCounts(): void {
  const engine = useEngine();
  useEffect(() => {
    if (!engine) return;
    let token = 0;
    let busy = false;
    let key = '';
    let last = 0;
    const id = window.setInterval(() => {
      const s = useStore.getState();
      const d = s.dataset;
      if (s.mode === 'team') {
        const cut = engine.cutDrawn?.data ?? null;
        const index = d && unitsReady(d);
        let units: { inside: number; outside: number } | null = null;
        if (cut && index) {
          // Drawn on the graphics card, only a few have their place here unless asked for.
          engine.askAllTracks();
          const people = (list: typeof engine.liveTracks) => list.filter((x) => index.units[index.personUnit[x.person]]?.kind !== 'weapon').length;
          units = { inside: people(engine.liveTracks), outside: people(engine.cutUnits) };
        }
        const was = useCut.getState().units;
        if (units?.inside !== was?.inside || units?.outside !== was?.outside) useCut.setState({ units });
        return;
      }
      if (useCut.getState().units) useCut.setState({ units: null });
      const now = performance.now();
      if (busy || now - last < DRAWN_MS || !d) return;
      const drawn = engine.rowsDrawn();
      // The cuts from the side are counted with the rows; the height is a sum over them.
      const beside = s.slice.clipHeat && (s.slice.side || s.slice.box) ? cutDrawFor({ ...s.slice, enabled: false }, null)!.data : null;
      const k = drawn ? `${engine.rowsKey()}:${cutKey(beside)}` : '';
      if (k === key) return;
      // Counted while time stands still: a count is of the picture there is, never of one gone by.
      if (s.timeline.playing || !drawn) {
        key = '';
        if (useCut.getState().drawn) useCut.setState({ drawn: null });
        return;
      }
      busy = true;
      const mine = token;
      void runSliced(heightSteps(engine.rowsDrawnOf() ?? d, drawn, unitsPerMetre(d), underOf(d)?.at ?? null, beside), () => mine !== token, undefined, 4, true).then((h) => {
        busy = false;
        last = performance.now();
        if (mine !== token || !h) return;
        key = k;
        useCut.setState({ drawn: h });
      });
    }, COUNT_MS);
    return () => {
      token++;
      window.clearInterval(id);
    };
  }, [engine]);
}

/** The exact heights, and how deep the slab of a side cut is. */
function Exact({ place, band }: { place: CutPlace; band: Band | null }) {
  const side = useStore((s) => s.slice.side);
  const m = place.unitsPerMetre;
  const b = band ?? { lo: place.minY, hi: place.maxY };
  const field = (part: 'lo' | 'hi') => (
    <label>
      <span>{t(part === 'lo' ? 'docks.cut.from' : 'docks.cut.upTo')}</span>
      <input
        type="number"
        step={0.1}
        key={`${part}${b[part]}`}
        defaultValue={(b[part] / m).toFixed(2)}
        data-testid={`cut-${part}`}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        onBlur={(e) => {
          const v = e.currentTarget.valueAsNumber * m;
          if (!Number.isFinite(v) || Math.abs(v - b[part]) < 0.005 * m) return;
          const next = { ...b, [part]: v };
          if (next.hi > next.lo) putBand(toBand(next));
          else e.currentTarget.value = (b[part] / m).toFixed(2);
        }}
      />
      <span>m</span>
    </label>
  );
  return (
    <div className="cut-exact-box" data-testid="cut-exact-box">
      {field('hi')}
      {field('lo')}
      {side && (
        <label>
          <input type="checkbox" checked={!!side.deep} data-testid="cut-slab" onChange={(e) => slabDeep(e.currentTarget.checked ? 5 * m : null)} />
          <span>{t('docks.cut.aSlab')}</span>
          {!!side.deep && (
            <input
              type="number"
              min={0.5}
              step={0.5}
              value={Math.round((side.deep / m) * 100) / 100}
              data-testid="cut-slab-deep"
              onChange={(e) => e.currentTarget.valueAsNumber > 0 && slabDeep(e.currentTarget.valueAsNumber * m)}
            />
          )}
          {!!side.deep && <span>m</span>}
        </label>
      )}
    </div>
  );
}

/** Solid, glass, lines: how much of the map stands in the way. */
function WallsButton() {
  const level = useStore((s) => (isModel(s.level) ? s.level : null));
  if (!level) return null;
  const now = wallsOf(level);
  const what = `docks.walls.${now}${hasBuildings(level) || now === 'lines' ? '' : 'Ground'}`;
  return (
    <button type="button" className={`cut-walls${now === 'solid' ? '' : ' on'}`} aria-pressed={now !== 'solid'} title={t('docks.walls.title')} data-usage="cut:walls" data-testid="cut-walls" onClick={() => useStore.getState().patchLevel(wallsPatch(level, nextWalls(level)))}>
      {t(what)}
    </button>
  );
}
