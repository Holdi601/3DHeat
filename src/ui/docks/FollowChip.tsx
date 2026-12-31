/**
 * Whom the camera follows in Match, and how: a chip at the top right of the
 * view, only while it does. The player before and after in the list's order,
 * the camera on them, the one they are fighting, and letting go. The arrow
 * keys stay the camera's: the players are stepped with Shift and [ or ].
 */

import { useEffect, useState } from 'react';
import { inFrames, type SliceJob } from '../../data/slices';
import { deadAt, deathsSoon } from '../../data/deaths';
import { ANY_MATCH, matchOfSession } from '../../data/matchRows';
import { lang, num, t } from '../../i18n';
import { rgbToCss, teamBaseColor } from '../../render/colors';
import { rowsOf } from '../../state/lineage';
import { FOLLOW_MODES, useReplayStore, type FollowMode } from '../../state/replayStore';
import { useStore } from '../../state/store';
import type { Dataset } from '../../state/types';
import { useEngine } from '../EngineContext';
import { activeExchanges, engagementsOf, type Engagements } from '../replay/engagements';
import { useRowsDataset } from '../replay/hooks';
import { PAIR_MODES } from '../replay/pair';
import { teamName } from '../replay/replayView';
import { orderUnits } from '../replay/unitOrder';
import { personAt, thereAt, unitsInPlaySteps, unitsReady, unitsSteps, type Unit } from '../replay/units';
import { Icon } from '../shell/Icon';
import { toast } from '../shell/kit';
import { bindActions, hit, keyText, runShortcut } from '../shell/shortcuts';
import { typing } from '../viewKeys';
import { useSoon } from '../useSoon';
import { useEyeLevel } from './eyeLevel';
import { usePopover, useShut } from './TimeParts';
import { Check, Slider } from '../controls';
import { SeeThrough } from '../replay/SeeThroughSize';
import { DISTANT, NEEDS_TARGET } from '../replay/ReplayPanel';
import { lookTargets } from '../replay/pair';
import type { UnitIndex } from '../replay/units';

/** Seconds of a fight's start or end within which the two still count as fighting. */
const NEAR_S = 8;


/** The one after (or before) `key` in `list` among those `there`; round at the ends, null for nobody else. */
export function neighbour<U extends { key: string }>(list: readonly U[], key: string | null, dir: 1 | -1, there: (u: U) => boolean): U | null {
  const n = list.length;
  const at = list.findIndex((u) => u.key === key);
  // Not in the list (a hidden team's): from its start, or its end.
  const from = at >= 0 ? at : dir > 0 ? -1 : n;
  for (let i = 1; i <= n; i++) {
    const u = list[(((from + dir * i) % n) + n) % n];
    if (u && u.key !== key && there(u)) return u;
  }
  return null;
}

const follow = (u: Unit, person: number) => useReplayStore.setState({ selected: u.key, follow: person, followUnit: u.key });

/** To the next or previous player of the list: hidden teams, the knocked out and who is not there now are passed over. */
export async function stepPlayer(dir: 1 | -1, playhead: () => number): Promise<void> {
  const s0 = useStore.getState();
  const d = s0.dataset;
  const r = useReplayStore.getState();
  if (!d || r.follow === null) return;
  const f = s0.filters.find((x) => x.kind === 'categories' && /^(match(_?id)?|source file)$/i.test(x.column.trim()));
  const index = await inFrames(unitsSteps(rowsOf(d)), true);
  const play = await inFrames(unitsInPlaySteps(d, s0.team.session, f && f.kind === 'categories' ? { column: f.column, allowed: f.allowed } : null), true);
  const s = useStore.getState();
  if (s.dataset !== d) return;
  const now = playhead();
  const persons = s.filters.find((x) => x.kind === 'persons');
  const shown = persons && persons.kind === 'persons' ? new Set(persons.allowed) : null;
  const deaths = deathsSoon(d);
  const cur = r.followUnit ? index.byKey.get(r.followUnit) : undefined;
  const kind = cur?.kind === 'ai' ? 'ai' : 'player';
  const list = orderUnits(d, index.units.filter((u) => u.kind === kind && (!play || play.has(u.key))), lang());
  const next = neighbour(list, r.followUnit, dir, (u) => {
    if (s.teamVisibility[u.team] === false || (shown && !u.persons.some((p) => shown.has(p))) || !thereAt(u, now)) return false;
    const p = personAt(u, now);
    return p >= 0 && !(deaths && deadAt(deaths, p, now, matchOfSession(d, s.team.session)));
  });
  if (!next) {
    toast(t('docks.follow.nobodyElse'), 'info', 1800, 'value');
    return;
  }
  follow(next, personAt(next, now));
}

