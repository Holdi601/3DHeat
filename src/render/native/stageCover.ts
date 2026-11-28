/**
 * Views that cover the whole stage (the Library, a dashboard over all of the view): while one
 * is up nobody sees the picture, so the native viewport stops drawing and presenting it
 * (`viewport_hide`, `NativeRenderer`) and draws again, as it was, once the last one goes. In
 * the browser the page's own engine draws under the view as before; nothing listens there.
 */

const covers = new Set<string>();
const listeners = new Set<(covered: boolean) => void>();

/** View `id` covers the stage (`on`) or no longer does. */
export function coverStage(id: string, on: boolean): void {
  const was = covers.size > 0;
  if (on) covers.add(id);
  else covers.delete(id);
  const now = covers.size > 0;
  if (now !== was) for (const f of [...listeners]) f(now);
}

/** Whether any view covers the stage now. */
export function stageCovered(): boolean {
  return covers.size > 0;
}

/** Called with each change of `stageCovered`; returns the unsubscribe. */
export function onStageCover(f: (covered: boolean) => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}
