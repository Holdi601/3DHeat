/**
 * What routes on the tactics board take: the shape a group moves in and how
 * far apart, how arrows look (the board's and one arrow's own), whether a
 * route follows the ground, the "finding a way" line while the router works,
 * and the Show routes list (which routes this viewer sees).
 */

import { Section, Slider } from '../controls';
import { shownSpacing, usePlanStore } from '../../state/planStore';
import { FORMATIONS, slots, type FormationKind } from '../../tactics/formation';
import { DEFAULT_LOOK, lookOf, type ArrowLook, type PlanArrow } from '../../tactics/plan';
import { routable, onGround } from '../../tactics/routeLine';
import { legsComplete } from '../../tactics/groundPath';
import { num, t } from '../../i18n';

const store = usePlanStore.getState;

/** A small picture of a shape: five dots seen from above, going up the picture. */
function FormationIcon({ kind }: { kind: FormationKind }) {
  const pts = kind === 'keep' ? [{ r: -1.2, f: 0.6 }, { r: 0.4, f: 1 }, { r: 1.1, f: -0.3 }, { r: -0.5, f: -0.9 }, { r: 0.2, f: -0.1 }] : slots(kind, 5, 1);
  const s = Math.max(1, ...pts.map((p) => Math.max(Math.abs(p.r), Math.abs(p.f))));
  return (
    <svg width="22" height="22" viewBox="-12 -12 24 24" aria-hidden="true">
      {pts.map((p, i) => (
        <circle key={i} cx={(p.r / s) * 9} cy={(-p.f / s) * 9} r={i === 0 && kind !== 'keep' ? 2.6 : 2} fill="currentColor" />
      ))}
    </svg>
  );
}

/** The shape a group moves in, and the spacing: shown while several units are selected with the Route tool. */
export function FormationOptions({ count }: { count: number }) {
  const kind = usePlanStore((s) => s.formation);
  const spacing = usePlanStore((s) => s.spacing);
  const auto = usePlanStore((s) => shownSpacing(s));
  return (
    <div className="tactics-formation">
      <div className="tactics-group-name">{t('tactics.formation.title', { n: count })}</div>
      <div className="tactics-formation-grid" role="radiogroup" aria-label={t('tactics.formation.title', { n: count })}>
        {FORMATIONS.map((k) => (
          <button key={k} role="radio" aria-checked={kind === k} className={kind === k ? 'on' : ''} onClick={() => store().setFormation(k)} title={t(`tactics.formation.${k}`)}>
            <FormationIcon kind={k} />
            <span>{t(`tactics.formation.${k}`)}</span>
          </button>
        ))}
      </div>
      {kind !== 'keep' && (
        <Slider
          label={t('tactics.formation.spacing')}
          value={spacing > 0 ? spacing : auto}
          min={1}
          max={200}
          logarithmic
          onChange={(v) => store().setSpacing(v)}
          format={(v) => `${num(v, v < 10 ? 1 : 0)} m${spacing > 0 ? '' : ` (${t('tactics.formation.auto')})`}`}
        />
      )}
      <div className="hint">{t('tactics.formation.hint')}</div>
    </div>
  );
}

/** Thickness, head size, line style and how solid: for the board's arrows or one arrow. */
function LookControls({ look, onChange }: { look: ArrowLook; onChange: (p: Partial<ArrowLook>) => void }) {
  const pct = (v: number) => `${num(v * 100, 0)} %`;
  return (
    <>
      <Slider label={t('tactics.look.width')} value={look.width} min={0.1} max={4} logarithmic onChange={(v) => onChange({ width: v })} format={pct} />
      <Slider label={t('tactics.look.head')} value={look.head} min={0} max={3} step={0.05} onChange={(v) => onChange({ head: v })} format={(v) => (v < 0.01 ? t('tactics.look.noHead') : pct(v))} />
      <Slider label={t('tactics.look.opacity')} value={look.opacity} min={0.1} max={1} step={0.05} onChange={(v) => onChange({ opacity: v })} format={pct} />
      <div className="tactics-tools" role="radiogroup" aria-label={t('tactics.look.line')}>
        <button role="radio" aria-checked={!look.dash} className={look.dash ? '' : 'on'} onClick={() => onChange({ dash: false })}>
          {t('tactics.look.solid')}
        </button>
        <button role="radio" aria-checked={look.dash} className={look.dash ? 'on' : ''} onClick={() => onChange({ dash: true })}>
          {t('tactics.look.dashed')}
        </button>
      </div>
    </>
  );
}

/** How every arrow on the board looks (an arrow's own look wins): under the Route tool. */
export function BoardLookOptions() {
  const plan = usePlanStore((s) => s.plan);
  const look = { ...DEFAULT_LOOK, ...plan.arrowLook };
  return (
    <details className="tactics-look">
      <summary>{t('tactics.look.title')}</summary>
      <LookControls look={look} onChange={(p) => store().setBoardLook(p)} />
      <div className="tactics-tools">
        <button disabled={!plan.arrowLook} onClick={() => store().setBoardLook(null)}>
          {t('tactics.look.usual')}
        </button>
      </div>
      <div className="hint">{t('tactics.look.boardHint')}</div>
    </details>
  );
}

