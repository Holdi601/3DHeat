import { useEffect, useRef } from 'react';
import { useStore } from '../../state/store';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { hitsOf, weaponOf } from '../../vehicle/hits';
import { OUTCOME_COLOURS } from '../../vehicle/scene';
import { num, t } from '../../i18n';
import { rowsOf } from '../../state/lineage';
import { soon } from '../../data/slices';
import { damageLogSteps } from '../../damage/read';
import { kindFill, partWords } from '../../damage/model';
import { partList } from '../../damage/partName';
import './replay.css';
import { hitDetailRows } from '../../vehicle/hitText';
import { markCalibre, partOnly } from '../../figures/hitmarks';
import { bodyOf } from '../../data/fires';

const css = (c: readonly number[]) => `rgb(${c.map((v) => Math.round(Math.min(1, v) * 255)).join(',')})`;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot' }[c]};`);

/**
 * The card of the hit mark under the pointer (figures/hitmarks.ts): what the
 * hit did, who fired it, with what (the round, its type and calibre where the data says), and the damage where the data says. Built
 * straight into the DOM, and only looked for when the pointer has moved or
 * the playhead has.
 */
export function HitMarkTip() {
  const engine = useEngine();
  const on = useStore((s) => s.mode === 'team' && s.team.figures && s.team.hitMarks && !!s.dataset);
  const box = useRef<HTMLDivElement>(null);
  const cursor = useRef<{ x: number; y: number } | null>(null);
  const shown = useRef(-1);

  useEffect(() => {
    if (!on || !engine) return;
    const canvas = engine.canvas;
    const onMove = (e: MouseEvent) => {
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      const inside = x >= 0 && y >= 0 && x <= canvas.clientWidth && y <= canvas.clientHeight && e.target === canvas;
      cursor.current = inside && e.buttons === 0 ? { x, y } : null;
    };
    window.addEventListener('mousemove', onMove);
    return () => window.removeEventListener('mousemove', onMove);
  }, [on, engine]);

  useAnimationFrame(() => {
    const el = box.current;
    if (!el || !engine) return;
    const c = cursor.current;
    const d = useStore.getState().dataset;
    const id = c && d ? engine.hitMarkAt(c.x, c.y) : -1;
    if (id < 0 || !d || !c) {
      if (shown.current !== -1) el.style.display = 'none';
      shown.current = -1;
      return;
    }
    el.style.transform = `translate(${Math.round(c.x + 14)}px, ${Math.round(c.y + 14)}px)`;
    if (id === shown.current) return;
    shown.current = id;
    const h = hitsOf(d).hits[id];
    if (!h) return;
    const rows: [string, string][] = [
      [t('vehicle.card.shooter'), h.shooter || '-'],
      [t('vehicle.card.weapon'), weaponOf(h) || '-'],
    ];
    if (h.ammoName || h.ammoType) {
      // A specific type (APFSDS, HEAT) as the game names it; the converter's generic ones in words.
      const type = h.ammoType === 'explosive' ? t('far.ammoExplosive') : h.ammoType === 'kinetic' ? t('far.ammoKinetic') : h.ammoType;
      rows.push([t('far.hitAmmo'), [h.ammoName, type, h.ammoBelt].filter(Boolean).join(' · ')]);
    }
    if (h.calibre !== null && h.calibre > 0) rows.push([t('far.hitCalibre'), `${num(h.calibre, h.calibre < 20 ? 1 : 0)} mm`]);
    // Not in the data: said so, with the size its mark is drawn at (`FALLBACK_CALIBRE_MM`).
    else rows.push([t('far.hitCalibre'), t('far.hitCalibreUnknown', { mm: num(markCalibre(NaN, bodyOf(h.vehicle || '')), 0) })]);
    // Its type, the part struck and its damage (or that it is unknown), as the data says.
    const detail = hitDetailRows(h);
    rows.push(...detail);
    // Its mark is in the middle of the part: the recording holds no point.
    if (partOnly(h)) rows.push([t('far.hitPlace'), t('far.hitPartOnly')]);
    // What the damage overview's log adds for this hit (asked for once, here on the next hover when not ready): its
    // kind and part where the row has none, the damage booked on the unit's own row of the moment, modules and crew.
    const log = soon(damageLogSteps, rowsOf(d));
    const ei = log instanceof Promise ? undefined : log.value.byRow.get(h.row);
    const de = ei === undefined || log instanceof Promise ? null : log.value.events.at(ei);
    const said = (key: string) => detail.some(([k]) => k === t(key));
    if (de && !said('vehicle.card.hitType')) rows.push([t('vehicle.card.hitType'), t(`damage.kind.${de.kind}`)]);
    if (de && de.part && !said('vehicle.card.partStruck')) rows.push([t('vehicle.card.partStruck'), partWords(de.part)]);
    if (de && de.amount !== null && !said('vehicle.card.damage'))
      rows.push([t('vehicle.card.damage'), num(de.amount, 0) + (de.amountShells > 1 ? ` ${t('damage.together', { n: de.amountShells })}` : '')]);
    // The hit's own list of parts and crew (`hitDetailRows`) says it already; without one, the log's.
    const listed = !!h.parts?.length;
    if (de && !listed && de.damaged.length) rows.push([t('damage.state.damaged'), partList(de.damaged)]);
    if (de && !listed && de.destroyed.length) rows.push([t('damage.state.destroyed'), partList(de.destroyed)]);
    else if (!listed && h.modules > 0) rows.push([t('vehicle.card.modules'), String(h.modules)]);
    if (de && !listed && de.crew) rows.push([t('damage.group.crew'), t('damage.crew', { n: de.crew })]);
    const what = h.killingShot ? t('vehicle.card.killingShot') : t(`vehicle.outcome.${h.outcome}`);
    const kindChip = de ? `<i class="hit-mark-swatch" style="background:${kindFill(de.kind)}"></i>` : '';
    el.innerHTML =
      `<div class="hh"><i class="hit-mark-swatch" style="background:${css(OUTCOME_COLOURS[h.outcome])}"></i>${kindChip}${esc(what)} · ${esc(h.victim || h.vehicle)}</div>` +
      `<div class="hg">${rows.map(([k, v]) => `<span>${esc(k)}</span><b>${esc(v)}</b>`).join('')}</div>`;
    el.style.display = '';
  }, on && !!engine);

  if (!on) return null;
  return <div className="replay-hover hit-mark-tip" ref={box} style={{ display: 'none' }} />;
}
