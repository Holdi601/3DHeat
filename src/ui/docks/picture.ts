/**
 * The view as a picture to paste: what is drawn, the players' names on it, a
 * line above saying what it is of with the filters in force, and the heat's
 * scale. One frame is read back when asked for, never on the frame path.
 */

import { valueLabel } from '../../data/valueWords';
import { teamName } from '../replay/replayView';
import { int, num, t } from '../../i18n';
import type { Engine } from '../../render/engine';
import { useStore } from '../../state/store';
import { spanOf } from '../../state/timeSpan';
import type { Dataset, FilterSpec } from '../../state/types';
import { downloadBlob } from '../../volumes/export';
import { toast } from '../shell/kit';
import { minutes, spanText } from './SpanBar';
import { isEachSplit } from '../../versus/pair';

/** Values of a filter named before "+n". */
const NAMED = 3;

const few = (names: string[]) => (names.length > NAMED ? `${names.slice(0, NAMED).join(', ')} +${int(names.length - NAMED)}` : names.join(', '));

/** A filter in words: "Weapon: rifle, pistol +2". */
export function filterWords(d: Dataset, f: FilterSpec): string {
  if (f.kind === 'range') return `${f.column}: ${num(f.min, 1)} – ${num(f.max, 1)}`;
  if (f.kind === 'categories') {
    const col = d.attrs.find((a) => a.name === f.column);
    if (col && !col.categories) return `${f.column}: ${few(f.allowed.map((v) => int(v))) || '—'}`;
    return `${f.column}: ${few(f.allowed.map((i) => (col?.categories?.[i] ? valueLabel(f.column, col.categories[i]) : '—'))) || '—'}`;
  }
  const labels = f.kind === 'teams' ? d.teamLabels : d.personLabels;
  // Only a few hidden of many: who is left out says more than who is in.
  const all = labels.length;
  if (f.kind === 'persons' && f.allowed.length > all / 2) return t('docks.picture.without', { n: int(all - f.allowed.length) });
  return few(f.allowed.map((i) => (f.kind === 'teams' ? teamName(d, i) || labels[i] : labels[i]) ?? String(i)));
}

const MODE: Record<string, string> = { 'heat-difference': 'difference', 'heat-teams': 'teamHeat', 'heat-lines': 'lineHeat' };

/** What the picture is of: the map, the data, the time shown; and the filters, each on its own. */
export function pictureWords(playhead: number): { title: string; rest: string[] } {
  const s = useStore.getState();
  const d = s.dataset;
  const title = [s.level?.name, d?.name].filter(Boolean).join(' · ') || '3DHeat';
  const byGroup = s.mode === 'heat-teams' && isEachSplit(s.split);
  const rest: string[] = d ? [t(s.mode === 'team' ? 'docks.picture.players' : byGroup ? 'app.mode.byGroup.label' : `app.mode.${MODE[s.mode] ?? 'heat'}.label`)] : [];
  if (d?.time) {
    const tl = s.timeline;
    const at = minutes(playhead - d.timeRange[0]);
    const span = spanOf(tl);
    rest.push(
      s.mode === 'team'
        ? at
        : tl.mode === 'all'
          ? t('docks.time.whole')
          : span
            ? spanText(span, d.timeRange)
            : tl.window === 'cumulative'
              ? `${t('docks.time.upToNow')}: ${at}`
              : tl.window === 'fixed'
                ? `${t('docks.time.last', { s: num(tl.windowSeconds, 0) })}: ${at}`
                : `${t('docks.time.instant')}: ${at}`,
    );
  }
  if (d) {
    const hidden = Object.entries(s.teamVisibility).filter(([, on]) => on === false).map(([i]) => teamName(d, Number(i)) || (d.teamLabels[Number(i)] ?? i));
    if (hidden.length) rest.push(t('docks.picture.noTeam', { names: few(hidden) }));
    for (const f of s.filters) rest.push(filterWords(d, f));
  }
  return { title, rest };
}

