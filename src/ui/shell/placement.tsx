/**
 * Where a section is drawn, apart from what it is. Every panel stays where it
 * is in the code and goes on running (its state, its effects, what it loads);
 * a `<SectionSlot id="heat.filterPanel.title" />` anywhere else in the viewer
 * takes its section over and shows it there, whole. The slot gone, the
 * section is back in its panel. So a layout is made of slots alone: no panel
 * is changed, unmounted or drawn twice.
 *
 * The bars of a tab that are not sections (the heat modes, the match
 * picker...) are `<Movable id="bar.heatModes">` and move the same way.
 *
 *   <SectionSlot id="heat.filterPanel.title" />            as in the side panel: a header that folds
 *   <SectionSlot id="heat.filterPanel.title" frame="bare" />  the content alone, always open, under a title of the host's own
 *   <SectionSlot id="bar.heatModes" fallback={...} />       something else while the tab has none
 *
 * A host whose slots are not always on the page (a page of a drawer, a
 * popover) says so with `registerHost`, so the command palette and "show me
 * where" open it first.
 *
 * What a slot takes is a top-level section, the first of its id on the page.
 * Nothing here runs on the frame path: a section draws again when a slot for
 * it comes or goes.
 */

import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** How a slot shows a section: with its folding header, or its content alone and always open. */
export type SlotFrame = 'fold' | 'bare';

export interface Placement {
  el: HTMLElement;
  frame: SlotFrame;
}

/** The slots of each id, the newest last (it has the section), and the sections of it on the page, the first first. */
const slots = new Map<string, Placement[]>();
const takers = new Map<string, object[]>();
const listeners = new Map<string, Set<() => void>>();

const tell = (id: string) => {
  for (const f of [...(listeners.get(id) ?? [])]) f();
};

function listen(id: string, f: () => void): () => void {
  let set = listeners.get(id);
  if (!set) listeners.set(id, (set = new Set()));
  set.add(f);
  return () => {
    set.delete(f);
    if (!set.size && listeners.get(id) === set) listeners.delete(id);
  };
}

function put<T>(map: Map<string, T[]>, id: string, x: T): () => void {
  map.set(id, [...(map.get(id) ?? []), x]);
  tell(id);
  return () => {
    const left = (map.get(id) ?? []).filter((y) => y !== x);
    if (left.length) map.set(id, left);
    else map.delete(id);
    tell(id);
  };
}

/** Gives the section `id` a place at `el`; returns its end. What `SectionSlot` does, for a host that is not React. */
export function placeSection(id: string, el: HTMLElement, frame: SlotFrame = 'fold'): () => void {
  return put(slots, id, { el, frame });
}

/** Where the section `id` is drawn when it is not in its own panel; null in its panel. */
export function placementOf(id: string): Placement | null {
  return slots.get(id)?.at(-1) ?? null;
}

/** Whether a section with this id is drawn somewhere now: it may have nothing to show on this tab or without data. */
export function sectionThere(id: string): boolean {
  return !!takers.get(id)?.length;
}

/** For a section: its place, or null in its own panel. Of two with one id the first has the slot. */
export function usePlacement(id: string): Placement | null {
  const [me] = useState(() => ({}));
  const sub = useCallback((f: () => void) => listen(id, f), [id]);
  const place = useSyncExternalStore(
    sub,
    () => {
      const first = takers.get(id)?.[0];
      return first === undefined || first === me ? placementOf(id) : null;
    },
    () => null,
  );
  useLayoutEffect(() => put(takers, id, me), [id, me]);
  return place;
}

/** Whether a section with this id is there, for a host that leaves out an empty page. */
export function useSectionThere(id: string): boolean {
  const sub = useCallback((f: () => void) => listen(id, f), [id]);
  return useSyncExternalStore(sub, () => sectionThere(id), () => false);
}

/**
 * A place for a section (or a `Movable`) outside its panel. The element is the
 * host's to style; the section fills its width. `fallback` shows while there
 * is none to put in it.
 */
export function SectionSlot({ id, frame = 'fold', className, fallback }: { id: string; frame?: SlotFrame; className?: string; fallback?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const there = useSectionThere(id);
  // Before the paint: the section never shows in both places, or in none.
  useLayoutEffect(() => (box.current ? placeSection(id, box.current, frame) : undefined), [id, frame]);
  return (
    <>
      <div ref={box} className={`section-slot${className ? ` ${className}` : ''}`} data-slot={id} />
      {!there && fallback}
    </>
  );
}

/** The class a panel's styles hang on (`vehicle-panel`, `tactics-panel`): it goes along with a section placed elsewhere. */
const Scope = createContext<string | undefined>(undefined);

export function SectionScope({ className, children }: { className: string | undefined; children: ReactNode }) {
  const outer = useContext(Scope);
  return <Scope value={className ?? outer}>{children}</Scope>;
}

/** `children` where the placement says: in their own panel (null) as they are, else in the slot, with the panel's class. */
export function Placed({ place, children }: { place: Placement | null; children: ReactNode }) {
  const scope = useContext(Scope);
  if (!place) return children;
  return createPortal(scope ? <div className={scope}>{children}</div> : children, place.el);
}

/** The parts of a tab that are no sections and can be placed like one. */
export const MOVABLES = ['bar.heatModes', 'bar.heatDisplay', 'bar.difference', 'bar.matchView', 'bar.matches', 'bar.planHead', 'bar.missionFlow'] as const;

/** A bar of a tab that a slot may take, as it takes a section. */
export function Movable({ id, children, onlyPlaced = false }: { id: (typeof MOVABLES)[number]; children: ReactNode; /** Shown only in its slot: with the slot's page closed, nowhere (not in place, where it would crowd a bar). */ onlyPlaced?: boolean }) {
  const place = usePlacement(id);
  if (!place && onlyPlaced) return null;
  return <Placed place={place}>{children}</Placed>;
}

// ---------------------------------------------------------------- hosts

/** A host that shows its slots only sometimes. */
export interface SectionHost {
  /** Whether it has a place for the section on this tab, shown now or not. */
  has: (id: string) => boolean;
  /** Shows that place: opens the drawer, turns to the page. `label`: for this control of it, where its controls are apart. */
  show: (id: string, label?: string) => void;
  /** The element that place is once shown, where it is not the section itself (ui/docks/homes.ts). */
  find?: (id: string, label?: string) => HTMLElement | null;
}

const hosts: SectionHost[] = [];

/** A host, for as long as it is there; returns its removal. */
export function registerHost(h: SectionHost): () => void {
  hosts.push(h);
  return () => {
    const i = hosts.indexOf(h);
    if (i >= 0) hosts.splice(i, 1);
  };
}

/** Asks the host that has the section to show it; false when none has: it is in the side panel then. */
export function showInHost(id: string, label?: string): boolean {
  for (let i = hosts.length - 1; i >= 0; i--) {
    if (!hosts[i].has(id)) continue;
    hosts[i].show(id, label);
    return true;
  }
  return !!placementOf(id);
}

/** The place itself of a section whose host draws it apart (`SectionHost.find`): undefined when none does, null while it is not drawn yet. */
export function hostPlace(id: string, label?: string): HTMLElement | null | undefined {
  for (let i = hosts.length - 1; i >= 0; i--) if (hosts[i].find && hosts[i].has(id)) return hosts[i].find!(id, label);
  return undefined;
}

/** The elements sections are drawn in, for the lookups that go through the page (the palette, the usage statistics, the help). */
export const SECTION_PLACES = '.sidebar, .section-slot, .dw';
