/**
 * Sides and squads, the game's soldier classes and squads to place, the
 * height aircraft fly at, and - for what is selected - its layer, its team
 * and where its turret keeps looking.
 */

import { useState } from 'react';
import { usePlanStore } from '../../state/planStore';
import { gamePreset } from '../../tactics/games';
import { figureLabel } from '../../tactics/names';
import { layerOf, type AimLock, type Plan, type PlanArrow, type PlanFigure } from '../../tactics/plan';
import { cruiseHeight, flies } from '../../tactics/motionPath';
import { sideOf, sidesOf, squadsOf, teamUse } from '../../tactics/teams';
import { clock, groundAt, unitsPerMetre } from '../../tactics/timing';
import { KEY_EPS } from '../../tactics/keyframes';
import { entityOf } from '../../state/planStore';
import { num, t } from '../../i18n';
import { fromHex, toHex } from './PenOptions';

const swatch = (c: [number, number, number]) => ({ background: `rgb(${c.map((x) => Math.round(x * 255)).join(',')})` });

/** The sides and their squads to place with; adding, renaming, colouring and removing them. */
export function TeamsPicker() {
  const plan = usePlanStore((s) => s.plan);
  const team = usePlanStore((s) => s.team);
  const store = usePlanStore.getState;
  const [editing, setEditing] = useState<string | null>(null);
  const current = plan.teams.find((x) => x.id === team) ?? plan.teams[0];
  const side = plan.teams.find((x) => x.id === sideOf(plan, current.id)) ?? current;
  const rows = sidesOf(plan).flatMap((s) => [s, ...squadsOf(plan, s.id)]);
  const used = current.parent ? 0 : teamUse(plan, current.id);
  const canRemove = current.parent ? true : sidesOf(plan).length > 1 && used === 0;
  return (
    <>
      <div className="tactics-teams" role="radiogroup" aria-label={t('tactics.team')}>
        {rows.map((tm) =>
          editing === tm.id ? (
            <input
              key={tm.id}
              type="text"
              autoFocus
              defaultValue={tm.name}
              aria-label={t('tactics.teams.rename')}
              onBlur={(e) => {
                store().renameTeam(tm.id, e.target.value);
                setEditing(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                if (e.key === 'Escape') setEditing(null);
              }}
            />
          ) : (
            <button
              key={tm.id}
              role="radio"
              aria-checked={team === tm.id}
              className={`${team === tm.id ? 'on' : ''}${tm.parent ? ' tactics-squad' : ''}`}
              onClick={() => store().setTeam(tm.id)}
              onDoubleClick={() => setEditing(tm.id)}
              title={t('tactics.teams.renameHint')}
            >
              <i style={swatch(tm.color)} /> {tm.name}
            </button>
          ),
        )}
      </div>
      <div className="tactics-tools">
        <button onClick={() => store().addTeam(t('tactics.teams.newName', { n: sidesOf(plan).length + 1 }))} title={t('tactics.teams.addHint')}>
          {t('tactics.teams.add')}
        </button>
        <button onClick={() => store().addSquad(side.id)} title={t('tactics.teams.addSquadHint', { team: side.name })}>
          {t('tactics.teams.addSquad', { team: side.name })}
        </button>
        <label className="board-seconds" title={t('tactics.teams.colourHint')}>
          <input type="color" value={toHex(current.color)} onChange={(e) => store().setTeamColour(current.id, fromHex(e.target.value))} aria-label={t('tactics.colour')} />
        </label>
        <button onClick={() => setEditing(current.id)}>{t('tactics.teams.rename')}</button>
        <button className="danger" disabled={!canRemove} onClick={() => store().removeTeam(current.id)} title={current.parent ? t('tactics.teams.removeSquadHint', { team: side.name }) : used ? t('tactics.teams.inUse', { n: used }) : t('tactics.teams.removeHint')}>
          {t('tactics.teams.remove')}
        </button>
      </div>
    </>
  );
}

/** The game's soldier classes, and its squads placed whole (a new squad of the team placed with). */
export function ClassPalette() {
  const game = usePlanStore((s) => s.plan.game);
  const tool = usePlanStore((s) => s.tool);
  const placeClass = usePlanStore((s) => s.placeClass);
  const squadPick = usePlanStore((s) => s.squadPick);
  const store = usePlanStore.getState;
  const preset = gamePreset(game);
  if (!preset.classes?.length) return null;
  return (
    <>
      <div className="tactics-group">
        <div className="tactics-group-name">{t('tactics.group.classes')}</div>
        <div className="tactics-items">
          {preset.classes.map((c) => (
            <button
              key={c.id}
              className={tool === 'place' && !squadPick && placeClass === c.id ? 'on' : ''}
              title={figureLabel(c.kind)}
              onClick={() => {
                store().setKind(c.kind);
                store().setPlaceClass(c.id);
              }}
            >
              {t(`tactics.class.${c.id}`)}
            </button>
          ))}
        </div>
      </div>
      {!!preset.squads?.length && (
        <div className="tactics-group">
          <div className="tactics-group-name">{t('tactics.group.squads')}</div>
          <div className="tactics-items">
            {preset.squads.map((q) => (
              <button key={q.id} className={tool === 'place' && squadPick === q.id ? 'on' : ''} title={q.members.map((m) => t(`tactics.class.${m}`)).join(', ')} onClick={() => store().setSquadPick(squadPick === q.id ? null : q.id)}>
                {t(`tactics.squad.${q.id}`, { n: q.members.length })}
              </button>
            ))}
          </div>
          {squadPick && <div className="hint">{t('tactics.squad.hint')}</div>}
        </div>
      )}
    </>
  );
}

/** How high over the ground the next aircraft or helicopter waypoints and placed units go, while one is in hand. */
export function AirHeightField() {
  const kind = usePlanStore((s) => s.kind);
  const tool = usePlanStore((s) => s.tool);
  const draftKind = usePlanStore((s) => (s.draft?.figure ? s.plan.figures.find((f) => f.id === s.draft!.figure)?.kind : undefined));
  const airHeight = usePlanStore((s) => s.airHeight);
  const store = usePlanStore.getState;
  const k = tool === 'waypoints' ? draftKind : tool === 'place' ? kind : undefined;
  if (!k || !flies(k)) return null;
  const value = airHeight ?? cruiseHeight(k);
  return (
    <label className="board-seconds" title={t('tactics.air.heightHint')}>
      {t('tactics.air.height')}
      <input
        type="text"
        inputMode="decimal"
        defaultValue={num(value, 0)}
        key={value}
        style={{ width: '5em' }}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        onBlur={(e) => {
          const v = Number(e.target.value.replace(',', '.'));
          if (Number.isFinite(v)) store().setAirHeight(v);
        }}
      />
    </label>
  );
}

/** An aircraft's route: each waypoint's height over the ground, to change. */
export function AirRouteHeights({ plan, arrow, figure }: { plan: Plan; arrow: PlanArrow; figure: PlanFigure }) {
  const store = usePlanStore.getState;
  if (!flies(figure.kind)) return null;
  const upm = unitsPerMetre(plan);
  return (
    <>
      <div className="tactics-group-name">{t('tactics.air.title')}</div>
      <table className="tactics-table">
        <tbody>
          {arrow.points.map((p, i) => {
            const floor = groundAt(p.x, p.y + 20000 * upm, p.z, 40000 * upm) ?? 0;
            const h = (p.y - floor) / upm;
            return (
              <tr key={i}>
                <td>{i + 1}</td>
                <td>
                  <input
                    type="text"
                    inputMode="decimal"
                    defaultValue={num(h, 0)}
                    key={`${arrow.id}h${i}${Math.round(h)}`}
                    style={{ width: '5em' }}
                    aria-label={t('tactics.air.pointHeight', { n: i + 1 })}
                    onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                    onBlur={(e) => {
                      const v = Number(e.target.value.replace(',', '.'));
                      if (Number.isFinite(v) && Math.abs(v - h) > 0.5) store().setPointHeight(arrow.id, i, v);
                    }}
                  />{' '}
                  m
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="hint">{t('tactics.air.hint')}</div>
    </>
  );
}

/** The layer what is selected is on, to move it (units with their routes) to another. */
export function SelectionLayer() {
  const plan = usePlanStore((s) => s.plan);
  const selection = usePlanStore((s) => s.selection);
  const store = usePlanStore.getState;
  if (plan.layers.length < 2 || !selection.length) return null;
  const layers = new Set(selection.map((r) => entityOf(plan, r.split('#')[0])).filter((e): e is { id: string; layer?: string } => !!e).map((e) => layerOf(e)));
  const one = layers.size === 1 ? [...layers][0] : '';
  return (
    <label className="field" title={t('tactics.layers.moveHint')}>
      <span>{t('tactics.layers.of')}</span>
      <select value={one} onChange={(e) => e.target.value && store().moveSelectionToLayer(e.target.value)}>
        {!one && <option value="">{t('tactics.layers.several')}</option>}
        {plan.layers.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** The team or squad the selected units are in, to change. */
export function SelectionTeam() {
  const plan = usePlanStore((s) => s.plan);
  const selection = usePlanStore((s) => s.selection);
  const store = usePlanStore.getState;
  const figs = plan.figures.filter((f) => selection.includes(f.id));
  if (!figs.length || plan.teams.length < 2) return null;
  const teams = new Set(figs.map((f) => f.team));
  const one = teams.size === 1 ? [...teams][0] : '';
  return (
    <label className="field">
      <span>{t('tactics.team')}</span>
      <select value={one} onChange={(e) => e.target.value && store().setSelectionTeam(e.target.value)}>
        {!one && <option value="">{t('tactics.teams.several')}</option>}
        {sidesOf(plan)
          .flatMap((s) => [s, ...squadsOf(plan, s.id)])
          .map((tm) => (
            <option key={tm.id} value={tm.id}>
              {tm.parent ? ` ${tm.name}` : tm.name}
            </option>
          ))}
      </select>
    </label>
  );
}

/** Whether aiming keeps looking at the point, and the points a figure keeps looking at, to let go or take out. */
export function AimOptions({ figure, time }: { figure: PlanFigure; time: number }) {
  const hold = usePlanStore((s) => s.aimHold);
  const store = usePlanStore.getState;
  const holding = (what: AimLock['what']) => (figure.aims ?? []).filter((a) => a.what === what && a.t <= time + KEY_EPS).pop()?.at ?? null;
  return (
    <>
      <div className="tactics-tools" role="radiogroup" aria-label={t('tactics.aim.mode')}>
        <button role="radio" aria-checked={hold} className={hold ? 'on' : ''} onClick={() => store().setAimHold(true)} title={t('tactics.aim.holdHint')}>
          {t('tactics.aim.hold')}
        </button>
        <button role="radio" aria-checked={!hold} className={!hold ? 'on' : ''} onClick={() => store().setAimHold(false)} title={t('tactics.aim.hullHint')}>
          {t('tactics.aim.hull')}
        </button>
      </div>
      {(['turret', 'view', 'sensor'] as const).map((w) =>
        holding(w) ? (
          <div key={w} className="tactics-tools">
            <span className="hint">{t(`tactics.aim.holding.${w}`)}</span>
            <button onClick={() => store().releaseAim(figure.id, w)}>{t('tactics.aim.release')}</button>
          </div>
        ) : null,
      )}
      {!!figure.aims?.length && (
        <ul className="tactics-checks" aria-label={t('tactics.aim.list')}>
          {figure.aims.map((a) => (
            <li key={`${a.what}${a.t}`}>
              <button onClick={() => store().setScrub(a.t)}>
                {clock(a.t)} {t(`tactics.aim.${a.at ? 'at' : 'free'}.${a.what}`)}
              </button>{' '}
              <button onClick={() => store().removeAim(figure.id, a.what, a.t)} title={t('tactics.aim.remove')}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
