/**
 * A piece of a panel at its home in the docks (homes.ts): drawn in its fold of
 * the window "Data, map, memory" while that fold is on screen, and not at all
 * otherwise. In the classic layout the piece is drawn where it is, with
 * nothing around it.
 *
 * `at` orders the pieces of one home among each other.
 */

import { useLayoutEffect, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useShell } from '../shell/shellStore';
import { countPiece, useHomes, type HomeId } from './homes';

export function Home({ id, at = 0, children }: { id: HomeId; at?: number; children: ReactNode }) {
  const docks = useShell((s) => s.layout === 'docks');
  const slot = useHomes((s) => s.slots[id] ?? null);
  useLayoutEffect(() => (docks ? countPiece(id) : undefined), [docks, id]);
  if (!docks) return children;
  return (
    slot &&
    createPortal(
      <div className="home-piece" style={{ '--at': at } as CSSProperties}>
        {children}
      </div>,
      slot,
    )
  );
}

/** A small heading between the pieces of a home; the classic layout has its own order and none of these. */
export function HomeHead({ id, at, text }: { id: HomeId; at: number; text: string }) {
  const docks = useShell((s) => s.layout === 'docks');
  return docks ? (
    <Home id={id} at={at}>
      <h4 className="dw-head">{text}</h4>
    </Home>
  ) : null;
}

/** What the classic layout draws there and the docks have elsewhere: say where, in a word. */
export function ClassicOnly({ children }: { in: string; children: ReactNode }) {
  return useShell((s) => s.layout === 'docks') ? null : children;
}
