/**
 * The marks on the match's 2D map (ui/replay/TacticalMap.tsx), as they are
 * in the 3D view at this moment: lines, circles and arrows in their colours,
 * pins as dots, the marks on units moving with them.
 */

import { emptyFrame } from '../../marks/frame';
import { pinPoint, strokeLines, type FrameOf } from '../../marks/geometry';
import { markMatchKey } from '../../marks/match';
import { markShown, useMarks } from '../../session/marks';
import type { Engine } from '../../render/engine';

const css = (c: [number, number, number], a = 1) => `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${a})`;

export function drawMarksOnMap(g: CanvasRenderingContext2D, engine: Engine, now: number, toPx: (x: number, z: number) => [number, number]): void {
  const st = useMarks.getState();
  if (!st.visible) return;
  const { pins, strokes } = st.doc;
  if (!pins.length && !strokes.length) return;
  const match = markMatchKey();
  const seen = new Map<number, ReturnType<FrameOf>>();
  const frameOf: FrameOf = (p) => {
    if (!seen.has(p)) {
      const fr = emptyFrame();
      seen.set(p, engine.unitFrame(p, fr) ? fr : null);
    }
    return seen.get(p)!;
  };
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (const s of strokes) {
    if (!markShown(s, match, now, st.nearTime)) continue;
    const hl = s.shape === 'highlight';
    g.strokeStyle = css(s.color, hl ? 0.35 : 0.9);
    g.lineWidth = Math.max(1, (hl ? s.width * 3 : s.width) * 0.6);
    g.beginPath();
    for (const line of strokeLines(s, frameOf))
      line.forEach((q, i) => {
        const [x, y] = toPx(q.x, q.z);
        if (i) g.lineTo(x, y);
        else g.moveTo(x, y);
      });
    g.stroke();
  }
  for (const p of pins) {
    if (!markShown(p, match, now, st.nearTime)) continue;
    const at = pinPoint(p, frameOf);
    const [x, y] = toPx(at.x, at.z);
    g.fillStyle = css(p.color);
    g.beginPath();
    g.arc(x, y, 4, 0, Math.PI * 2);
    g.fill();
  }
  g.restore();
}
