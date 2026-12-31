/** Where a chart is: in the Charts bar or in the world as a sign, and from one to the other. */

import type { Engine } from '../../render/engine';
import { STARTER, useBar } from '../../volumes/signs/bar';
import { ALL, newSignId, type Sign } from '../../volumes/signs/sign';
import { useSignStore } from '../../volumes/signs/store';
import type { Vec3 } from '../../volumes/volume';

/** The place in the middle of the view: where a sign with no area of its own is put. */
export function lookedAt(engine: Engine | null): Vec3 | undefined {
  const [w, h] = engine?.viewSize() ?? [0, 0];
  const p = w > 0 ? engine!.worldAt(w / 2, h / 2) : null;
  return p ? [p.x, p.y, p.z] : undefined;
}

/** A starting chart is changed as a copy of it that is the document's own; its id then, or the one it had. */
export function own(sign: Sign): string {
  if (!sign.id.startsWith(STARTER)) return sign.id;
  const id = newSignId();
  const st = useSignStore.getState();
  st.add(sign.volumeId, sign.spec, { ...sign, id, from: sign.id });
  st.closeEditor();
  useBar.setState((s) => ({ off: [...s.off, sign.id] }));
  return id;
}

export function toBar(id: string): void {
  useSignStore.getState().update(id, { bar: true, collapsed: false });
  useBar.setState({ open: true });
}

/** Out of the bar and into the world: an area's chart to its area, one of everything to the middle of the view; open there. */
export function toWorld(sign: Sign, engine: Engine | null): void {
  const id = own(sign);
  const st = useSignStore.getState();
  st.update(id, { bar: undefined, collapsed: true, ...(sign.volumeId === ALL && !sign.at ? { at: lookedAt(engine) } : {}) });
  st.setHidden(false);
  st.fold(id, false);
}

/** Taken out of the bar for good; a starting one can be brought back. */
export function takeOut(sign: Sign): void {
  if (sign.id.startsWith(STARTER)) useBar.setState((s) => ({ off: [...s.off, sign.id] }));
  else useSignStore.getState().remove(sign.id);
}
