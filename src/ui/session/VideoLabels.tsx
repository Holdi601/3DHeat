/**
 * The host's labels over the video picture (Stage 8, `session/videoLabels.ts`): each in its own
 * layer's container and classes, placed each frame through the engine's `project` - which, while
 * the video plays, is the view the picture on screen was drawn with. Lines (an engagement, a
 * pair) in one SVG over them.
 */

import { useRef } from 'react';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { useVideoStore } from '../../session/video';
import { useVideoLabels, type WorldLabel } from '../../session/videoLabels';

export function VideoLabels() {
  const engine = useEngine();
  const on = useVideoStore((s) => s.state === 'on');
  const root = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const groups = useRef(new Map<string, { el: HTMLDivElement; pool: HTMLDivElement[] }>());
  const lines = useRef<SVGLineElement[]>([]);

  useAnimationFrame(() => {
    const host = root.current;
    const s = svg.current;
    if (!engine || !host || !s) return;
    const labels = useVideoLabels.getState().labels;
    const W = engine.canvas.clientWidth;
    const H = engine.canvas.clientHeight;
    const used = new Map<string, number>();
    let nl = 0;
    // The picture's box on the canvas, for what is held on the screen.
    const v = document.querySelector<HTMLVideoElement>('video.session-video');
    let bx = 0;
    let by = 0;
    let bw = W;
    let bh = H;
    if (v?.videoWidth && useVideoStore.getState().shared) {
      const k = Math.min(W / v.videoWidth, H / v.videoHeight);
      bw = v.videoWidth * k;
      bh = v.videoHeight * k;
      bx = (W - bw) / 2;
      by = (H - bh) / 2;
    }
    const shared = useVideoStore.getState().shared;
    const place = (l: WorldLabel) => {
      // Placed for the host's camera: only over the host's own view.
      if (l.hc && !shared) return;
      const p = l.s ? { x: bx + l.s[0] * bw, y: by + l.s[1] * bh } : engine.project(l.p[0], l.p[1], l.p[2]);
      if (!p) return;
      if (l.q) {
        const q = engine.project(l.q[0], l.q[1], l.q[2]);
        if (!q) return;
        let ln = lines.current[nl];
        if (!ln) {
          ln = document.createElementNS('http://www.w3.org/2000/svg', 'line');
          s.appendChild(ln);
          lines.current.push(ln);
        }
        nl++;
        ln.setAttribute('x1', p.x.toFixed(1));
        ln.setAttribute('y1', p.y.toFixed(1));
        ln.setAttribute('x2', q.x.toFixed(1));
        ln.setAttribute('y2', q.y.toFixed(1));
        ln.setAttribute('stroke', l.st?.stroke ?? '#ffd166');
        ln.setAttribute('stroke-width', l.st?.width ?? '1.5');
        ln.setAttribute('stroke-dasharray', l.st?.dash ?? '');
        ln.style.display = '';
        return;
      }
      const x = p.x + (l.dx ?? 0);
      const y = p.y + (l.dy ?? 0);
      if (x < -200 || y < -100 || x > W + 200 || y > H + 100) return;
      let g = groups.current.get(l.g);
      if (!g) {
        const el = document.createElement('div');
        el.className = l.g;
        host.appendChild(el);
        g = { el, pool: [] };
        groups.current.set(l.g, g);
      }
      const n = used.get(l.g) ?? 0;
      used.set(l.g, n + 1);
      let el = g.pool[n];
      if (!el) {
        el = document.createElement('div');
        g.el.appendChild(el);
        g.pool.push(el);
      }
      if (l.img && l.sz) {
        // A picture (a HUD, a chart): an image of its size on the picture, nothing else in it.
        el.removeAttribute('style');
        el.className = 'video-label-img';
        let im = el.firstElementChild as HTMLImageElement | null;
        if (!im || im.tagName !== 'IMG') {
          el.textContent = '';
          im = document.createElement('img');
          im.alt = '';
          el.appendChild(im);
        }
        if (im.src !== l.img) im.src = l.img;
        el.style.width = `${(l.sz[0] * bw).toFixed(1)}px`;
        el.style.height = `${(l.sz[1] * bh).toFixed(1)}px`;
        el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -50%)`;
        el.dataset.at = `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
        return;
      }
      if (el.firstElementChild?.tagName === 'IMG') el.textContent = '';
      // Another label's inline style must not stay on the element it reuses.
      el.removeAttribute('style');
      if (el.className !== l.k) el.className = l.k;
      if (el.textContent !== l.t) el.textContent = l.t;
      for (const [k, v] of Object.entries(l.st ?? {})) {
        if (k.startsWith('--')) el.style.setProperty(k, v);
        else (el.style as unknown as Record<string, string>)[k] = v;
      }
      el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)${l.tf ? ` ${l.tf}` : ''}`;
      // Where its point is on the picture (the probes compare it with the host's).
      el.dataset.at = `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
    };
    if (on) for (const l of labels) place(l);
    for (const [name, g] of groups.current) {
      const n = used.get(name) ?? 0;
      for (let i = n; i < g.pool.length; i++) if (g.pool[i].style.display !== 'none') g.pool[i].style.display = 'none';
    }
    for (let i = nl; i < lines.current.length; i++) lines.current[i].style.display = 'none';
  }, !!engine && on);

  if (!on) return null;
  return (
    <div className="video-labels" ref={root}>
      <svg className="video-label-lines" ref={svg} />
    </div>
  );
}
