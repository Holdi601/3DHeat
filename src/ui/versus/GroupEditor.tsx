/**
 * The groups of the Compare window: any number, each with its colour. A group
 * is what to count (everything, knock-outs made, knocked out), where (the whole
 * map, or areas drawn in it) and any filters on top, picked from lists; the
 * formula they make is there for experts, and is the only form of a group that
 * says more than lists can.
 */

import { useMemo, useState } from 'react';
import { CANON } from '../../data/canonical';
import { SOURCE_COLUMN } from '../../data/builder';
import { int, num, t } from '../../i18n';
import type { Dataset } from '../../state/types';
import type { ExprError, Schema } from '../../versus/expr';
import { condsOf, condsText, countsOf, eventsOf, withCounts, type Cond } from '../../versus/conds';
import type { Volume } from '../../volumes/volume';
import { RoundPick, roundPicks, valueLabel } from '../panels/FilterPanel';
import type { FilterSpec } from '../../state/types';
import { colName, errText, gid, groupColor, useVersus, type GroupUi } from './VersusPanel';

/** Lines a list of values shows at once; the search finds the rest. */
const LISTED = 200;

/** A condition in words, as a filter's chip says it. */
export function condWords(c: Cond): string {
  const name = c.column === CANON.event ? t('docks.filter.kind') : colName(c.column);
  if ('values' in c) {
    const names = c.values.map((v) => valueLabel(c.column, v) || t('heat.filterPanel.empty'));
    return `${name}: ${names.length > 2 ? `${names.slice(0, 2).join(', ')} +${int(names.length - 2)}` : names.join(', ') || '—'}`;
  }
  if ('nums' in c) {
    const names = c.nums.map((v) => int(v));
    return `${name}: ${names.length > 3 ? `${names.slice(0, 3).join(', ')} +${int(names.length - 3)}` : names.join(', ') || '—'}`;
  }
  const f = (v: number) => num(v, Number.isInteger(v) || Math.abs(v) >= 100 ? 0 : 1);
  if (c.min === c.max) return `${name}: ${f(c.min)}`;
  if (!Number.isFinite(c.min)) return t('docks.filter.upTo', { name, value: f(c.max) });
  if (!Number.isFinite(c.max)) return t('docks.filter.from', { name, value: f(c.min) });
  return `${name}: ${f(c.min)} – ${f(c.max)}`;
}

