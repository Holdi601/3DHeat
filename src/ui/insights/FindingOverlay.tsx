/**
 * Over the view: the findings' numbers at their places, and while one is
 * shown a bar that says which, steps to the next and goes back to where the
 * user was. The numbers are placed each frame without React, as the other
 * labels over the view are.
 */

import { useMemo, useRef } from 'react';
import { int, t, useLang } from '../../i18n';
import { useInsights } from '../../insights/store';
import type { Insight } from '../../insights/types';
import { nativeLabels } from '../../render/native/labels/layer';
import { useStore } from '../../state/store';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { plainInsight } from './plain';
import { backToMyView, numbered, pickInsight, stepInsight } from './show';
import { useWayBack } from '../shell/wayBack';
import './insights.css';

/** Numbers drawn at most: beyond these the list says it better. */
const MOST_MARKS = 20;

export function FindingOverlay() {
  useLang();
  const report = useInsights((s) => s.report);
  const selected = useInsights((s) => s.selected);
  const marks = useInsights((s) => s.marks);
  const flat = useStore((s) => !!s.dataset);
  if (!report?.insights.length || !flat) return null;
  return (
    <>
      {marks && <Marks list={report.insights} />}
      {selected && <Bar list={report.insights} selected={selected} />}
    </>
  );
}

function Bar({ list, selected }: { list: Insight[]; selected: string }) {
  const engine = useEngine();
  const at = list.findIndex((i) => i.id === selected);
  useWayBack('finding', () => backToMyView(engine), at >= 0, true);
  if (at < 0) return null;
  return (
    <div className="ins-viewbar" role="status">
      <button onClick={() => stepInsight(-1, engine, list)} aria-label={t('insights.bar.prev')} title={t('insights.bar.prev')}>
        ‹
      </button>
      <span>{t('insights.bar', { n: int(at + 1), of: int(list.length) })}</span>
      <button onClick={() => stepInsight(1, engine, list)} aria-label={t('insights.bar.next')} title={t('insights.bar.next')}>
        ›
      </button>
      <button className="ins-viewbar-back" onClick={() => backToMyView(engine)} title={t('insights.bar.backTitle')}>
        {t('insights.bar.back')}
      </button>
    </div>
  );
}

function Marks({ list }: { list: Insight[] }) {
  const engine = useEngine();
  const report = useInsights((s) => s.report);
  const selected = useInsights((s) => s.selected);
  const no = useMemo(() => numbered(list), [list]);
  const placed = useMemo(() => list.filter((i) => i.place).slice(0, MOST_MARKS), [list]);
  const nodes = useRef<(HTMLButtonElement | null)[]>([]);
  useAnimationFrame(() => {
    if (!engine) return;
    const [W, H] = engine.viewSize();
    placed.forEach((ins, i) => {
      const el = nodes.current[i];
      if (!el) return;
      const p = engine.project(ins.place!.x, ins.place!.y, ins.place!.z);
      const on = !!p && p.x > -20 && p.y > -20 && p.x < W + 20 && p.y < H + 20;
      const vis = on ? 'visible' : 'hidden';
      if (el.style.visibility !== vis) el.style.visibility = vis;
      if (!on) return;
      el.style.transform = `translate(${p!.x.toFixed(1)}px, ${p!.y.toFixed(1)}px) translate(-50%, -50%)`;
      nativeLabels.anchor(el, ins.place!.x, ins.place!.y, ins.place!.z);
    });
  }, !!engine);
  return (
    <div className="ins-viewmarks">
      {placed.map((ins, i) => (
        <button
          key={ins.id}
          ref={(el) => {
            nodes.current[i] = el;
          }}
          className={ins.id === selected ? 'on' : ''}
          title={plainInsight(ins, report, report?.dataset.exposure === 'samples').what}
          onClick={() => pickInsight(ins, engine)}
        >
          {int(no.get(ins.id) ?? 0)}
        </button>
      ))}
    </div>
  );
}
