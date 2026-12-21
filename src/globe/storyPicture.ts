/**
 * What a story writes over the globe - title, sentence, large total, named
 * places, source - drawn on a canvas, so the live view and the video show the
 * very same. Sizes follow the picture's height.
 */

import type { CameraFrame } from './camera';
import { project } from './camera';
import { behindHorizon, geodeticToEcef, WGS84, type Vec3d } from './geodesy';
import type { Story, StoryMoment } from './story';

export interface StoryWords {
  total: string;
  /** What the total is of, and where. */
  of: string;
  area: string;
  share: string;
  /** The share as a plain number, for a sentence. */
  percent: string;
  source: string;
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
const FONT = 'system-ui, "Segoe UI", sans-serif';

/** Breaks a sentence into lines no wider than `width`. */
export function wrapText(measure: (s: string) => number, text: string, width: number): string[] {
  const out: string[] = [];
  for (const part of text.split('\n')) {
    let line = '';
    for (const w of part.split(/\s+/)) {
      const next = line ? `${line} ${w}` : w;
      if (line && measure(next) > width) {
        out.push(line);
        line = w;
      } else line = next;
    }
    out.push(line);
  }
  return out;
}

export const fillWords = (s: string, w: StoryWords): string => s.replace(/\{(total|share|area|of)\}/g, (_, k: 'total' | 'share' | 'area' | 'of') => w[k === 'share' ? 'percent' : k]);

export function drawStory(ctx: Ctx, f: CameraFrame, width: number, height: number, story: Story, m: StoryMoment, w: StoryWords): void {
  const step = story.steps[m.step];
  // The story was changed under a moment still on its way out: nothing to write for it.
  if (!step) return;
  const u = height / 1080;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.textBaseline = 'alphabetic';
  // Named places: a dot, a thin stem, the name on a dark tag.
  const p: Vec3d = [0, 0, 0];
  const placed = { ...f, width, height, pixelScale: (f.pixelScale * height) / f.height };
  for (const l of step.labels) {
    geodeticToEcef(WGS84, l.lat, l.lon, 0, p);
    if (behindHorizon(WGS84, f.eye, p)) continue;
    const s = project(placed, p);
    if (!s) continue;
    ctx.globalAlpha = m.words;
    ctx.font = `600 ${22 * u}px ${FONT}`;
    const tw = ctx.measureText(l.text).width;
    const top = s.y - 92 * u;
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = Math.max(1, 1.5 * u);
    ctx.beginPath();
    ctx.moveTo(s.x, s.y);
    ctx.lineTo(s.x, top);
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(s.x, s.y, 4 * u, 0, 7);
    ctx.fill();
    ctx.fillStyle = 'rgba(10,14,22,0.86)';
    ctx.beginPath();
    ctx.roundRect(s.x - tw / 2 - 12 * u, top - 36 * u, tw + 24 * u, 38 * u, 8 * u);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.fillText(l.text, s.x, top - 9 * u);
  }
  // The total: top right on a dark pane.
  ctx.textAlign = 'left';
  if (story.total && w.total) {
    ctx.globalAlpha = 1;
    ctx.font = `700 ${64 * u}px ${FONT}`;
    // As wide as the figures at their widest, so the pane does not tremble while they count.
    const wide = ctx.measureText(w.total.replace(/\d/g, '0')).width;
    ctx.font = `400 ${22 * u}px ${FONT}`;
    const lines = [w.of, w.area, w.share].filter(Boolean);
    const pane = Math.max(wide, ...lines.map((x) => ctx.measureText(x).width)) + 56 * u;
    const x = width - pane - 40 * u;
    const y = 40 * u;
    ctx.fillStyle = 'rgba(12,17,27,0.72)';
    ctx.beginPath();
    ctx.roundRect(x, y, pane, (112 + (lines.length - 1) * 30 + 26) * u, 14 * u);
    ctx.fill();
    ctx.fillStyle = 'rgba(233,238,247,0.82)';
    ctx.fillText(lines[0] ?? '', x + 28 * u, y + 38 * u);
    ctx.fillStyle = '#fff';
    ctx.font = `700 ${64 * u}px ${FONT}`;
    ctx.fillText(w.total, x + 28 * u, y + 100 * u);
    ctx.fillStyle = 'rgba(233,238,247,0.82)';
    ctx.font = `400 ${22 * u}px ${FONT}`;
    lines.slice(1).forEach((l, i) => ctx.fillText(l, x + 28 * u, y + (134 + i * 30) * u));
  }
  // Title and sentence: bottom left, white with a soft shadow so any ground will do.
  ctx.globalAlpha = m.words;
  ctx.shadowColor = 'rgba(0,0,0,0.9)';
  ctx.shadowBlur = 14 * u;
  const room = Math.min(width - 120 * u, 1100 * u);
  ctx.font = `400 ${30 * u}px ${FONT}`;
  const text = step.text ? wrapText((s) => ctx.measureText(s).width, fillWords(step.text, w), room) : [];
  ctx.font = `700 ${58 * u}px ${FONT}`;
  const title = step.title ? wrapText((s) => ctx.measureText(s).width, fillWords(step.title, w), room) : [];
  let y = height - 96 * u;
  ctx.fillStyle = 'rgba(240,244,250,0.95)';
  ctx.font = `400 ${30 * u}px ${FONT}`;
  for (const l of [...text].reverse()) {
    ctx.fillText(l, 60 * u, y);
    y -= 42 * u;
  }
  if (text.length) y -= 14 * u;
  ctx.fillStyle = '#fff';
  ctx.font = `700 ${58 * u}px ${FONT}`;
  for (const l of [...title].reverse()) {
    ctx.fillText(l, 60 * u, y);
    y -= 66 * u;
  }
  // Where it all comes from: small, always there.
  ctx.globalAlpha = 0.85;
  ctx.shadowBlur = 6 * u;
  ctx.font = `400 ${17 * u}px ${FONT}`;
  const from = w.source ? wrapText((s) => ctx.measureText(s).width, w.source, width - 120 * u) : [];
  from.forEach((l, i) => ctx.fillText(l, 60 * u, height - (20 + (from.length - 1 - i) * 22) * u));
  ctx.restore();
}