export function GroupsEditor({ ds, schema, areas, errors }: { ds: Dataset; schema: Schema; areas: readonly Volume[]; errors: (ExprError | null)[] }) {
  const ui = useVersus();
  const patch = (i: number, p: Partial<GroupUi>) => ui.set({ groups: ui.groups.map((g, k) => (k === i ? { ...g, ...p } : g)) });
  const add = (g: Partial<GroupUi>) => ui.set({ groups: [...ui.groups, { id: gid(), label: t('versus.groupN', { n: ui.groups.length + 1 }), filter: '', ...g }] });
  return (
    <section data-testid="vs-groups">
      <h4>{t('versus.groupsCount', { count: ui.groups.length })}</h4>
      {ui.groups.map((g, i) => (
        <GroupCard
          key={g.id}
          g={g}
          color={groupColor(g, i, ds)}
          isRef={ui.ref === i}
          schema={schema}
          rounds={(name) => {
            const a = ds.attrs.find((x) => x.name === name);
            return a ? roundPicks(a) : null;
          }}
          areas={areas}
          error={errors[i] ?? null}
          onRef={() => ui.set({ ref: i })}
          onChange={(p) => patch(i, p)}
          onRemove={() => ui.set({ groups: ui.groups.filter((_, k) => k !== i), ref: Math.max(0, ui.ref >= i ? ui.ref - 1 : ui.ref) })}
        />
      ))}
      <div className="row">
        <button type="button" data-testid="vs-add-group" onClick={() => add({})}>
          {t('versus.addGroup')}
        </button>
        <select
          aria-label={t('versus.fromArea')}
          title={t(areas.length ? 'versus.fromAreaTitle' : 'versus.fromAreaNone')}
          disabled={!areas.length}
          data-testid="vs-from-area"
          value=""
          onChange={(e) => {
            const v = areas.find((a) => a.id === e.target.value);
            if (v) add({ label: v.name, areas: [v.id] });
          }}
        >
          <option value="">{t('versus.fromArea')}</option>
          {areas.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        {ds.teamId && (
          <button type="button" onClick={() => ui.set({ groups: ds.teamLabels.map((l) => ({ id: gid(), label: l, filter: condsText([{ column: 'team', values: [l] }]) })), ref: 0 })}>
            {t('versus.byTeam')}
          </button>
        )}
      </div>
      <div className="cmp-hint">{t('versus.groupsHint')}</div>
    </section>
  );
}

function GroupCard({
  g,
  color,
  isRef,
  schema,
  rounds,
  areas,
  error,
  onRef,
  onChange,
  onRemove,
}: {
  g: GroupUi;
  color: string;
  isRef: boolean;
  schema: Schema;
  /** A round column's rounds, for picking them one by one (no. 36); null for any other column. */
  rounds: (column: string) => number[] | null;
  areas: readonly Volume[];
  error: ExprError | null;
  onRef: () => void;
  onChange: (p: Partial<GroupUi>) => void;
  onRemove: () => void;
}) {
  const conds = useMemo(() => condsOf(g.filter, schema), [g.filter, schema]);
  /** The condition being changed: its place in the list. */
  const [open, setOpen] = useState<number | null>(null);
  const what = countsOf(conds, schema);
  const made = eventsOf('made', schema).length > 0;
  const lost = eventsOf('lost', schema).length > 0;
  const put = (list: Cond[]) => onChange({ filter: condsText(list) });
  // What is counted has a row of its own; any other choice of events is a condition like the rest.
  const chips = (conds ?? []).map((c, i) => ({ c, i })).filter(({ c }) => !(c.column === CANON.event && what !== 'other'));
  const used = new Set((conds ?? []).map((c) => c.column));
  const cols = schema.cols.filter((c) => !used.has(c.name) && (c.type === 'num' || (c.labels?.length ?? 0) > 1));
  const at = g.areas ?? [];
  const gone = at.length > 0 && !at.some((id) => areas.some((a) => a.id === id));
  const start = (name: string) => {
    const c = schema.cols.find((x) => x.name === name);
    if (!c || !conds) return;
    // Nothing is taken out before a value is picked: the condition stands open in the list, not yet in the text.
    setDraft(c.type === 'cat' ? { column: name, values: [] } : { column: name, min: -Infinity, max: Infinity });
    setOpen(null);
  };
  const [draft, setDraft] = useState<Cond | null>(null);
  const says = (c: Cond) => ('values' in c ? c.values.length > 0 : 'nums' in c ? c.nums.length > 0 : Number.isFinite(c.min) || Number.isFinite(c.max));
  return (
    <div className="vs-group" data-testid="vs-group">
      <div className="row">
        <button type="button" className={`vs-dot${isRef ? ' on' : ''}`} aria-pressed={isRef} title={t('versus.refTitle')} aria-label={t('versus.refTitle')} onClick={onRef}>
          <i style={{ background: color }} />
        </button>
        <input className="vs-label" value={g.label} onChange={(e) => onChange({ label: e.target.value })} aria-label={t('versus.groupName')} />
        <button type="button" className="vs-x" title={t('versus.removeGroup')} aria-label={t('versus.removeGroup')} onClick={onRemove}>
          ×
        </button>
      </div>
      {isRef && <div className="cmp-hint">{t('versus.isRef')}</div>}
      {conds && (made || lost) && (
        <label className="vs-line">
          <span>{t('versus.what')}</span>
          <select value={what} data-testid="vs-what" onChange={(e) => e.target.value !== 'other' && put(withCounts(conds, e.target.value as 'all' | 'made' | 'lost', schema))}>
            <option value="all">{t('versus.what.all')}</option>
            {made && <option value="made">{t('versus.what.made')}</option>}
            {lost && <option value="lost">{t('versus.what.lost')}</option>}
            {what === 'other' && <option value="other">{t('versus.what.other')}</option>}
          </select>
        </label>
      )}
      {(areas.length > 0 || at.length > 0) && (
        <div className="vs-line">
          <span>{t('versus.region')}</span>
          <div className="vs-areas" role="group" aria-label={t('versus.region')}>
            <button type="button" className={`vs-chip${at.length ? '' : ' on'}`} aria-pressed={!at.length} onClick={() => onChange({ areas: [], outside: false })}>
              {t('versus.wholeMap')}
            </button>
            {areas.map((a) => {
              const on = at.includes(a.id);
              return (
                <button key={a.id} type="button" className={`vs-chip${on ? ' on' : ''}`} aria-pressed={on} data-testid="vs-area" onClick={() => onChange({ areas: on ? at.filter((x) => x !== a.id) : [...at.filter((x) => areas.some((y) => y.id === x)), a.id] })}>
                  <i style={{ background: a.color }} />
                  {a.name}
                </button>
              );
            })}
            {at.length > 0 && (
              <select value={g.outside ? 'out' : 'in'} aria-label={t('versus.inOut')} onChange={(e) => onChange({ outside: e.target.value === 'out' })}>
                <option value="in">{t('versus.inside')}</option>
                <option value="out">{t('versus.outside')}</option>
              </select>
            )}
          </div>
        </div>
      )}
      {gone && <div className="vs-err">{t('versus.err.noArea')}</div>}
      {conds ? (
        <>
          <div className="vs-conds">
            {chips.map(({ c, i }) => (
              <span key={c.column} className="vs-cond">
                <button type="button" aria-expanded={open === i} onClick={() => (setOpen(open === i ? null : i), setDraft(null))}>
                  {condWords(c)}
                </button>
                <button type="button" className="vs-x" aria-label={t('docks.filter.off', { filter: condWords(c) })} title={t('docks.filter.off', { filter: condWords(c) })} onClick={() => (put(conds.filter((_, k) => k !== i)), setOpen(null))}>
                  ×
                </button>
              </span>
            ))}
            <select value="" aria-label={t('versus.addFilter')} data-testid="vs-add-filter" onChange={(e) => e.target.value && start(e.target.value)}>
              <option value="">{t('versus.addFilter')}</option>
              {cols.map((c) => (
                <option key={c.key} value={c.name}>
                  {c.name === CANON.event ? t('docks.filter.kind') : colName(c.name)}
                </option>
              ))}
            </select>
          </div>
          {open !== null && conds[open] && <CondEditor key={conds[open].column} c={conds[open]} schema={schema} rounds={rounds(conds[open].column)} onChange={(c) => (says(c) ? put(conds.map((x, k) => (k === open ? c : x))) : (put(conds.filter((_, k) => k !== open)), setOpen(null), setDraft(c)))} />}
          {draft && open === null && (
            <CondEditor
              key={draft.column}
              c={draft}
              schema={schema}
              rounds={rounds(draft.column)}
              onChange={(c) => {
                if (!says(c)) return setDraft(c);
                setDraft(null);
                put([...conds, c]);
                setOpen(conds.length);
              }}
            />
          )}
        </>
      ) : (
        <div className="cmp-hint">{t('versus.byFormula')}</div>
      )}
      {error && error.key !== 'noArea' && <div className="vs-err">{errText(error)}</div>}
      <details open={!conds || undefined}>
        {/* "As a formula" behind More (DESIGN.md RA-6); its field still says what it is. */}
        <summary title={t('versus.formula')}>{t('shell.more.more')}</summary>
        <input className={`vs-expr${error && error.key !== 'noArea' ? ' bad' : ''}`} value={g.filter} placeholder={t('versus.filterPlaceholder')} spellCheck={false} onChange={(e) => onChange({ filter: e.target.value })} aria-label={t('versus.filter')} />
        <Sources g={g} schema={schema} onChange={onChange} />
      </details>
    </div>
  );
}

/** The rows of some files or matches only. */
function Sources({ g, schema, onChange }: { g: GroupUi; schema: Schema; onChange: (p: Partial<GroupUi>) => void }) {
  const cols = schema.cols.filter((c) => (c.name === SOURCE_COLUMN || c.name === 'match') && (c.labels?.length ?? 0) > 1);
  if (!cols.length) return null;
  const labels = cols.find((c) => c.name === g.source?.column)?.labels ?? [];
  return (
    <div className="row">
      <select value={g.source?.column ?? ''} onChange={(e) => onChange({ source: e.target.value ? { column: e.target.value, values: [] } : null })} title={t('versus.sourceTitle')}>
        <option value="">{t('versus.anySource')}</option>
        {cols.map((c) => (
          <option key={c.name} value={c.name}>
            {colName(c.name)}
          </option>
        ))}
      </select>
      {g.source && (
        <select multiple size={3} value={g.source.values} onChange={(e) => onChange({ source: { column: g.source!.column, values: Array.from(e.target.selectedOptions, (o) => o.value) } })}>
          {labels.slice(0, 5000).map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

/** One condition's values: a list to tick, with a search where it is long, or a range. */
function CondEditor({ c, schema, rounds, onChange }: { c: Cond; schema: Schema; rounds: number[] | null; onChange: (c: Cond) => void }) {
  const [find, setFind] = useState('');
  const col = schema.cols.find((x) => x.name === c.column);
  const all = useMemo(() => {
    const seen = new Set<string>();
    const out: { value: string; label: string }[] = [];
    for (const l of col?.labels ?? [])
      if (!seen.has(l)) {
        seen.add(l);
        out.push({ value: l, label: valueLabel(c.column, l) || t('heat.filterPanel.empty') });
      }
    return out.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  }, [col, c.column]);
  // Rounds one by one: 3 and 7 together, not only from-to (DESIGN.md no. 36).
  const pick = rounds && !('values' in c) && (
    <RoundPick
      column={c.column}
      values={rounds}
      spec={condSpec(c)}
      onChange={(next) => onChange(next?.kind === 'categories' ? { column: c.column, nums: next.allowed } : { column: c.column, min: -Infinity, max: Infinity })}
    />
  );
  if ('nums' in c)
    return (
      <div className="vs-cond-edit" data-testid="vs-cond-edit">
        {pick || (
          // Numbers one by one on a column with no round buttons (a formula's `x in [3, 7]`): the list as text.
          <input
            defaultValue={c.nums.join(', ')}
            aria-label={colName(c.column)}
            onChange={(e) => onChange({ column: c.column, nums: [...new Set(e.target.value.split(/[\s,;]+/).filter(Boolean).map(Number).filter(Number.isFinite))] })}
          />
        )}
      </div>
    );
  if (!('values' in c)) {
    const field = (k: 'min' | 'max') => (
      <label>
        {t(`versus.${k === 'min' ? 'from' : 'to'}`)}
        <input
          type="number"
          step="any"
          defaultValue={Number.isFinite(c[k]) ? c[k] : ''}
          onChange={(e) => {
            const v = e.target.value.trim() === '' ? NaN : Number(e.target.value);
            onChange({ ...c, [k]: Number.isFinite(v) ? v : k === 'min' ? -Infinity : Infinity });
          }}
        />
      </label>
    );
    return (
      <div className="vs-cond-edit" data-testid="vs-cond-edit">
        <div className="row">
          {field('min')}
          {field('max')}
        </div>
        {pick}
      </div>
    );
  }
  const low = find.trim().toLowerCase();
  const hits = low ? all.filter((x) => x.label.toLowerCase().includes(low) || x.value.toLowerCase().includes(low)) : all;
  const on = new Set(c.values);
  return (
    <div className="vs-cond-edit" data-testid="vs-cond-edit">
      {all.length > 12 && <input type="search" value={find} placeholder={t('versus.findValue')} aria-label={t('versus.findValue')} onChange={(e) => setFind(e.target.value)} />}
      <div className="vs-values">
        {hits.slice(0, LISTED).map((x) => (
          <label key={x.value}>
            <input type="checkbox" checked={on.has(x.value)} onChange={(e) => onChange({ ...c, values: e.target.checked ? [...c.values, x.value] : c.values.filter((v) => v !== x.value) })} />
            {x.label}
          </label>
        ))}
      </div>
      {hits.length > LISTED && <div className="cmp-hint">{t('versus.moreValues', { shown: int(LISTED), count: int(hits.length) })}</div>}
    </div>
  );
}

/** A number condition as the filter panel's round buttons read it. */
export function condSpec(c: Cond): FilterSpec | undefined {
  if ('nums' in c) return { kind: 'categories', column: c.column, allowed: c.nums };
  if ('values' in c || (!Number.isFinite(c.min) && !Number.isFinite(c.max))) return undefined;
  return { kind: 'range', column: c.column, min: c.min, max: c.max };
}
