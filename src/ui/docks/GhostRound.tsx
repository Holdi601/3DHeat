/**
 * The second round's players over the one watched, at the same second of
 * their round: pale dashed outlines as tall as a person, no names. Drawn on a
 * canvas over the view, so it is the same in the browser and the desktop app;
 * without a second round there is none and nothing runs.
 */

import { useEffect, useRef } from 'react';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { useRounds } from '../match/Rounds';
import { useRowsDataset } from '../replay/hooks';
import { unitsPerMetre } from '../replay/replayData';
import { useSoonWith } from '../useSoon';
import { dropGhost, ghostAt, ghostOf, ghostSteps, useGhost } from './ghost';

/** A standing person, m. */
const TALL = 1.8;
const WIDE = 0.55;

export function GhostRound() {
  const d = useRowsDataset();
  const id = useGhost((g) => ghostOf(g, d));
  return id === null ? null : <Ghosts id={id} />;
}

function Ghosts({ id }: { id: number }) {
  const engine = useEngine();
  const d = useRowsDataset();
  const rounds = useRounds();
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawn = useRef('');
  const size = useRef<[number, number]>([0, 0]);
  const now = rounds?.round ?? null;
  const r = rounds?.plan.rounds[id] ?? null;
  // Watched itself, or of another match: gone.
  const over = !!rounds && (!r || r.match !== rounds.match.id || now?.id === id);
  useEffect(() => {
    if (over) dropGhost();
  }, [over]);
  const tracks = useSoonWith(() => (d && r ? ghostSteps(d, r) : null), [d, r]);

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const ro = new ResizeObserver(([e]) => {
      size.current = [e.contentRect.width, e.contentRect.height];
      drawn.current = '';
    });
    ro.observe(c);
    return () => ro.disconnect();
  }, []);

  useAnimationFrame(() => {
    const c = canvas.current;
    if (!c || !engine || !d) return;
    const [w, h] = size.current;
    if (!w || !h) return;
    const there = tracks && r && now && !over ? tracks : [];
    // From where the action starts: the preparations are not always as long.
    const t = r && now ? r.live + engine.live.playhead - now.live : 0;
    const p = engine.cameraPose();
    const key = `${there.length}|${t}|${p.position.x}|${p.position.y}|${p.position.z}|${p.forward.x}|${p.forward.y}|${p.forward.z}|${engine.camera.orthoHeight}`;
    if (key === drawn.current) return;
    drawn.current = key;
    const dpr = window.devicePixelRatio || 1;
    const [pw, ph] = [Math.round(w * dpr), Math.round(h * dpr)];
    if (c.width !== pw || c.height !== ph) [c.width, c.height] = [pw, ph];
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const tall = TALL * unitsPerMetre(d);
    const at = { x: 0, y: 0, z: 0 };
    const foot = { x: 0, y: 0 };
    const head = { x: 0, y: 0 };
    g.lineWidth = 1.5;
    g.setLineDash([4, 3]);
    g.strokeStyle = 'rgba(236, 240, 246, 0.8)';
    g.fillStyle = 'rgba(236, 240, 246, 0.1)';
    for (const track of there) {
      if (!ghostAt(track, t, at)) continue;
      if (!engine.projectTo(at.x, at.y, at.z, foot, size.current) || !engine.projectTo(at.x, at.y + tall, at.z, head, size.current)) continue;
      // From above a person is as wide as tall on the picture: a ring at least.
      const high = Math.max(Math.hypot(head.x - foot.x, head.y - foot.y), 9);
      const wide = Math.max(high * (WIDE / TALL), 9);
      const [mx, my] = [(foot.x + head.x) / 2, (foot.y + head.y) / 2];
      if (mx < -wide || mx > w + wide || my < -high || my > h + high) continue;
      g.beginPath();
      g.roundRect(mx - wide / 2, my - high / 2, wide, high, wide / 2);
      g.fill();
      g.stroke();
    }
  }, true);
  return <canvas ref={canvas} className="ghost-round" data-testid="ghost-round" aria-hidden="true" />;
}
