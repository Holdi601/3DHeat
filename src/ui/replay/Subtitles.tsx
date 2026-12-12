import { useRef } from 'react';
import { useStore } from '../../state/store';
import { useReplayStore } from '../../state/replayStore';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { useRowsDataset } from './hooks';
import { subtitlesAt, subtitlesSoon } from './subtitleRows';
import './replay.css';

/** The recording's messages, comments and chat at the bottom of the view as they are said, as Tacview shows comments. */
export function Subtitles() {
  const engine = useEngine();
  // Its rows only: the ground fit's new heights change nothing here.
  const dataset = useRowsDataset();
  const show = useReplayStore((s) => s.subtitles);
  const box = useRef<HTMLDivElement>(null);
  const on = !!engine && show && !!dataset;

  useAnimationFrame(() => {
    if (!engine || !box.current || !dataset) return;
    // Worked out a slice a frame, not in the render: none shown until done.
    const list = subtitlesSoon(dataset);
    const lines = list ? subtitlesAt(list, engine.live.playhead, useStore.getState().team.session) : [];
    const html = lines.map((s) => `<div>${s.who ? `<b>${esc(s.who)}:</b> ` : ''}${esc(s.text)}</div>`).join('');
    if (box.current.innerHTML !== html) box.current.innerHTML = html;
    box.current.style.display = lines.length ? '' : 'none';
  }, on);

  if (!on) return null;
  return <div className="replay-subtitles" ref={box} style={{ display: 'none' }} />;
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;'));
}