/** Whom track `person` is fighting at `now` (in `match`): the exchange with the contact nearest in time. */
export function foeOf(e: Engagements, person: number, now: number, match = ANY_MATCH): number | null {
  let best: { other: number; far: number } | null = null;
  for (const { x } of activeExchanges(e, now, NEAR_S, NEAR_S, match)) {
    if (x.a !== person && x.b !== person) continue;
    const far = now < x.t0 ? x.t0 - now : now > x.t1 ? now - x.t1 : 0;
    if (!best || far < best.far) best = { other: x.a === person ? x.b : x.a, far };
  }
  return best ? best.other : null;
}

const foes = (d: Dataset) => engagementsOf(d, (g) => inFrames(g as SliceJob<Engagements>, true));

/** Whom the camera came from when it went over to their foe: once more goes back. */
let cameFrom: { of: string; from: string; to: string } | null = null;

/** To the one the followed player is fighting; once more back. */
function toFoe(now: number): void {
  const d = useStore.getState().dataset;
  const r = useReplayStore.getState();
  const index = d && unitsReady(d);
  if (!d || !index || r.follow === null) return;
  const back = cameFrom && cameFrom.of === d.id && cameFrom.to === r.followUnit ? index.byKey.get(cameFrom.from) : undefined;
  if (back) {
    cameFrom = null;
    return follow(back, personAt(back, now));
  }
  const e = foes(d);
  const p = e ? foeOf(e, r.follow, now, matchOfSession(d, useStore.getState().team.session)) : null;
  const u = p !== null ? index.units[index.personUnit[p]] : undefined;
  if (!u) return toast(t(e ? 'docks.follow.noFoe' : 'docks.follow.foeSoon'), 'info', 2000, 'value');
  if (r.followUnit) cameFrom = { of: d.id, from: r.followUnit, to: u.key };
  follow(u, personAt(u, now));
}

export function FollowChip() {
  const on = useReplayStore((s) => s.follow !== null);
  const team = useStore((s) => s.mode === 'team');
  const eye = useEyeLevel((s) => !!s.from);
  return on && team && !eye ? <Chip /> : null;
}