/** One arrow's ground and look: in the inspector when an arrow is selected. */
export function ArrowRouteOptions({ arrow }: { arrow: PlanArrow }) {
  const plan = usePlanStore((s) => s.plan);
  const routing = usePlanStore((s) => !!s.routing);
  const groundable = arrow.style === 'move' || arrow.style === 'attack';
  const leads = routable(plan, { ...arrow, straight: undefined });
  const look = lookOf(plan, arrow);
  return (
    <>
      {groundable && (onGround(plan, { ...arrow, straight: undefined }) || leads) && (
        <label className="field" style={{ flexDirection: 'row', alignItems: 'center' }} title={t('tactics.route.groundHint')}>
          <input type="checkbox" checked={!arrow.straight} onChange={(e) => store().setStraight(arrow.id, !e.target.checked)} />
          <span>{t('tactics.route.ground')}</span>
        </label>
      )}
      {leads && !arrow.straight && (
        <div className="tactics-tools">
          <button disabled={routing} onClick={() => store().reroute(arrow.id)} title={t('tactics.route.againHint')}>
            {t('tactics.route.again')}
          </button>
          {!legsComplete(arrow) && <span className="hint">{t('tactics.route.notYet')}</span>}
        </div>
      )}
      <details className="tactics-look">
        <summary>{t('tactics.look.arrow')}</summary>
        <LookControls look={look} onChange={(p) => store().setArrowLook(arrow.id, p)} />
        <div className="tactics-tools">
          <button disabled={!arrow.look} onClick={() => store().setArrowLook(arrow.id, null)}>
            {t('tactics.look.reset')}
          </button>
        </div>
      </details>
    </>
  );
}

/** The router at work, and routes that could not get all the way. */
export function RoutingStatus() {
  const routing = usePlanStore((s) => s.routing);
  const short = usePlanStore((s) => s.routeShort);
  if (routing)
    return (
      <div className="tactics-routing" role="status">
        <span>{t('tactics.route.finding', { pct: Math.round(routing.progress * 100) })}</span>
        <button onClick={() => store().cancel()}>{t('tactics.route.stop')}</button>
      </div>
    );
  if (short > 0) return <div className="hint">{t('tactics.route.short', { n: short })}</div>;
  return null;
}

/** Which routes this viewer sees: by step, side, group move, only the selected units'. */
export function ShowRoutesPanel() {
  const plan = usePlanStore((s) => s.plan);
  const view = usePlanStore((s) => s.routeView);
  const hasSelection = usePlanStore((s) => s.selection.length > 0);
  const set = (p: Partial<typeof view>) => store().setRouteView(p);
  const toggle = (list: string[], id: string, on: boolean) => (on ? list.filter((x) => x !== id) : [...list, id]);
  // Group moves: one entry a move, its shape, how many units and the step.
  const groups = new Map<string, { formation: string; n: number; step: number; team: string }>();
  for (const a of plan.arrows) {
    if (!a.group) continue;
    const g = groups.get(a.group);
    if (g) g.n++;
    else groups.set(a.group, { formation: a.formation ?? 'keep', n: 1, step: a.step, team: a.team });
  }
  const steps: { id: typeof view.steps; label: string }[] = [
    { id: 'current', label: t('tactics.show.current') },
    { id: 'near', label: t('tactics.show.near') },
    { id: 'all', label: t('tactics.show.all') },
  ];
  const colour = (team: string) => `rgb(${(plan.teams.find((x) => x.id === team)?.color ?? [0.8, 0.8, 0.8]).map((c) => Math.round(c * 255)).join(',')})`;
  return (
    <Section title={t('tactics.show.title')}>
      <div className="tactics-group-name">{t('tactics.show.steps')}</div>
      <div className="tactics-tools" role="radiogroup" aria-label={t('tactics.show.steps')}>
        {steps.map((x) => (
          <button key={x.id} role="radio" aria-checked={view.steps === x.id} className={view.steps === x.id ? 'on' : ''} onClick={() => set({ steps: x.id })}>
            {x.label}
          </button>
        ))}
      </div>
      <div className="tactics-show-list" role="list">
        <label role="listitem">
          <input type="checkbox" checked={view.selectedOnly} onChange={(e) => set({ selectedOnly: e.target.checked })} />
          <span>{t('tactics.show.selected')}</span>
          {view.selectedOnly && !hasSelection && <small> {t('tactics.show.selectSome')}</small>}
        </label>
        <div className="tactics-group-name">{t('tactics.show.teams')}</div>
        {plan.teams.map((tm) => (
          <label key={tm.id} role="listitem">
            <input type="checkbox" checked={!view.hiddenTeams.includes(tm.id)} onChange={(e) => set({ hiddenTeams: toggle(view.hiddenTeams, tm.id, e.target.checked) })} />
            <i className="tactics-swatch" style={{ background: colour(tm.id) }} />
            <span>{tm.name}</span>
          </label>
        ))}
        {groups.size > 0 && <div className="tactics-group-name">{t('tactics.show.groups')}</div>}
        {[...groups].map(([id, g]) => (
          <label key={id} role="listitem">
            <input type="checkbox" checked={!view.hiddenGroups.includes(id)} onChange={(e) => set({ hiddenGroups: toggle(view.hiddenGroups, id, e.target.checked) })} />
            <i className="tactics-swatch" style={{ background: colour(g.team) }} />
            <span>{t('tactics.show.group', { shape: t(`tactics.formation.${g.formation}`), n: g.n, step: plan.steps[g.step]?.name ?? String(g.step + 1) })}</span>
          </label>
        ))}
      </div>
      <div className="hint">{t('tactics.show.hint')}</div>
    </Section>
  );
}