/** The labels and the scale the page draws over the view, where they are. */
function drawPage(g: CanvasRenderingContext2D, stage: HTMLElement, k: number, top: number): void {
  const at = stage.getBoundingClientRect();
  const font = (px: number, bold = false) => `${bold ? '600 ' : ''}${Math.round(px * k)}px system-ui, sans-serif`;
  const box = (r: DOMRect) => [(r.left - at.left) * k, (r.top - at.top) * k + top, r.width * k, r.height * k] as const;
  const seen = (el: Element) => {
    const r = el.getBoundingClientRect();
    const c = getComputedStyle(el);
    return r.width > 0 && r.right > at.left && r.left < at.right && r.bottom > at.top && r.top < at.bottom && c.visibility !== 'hidden' && c.display !== 'none' && Number(c.opacity) > 0.05;
  };
  g.textBaseline = 'middle';
  for (const el of stage.querySelectorAll<HTMLElement>('.replay-label')) {
    if (!seen(el)) continue;
    const [x, y, w, h] = box(el.getBoundingClientRect());
    g.fillStyle = 'rgba(12, 14, 18, 0.72)';
    g.fillRect(x, y, w, h);
    g.fillStyle = getComputedStyle(el).color;
    g.font = font(12, true);
    const lines = el.innerText.split('\n').filter(Boolean);
    lines.forEach((line, i) => g.fillText(line, x + 5 * k, y + ((i + 0.5) * h) / lines.length, Math.max(1, w - 8 * k)));
  }
  const legend = stage.querySelector<HTMLElement>('.heat-legend');
  if (legend && seen(legend)) {
    const [x, y, w, h] = box(legend.getBoundingClientRect());
    g.fillStyle = 'rgba(12, 14, 18, 0.82)';
    g.fillRect(x, y, w, h);
    const bar = legend.querySelector('.heat-legend-bar');
    if (bar) {
      const [bx, by, bw, bh] = box(bar.getBoundingClientRect());
      const { positive, negative } = useStore.getState().heat.scheme;
      const both = !!legend.querySelector('.heat-legend-mid');
      const ramp = g.createLinearGradient(bx, 0, bx + bw, 0);
      const stop = (s: (typeof positive)[number], pos: number) => ramp.addColorStop(Math.max(0, Math.min(1, pos)), `rgba(${s.rgb.join(', ')}, ${s.alpha})`);
      if (both) for (const s of negative) stop(s, 0.5 - s.pos / 2);
      for (const s of positive) stop(s, both ? 0.5 + s.pos / 2 : s.pos);
      g.fillStyle = ramp;
      g.fillRect(bx, by, bw, bh);
    }
    g.fillStyle = '#e8eaee';
    g.font = font(11);
    for (const el of legend.querySelectorAll<HTMLElement>('.heat-legend-head > span, .heat-legend-sides span, .heat-legend-ticks span, .heat-legend-unit')) {
      const [tx, ty, tw, th] = box(el.getBoundingClientRect());
      g.fillText(el.innerText, tx, ty + th / 2, Math.max(1, tw + 2));
    }
  }
}

/** The scale stands in the bar over the view: into the picture's corner with it, as the legend would be. */
function drawScale(g: CanvasRenderingContext2D, k: number, right: number, bottom: number): void {
  const bar = document.querySelector<HTMLElement>('.dock-scale');
  const words = bar?.querySelector<HTMLElement>('.dock-scale-is')?.innerText.replace(/\s+/g, ' ').trim();
  if (!words) return;
  const { positive } = useStore.getState().heat.scheme;
  g.font = `600 ${Math.round(12 * k)}px system-ui, sans-serif`;
  const wide = 120 * k;
  const w = wide + g.measureText(words).width + 30 * k;
  const h = 28 * k;
  const x = right - w - 12 * k;
  const y = bottom - h - 12 * k;
  g.fillStyle = 'rgba(12, 14, 18, 0.82)';
  g.fillRect(x, y, w, h);
  const ramp = g.createLinearGradient(x + 10 * k, 0, x + 10 * k + wide, 0);
  for (const s of positive) ramp.addColorStop(Math.max(0, Math.min(1, s.pos)), `rgba(${s.rgb.join(', ')}, ${s.alpha})`);
  g.fillStyle = ramp;
  g.fillRect(x + 10 * k, y + 9 * k, wide, 10 * k);
  // Past the right handle everything is at full brightness, as in the bar.
  const full = fullFrom(bar!.querySelector<HTMLElement>('.hi')?.style.left ?? '');
  g.fillStyle = '#ffffff';
  g.fillRect(x + 10 * k + wide * full, y + 9 * k, wide * (1 - full), 10 * k);
  g.fillStyle = '#e8eaee';
  g.textBaseline = 'middle';
  g.fillText(words, x + wide + 20 * k, y + h / 2);
}

