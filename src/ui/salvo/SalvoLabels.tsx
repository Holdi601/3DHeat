import { useRef } from 'react';
import { useReplayStore } from '../../state/replayStore';
import { useStore } from '../../state/store';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { t, useLang } from '../../i18n';
import { useUnits } from '../../state/unitsStore';
import { formatDistance } from '../../units/format';
import type { UnitPrefs } from '../../units/units';
import type { AimFix } from '../../salvo/aimLines';
import './salvo.css';

/** At most this many arrows get their words (the newest volleys of the shooters drawn). */
const MOST = 8;

/** Decimals for how far off an aim was: a bullet at a person misses by a hand's width, a shell at a ship by a street. */
export const offDigits = (metres: number): number => (Math.abs(metres) < 1 ? 2 : Math.abs(metres) < 10 ? 1 : 0);
export const formatOff = (metres: number, u: UnitPrefs): string => formatDistance(metres, u, offDigits(metres));

/** A correction in plain words: "Aim 180 m further left, 90 m further". */
export function fixWords(f: AimFix, dist: (m: number) => string): string {
  const parts: string[] = [];
  if (f.side) parts.push(t(f.side < 0 ? 'salvo.fix.left' : 'salvo.fix.right', { m: dist(Math.abs(f.side)) }));
  if (f.range) parts.push(t(f.range > 0 ? 'salvo.fix.far' : 'salvo.fix.near', { m: dist(Math.abs(f.range)) }));
  if (f.up) parts.push(t(f.up > 0 ? 'salvo.fix.up' : 'salvo.fix.down', { m: dist(Math.abs(f.up)) }));
  return t('salvo.fix.aim', { parts: parts.join(', ') });
}

/**
 * The words of the correction arrows the aim layer drew this frame (`render/salvoLines.ts`, `labels`), each at its
 * arrow's middle on the screen. Placed right after the engine's frame, from the same camera; no layout read.
 */
export function SalvoLabels() {
  useLang();
  const engine = useEngine();
  const units = useUnits();
  const on = useReplayStore((s) => s.aids.salvos !== 'off');
  const mode = useStore((s) => s.mode);
  const root = useRef<HTMLDivElement>(null);
  useAnimationFrame(() => {
    const el = root.current;
    if (!el || !engine) return;
    const labels = engine.salvos.labels;
    const n = Math.min(labels.length, MOST);
    while (el.children.length < n) {
      const d = document.createElement('div');
      d.className = 'salvo-fix';
      el.appendChild(d);
    }
    for (let i = 0; i < el.children.length; i++) {
      const c = el.children[i] as HTMLDivElement;
      const l = i < n ? labels[i] : null;
      const p = l ? engine.toScreen(l.at[0], l.at[1], l.at[2]) : null;
      if (!l || !p) {
        if (c.style.display !== 'none') c.style.display = 'none';
        continue;
      }
      const text = fixWords(l.fix, (m) => formatOff(m, units));
      if (c.textContent !== text) c.textContent = text;
      if (c.style.display === 'none') c.style.display = '';
      c.style.transform = `translate(${p[0].toFixed(1)}px, ${p[1].toFixed(1)}px) translate(-50%, -140%)`;
    }
  }, on && mode === 'team' && !!engine);
  if (!on || mode !== 'team') return null;
  return <div className="salvo-fixes" ref={root} aria-hidden="true" />;
}
