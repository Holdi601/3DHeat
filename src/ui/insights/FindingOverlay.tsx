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
/** Two numbers nearer than this (px) would lie on each other. */
const APART = 25;
/** Where a number goes that has no room at its place: round it, near first. */
const ROUND: [number, number][] = [APART, 2 * APART].flatMap((r) => Array.from({ length: 8 }, (_, i): [number, number] => [r * Math.cos((i * Math.PI) / 4), r * Math.sin((i * Math.PI) / 4)]));

/** The offset a number at `x`, `y` gets so it lies on none of `taken`: the one it had if that still does, then none, then round it. */
export function apart(x: number, y: number, taken: readonly [number, number][], had: [number, number]): [number, number] {
  const free = ([dx, dy]: [number, number]) => taken.every(([a, b]) => Math.hypot(a - x - dx, b - y - dy) >= APART - 0.5);
  if (free([0, 0])) return [0, 0];
  if (free(had)) return had;
  return ROUND.find(free) ?? [0, 0];
}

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
  const lines = useRef<(HTMLElement | null)[]>([]);
  const offs = useRef<[number, number][]>([]);
  useAnimationFrame(() => {
    if (!engine) return;
    const [W, H] = engine.viewSize();
    const taken: [number, number][] = [];
    // The one shown keeps its place, the others make room.
    const first = placed.findIndex((i) => i.id === selected);
    const order = first < 0 ? placed.map((_, i) => i) : [first, ...placed.map((_, i) => i).filter((i) => i !== first)];
    for (const i of order) {
      const ins = placed[i];
      const el = nodes.current[i];
      const line = lines.current[i];
      if (!el || !line) continue;
      const p = engine.project(ins.place!.x, ins.place!.y, ins.place!.z);
      const on = !!p && p.x > -20 && p.y > -20 && p.x < W + 20 && p.y < H + 20;
      const vis = on ? 'visible' : 'hidden';
      if (el.style.visibility !== vis) el.style.visibility = vis;
      if (!on) {
        if (line.style.visibility !== vis) line.style.visibility = vis;
        continue;
      }
      const off = apart(p!.x, p!.y, taken, offs.current[i] ?? [0, 0]);
      offs.current[i] = off;
      taken.push([p!.x + off[0], p!.y + off[1]]);
      el.style.transform = `translate(${(p!.x + off[0]).toFixed(1)}px, ${(p!.y + off[1]).toFixed(1)}px) translate(-50%, -50%)`;
      // Moved aside: a hair line to where it belongs.
      const long = Math.hypot(...off);
      const seen = long ? 'visible' : 'hidden';
      if (line.style.visibility !== seen) line.style.visibility = seen;
      if (long) line.style.transform = `translate(${p!.x.toFixed(1)}px, ${p!.y.toFixed(1)}px) rotate(${Math.atan2(off[1], off[0]).toFixed(3)}rad) scaleX(${long.toFixed(1)})`;
      nativeLabels.anchor(el, ins.place!.x, ins.place!.y, ins.place!.z);
    }
  }, !!engine);
  return (
    <div className="ins-viewmarks">
      {/* All lines first: they run under every number. */}
      {placed.map((ins, i) => (
        <i key={ins.id} ref={(el) => void (lines.current[i] = el)} aria-hidden />
      ))}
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