/** Where the right handle stands ("62.5%") as a share of the ramp; the end where nothing says. */
export function fullFrom(left: string): number {
  const v = parseFloat(left) / 100;
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
}

/** The view with its line above and what the page draws over it; null when no frame can be read. */
export async function viewPicture(engine: Engine): Promise<Blob | null> {
  engine.invalidate(1);
  const f = await engine.captureFrame();
  const stage = engine.canvas.closest<HTMLElement>('.stage') ?? engine.canvas.parentElement;
  if (!f || !f.width || !f.height || !stage) return null;
  const k = f.width / Math.max(1, engine.canvas.clientWidth);
  const { title, rest } = pictureWords(engine.live.playhead);
  const head = Math.round(38 * k);
  const c = document.createElement('canvas');
  c.width = f.width;
  c.height = f.height + head;
  const g = c.getContext('2d');
  if (!g) return null;
  g.fillStyle = '#0d1014';
  g.fillRect(0, 0, c.width, c.height);
  const picture = new OffscreenCanvas(f.width, f.height);
  picture.getContext('2d')!.putImageData(new ImageData(Uint8ClampedArray.from(f.rgba), f.width, f.height), 0, 0);
  g.drawImage(picture, 0, head);
  drawPage(g, stage, k, head);
  if (!stage.querySelector('.heat-legend')) drawScale(g, k, c.width, c.height);
  g.textBaseline = 'middle';
  g.fillStyle = '#ffffff';
  g.font = `600 ${Math.round(14 * k)}px system-ui, sans-serif`;
  const x = 12 * k;
  g.fillText(title, x, head / 2, c.width * 0.5);
  const after = x + Math.min(g.measureText(title).width, c.width * 0.5) + 12 * k;
  g.fillStyle = '#b9bfc9';
  g.font = `${Math.round(13 * k)}px system-ui, sans-serif`;
  if (rest.length) g.fillText(rest.join('  ·  '), after, head / 2, Math.max(1, c.width - after - x));
  return new Promise((r) => c.toBlob(r, 'image/png'));
}

let busy = false;

/** The view on the clipboard as a picture, and the offer to keep it as a file; where the clipboard takes none, the file at once. */
export async function copyPicture(engine: Engine): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    const made = viewPicture(engine);
    // Written with the promise in hand: the browser only takes it while the press still counts.
    const blob = made.then((b) => b ?? Promise.reject(new Error('no picture')));
    let copied = false;
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      copied = true;
    } catch {
      copied = false;
    }
    const b = await made.catch(() => null);
    if (!b) return toast(t('docks.picture.failed'), 'bad', 4000);
    const save = () => downloadBlob(`3dheat-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`, b);
    if (copied) toast(t('docks.picture.copied'), 'good', 7000, 'picture', { label: t('docks.picture.save'), run: save });
    else {
      save();
      toast(t('docks.picture.saved'), 'good', 4000, 'picture');
    }
  } finally {
    busy = false;
  }
}

/** Whether Ctrl+C is for a text: a stretch of it marked. */
export const textMarked = () => !!window.getSelection()?.toString();