function Chip() {
  const engine = useEngine();
  const d = useRowsDataset();
  const key = useReplayStore((s) => s.followUnit);
  const mode = useReplayStore((s) => s.followMode);
  const index = useSoon(unitsSteps, d ? rowsOf(d) : null);
  const u = key ? index?.byKey.get(key) : undefined;
  const [open, setOpen] = useState(false);
  const close = useShut(setOpen);
  const box = usePopover('follow-camera', open, close);

  // Looked up while the chip is there, so the fight's button answers at once.
  useEffect(() => {
    if (d) foes(d);
  }, [d]);

  useEffect(() => {
    if (!engine) return;
    const step = (dir: 1 | -1) => void stepPlayer(dir, () => engine.live.playhead);
    const onKey = (e: KeyboardEvent) => {
      if (typing(e)) return;
      const dir = hit('nextPlayer', e) ? 1 : hit('prevPlayer', e) ? -1 : 0;
      if (!dir) return;
      // Before the spot size's own [ and ].
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat) step(dir);
    };
    const unbind = bindActions({ nextPlayer: () => step(1), prevPlayer: () => step(-1) });
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      unbind();
    };
  }, [engine]);

  const pick = (m: FollowMode) => {
    const r = useReplayStore.getState();
    // A view with a second one in it needs that one: whom they are fighting.
    if (PAIR_MODES.includes(m) && !r.target && d && index && r.follow !== null) {
      const e = foes(d);
      const p = e && engine ? foeOf(e, r.follow, engine.live.playhead) : null;
      const other = p !== null ? index.units[index.personUnit[p]] : undefined;
      if (!other) return toast(t('docks.follow.noFoe'), 'info', 2000, 'value');
      useReplayStore.setState({ target: other.key, targetPerson: p });
    }
    r.patchSaved({ followMode: m });
    if (m === 'satellite' && r.followDistance < 1500 && !d?.sessionId) r.setFollowDistance(3000);
    close();
  };
  return (
    <div className="follow-chip" role="group" aria-label={t('docks.follow.label')} data-testid="follow-chip" ref={box}>
      <button type="button" className="ghost icon-btn" aria-label={t('docks.follow.prev')} title={`${t('docks.follow.prev')} (${keyText('prevPlayer')})`} data-usage="cmd:prevPlayer" onClick={() => runShortcut('prevPlayer')}>
        <Icon name="left" size={14} />
      </button>
      <span className="who" title={u && d && u.team >= 0 ? teamName(d, u.team) : undefined}>
        <i style={{ background: u && u.team >= 0 ? rgbToCss(teamBaseColor(u.team)) : '#9aa3ad' }} />
        <b>{u?.name ?? ''}</b>
      </span>
      <button type="button" className="ghost icon-btn" aria-label={t('docks.follow.next')} title={`${t('docks.follow.next')} (${keyText('nextPlayer')})`} data-usage="cmd:nextPlayer" onClick={() => runShortcut('nextPlayer')}>
        <Icon name="right" size={14} />
      </button>
      <span className="bar" />
      <button type="button" className="ghost cam" aria-expanded={open} aria-haspopup="menu" title={`${t('docks.follow.camera')} (${t('docks.follow.nextCamera', { key: 'Shift+V' })})`} data-usage="panel:followCamera" data-testid="follow-camera" onClick={() => setOpen(!open)}>
        <Icon name="present" size={14} /> {t(`docks.follow.${mode}`)} <Icon name="chevron" size={11} />
      </button>
      <span className="bar" />
      <button type="button" className="ghost icon-btn" aria-label={t('docks.follow.foe')} title={t('docks.follow.foe')} data-usage="cmd:followFoe" data-testid="follow-foe" onClick={() => engine && toFoe(engine.live.playhead)}>
        <Icon name="swap" size={14} />
      </button>
      <button type="button" className="ghost icon-btn" aria-label={t('docks.follow.stop')} title={`${t('docks.follow.stop')} (V)`} data-usage="cmd:followStop" data-testid="follow-stop" onClick={() => useReplayStore.getState().stopFollow()}>
        <Icon name="close" size={14} />
      </button>
      {open && (
        <div className="dock-pop follow-pop" role="menu" aria-label={t('docks.follow.camera')}>
          {FOLLOW_MODES.map((m) => (
            <button key={m} type="button" role="menuitemradio" className={m === mode ? 'on' : ''} aria-checked={m === mode} data-usage={`follow:${m}`} data-testid={`follow-${m}`} onClick={() => pick(m)}>
              <b>{t(`docks.follow.${m}`)}</b>
              <span>{t(`replay.follow.${m}Title`)}</span>
            </button>
          ))}
          {index && <CameraMore mode={mode} index={index} now={engine?.live.playhead ?? 0} />}
        </div>
      )}
    </div>
  );
}

/** Under the cameras: how far, the target and its swap, the head-up display, looking ahead again, and the keys. */
export function CameraMore({ mode, index, now }: { mode: FollowMode; index: UnitIndex; now: number }) {
  const distance = useReplayStore((s) => s.followDistance);
  const target = useReplayStore((s) => s.target);
  const followUnit = useReplayStore((s) => s.followUnit);
  const hud = useReplayStore((s) => s.hud);
  const r = useReplayStore.getState;
  return (
    <div className="follow-more" data-testid="follow-more">
      {DISTANT.includes(mode) && (
        <Slider
          label={t('replay.followDistance')}
          value={distance}
          min={2}
          max={20000}
          logarithmic
          onChange={(v) => r().setFollowDistance(v)}
          format={(v) => (v >= 1000 ? t('replay.km', { v: num(v / 1000, 1) }) : t('replay.m', { v: num(v, 0) }))}
        />
      )}
      {DISTANT.includes(mode) && <SeeThrough />}
      {NEEDS_TARGET.includes(mode) && (
        <div className="field">
          <div className="label">
            <span>{t('replay.target.label')}</span>
            {target && (
              <button type="button" className="small link" onClick={() => r().swapTarget()} title={t('replay.target.swapTitle')}>
                {t('replay.target.swap')}
              </button>
            )}
          </div>
          <select value={target ?? ''} onChange={(e) => r().setTarget(e.target.value || null)}>
            <option value="">{t('replay.target.none')}</option>
            {lookTargets(index, followUnit, now).map((u) => (
              <option key={u.key} value={u.key}>
                {u.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {(mode === 'cockpit' || mode === 'padlock') && <Check label={t('replay.hud.show')} checked={hud} onChange={(v) => r().patchSaved({ hud: v })} title={t('replay.hud.showTitle')} />}
      {(mode === 'cockpit' || mode === 'fixed' || mode === 'satellite') && (
        <button type="button" className="small" onClick={() => r().resetView()}>
          {t('replay.follow.reset')}
        </button>
      )}
      <p className="hint">{t('docks.follow.keys')}</p>
    </div>
  );
}
