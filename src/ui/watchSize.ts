/**
 * An element's size, kept in `size` as its layouts say it: read in the frame, it laid the whole page out there. Its
 * first word comes with the first layout. Outside the components that use it, as anything that outlives a render:
 * made in one, it keeps all that render saw - the match of that moment too, after another took its place.
 */
export function watchSize(el: Element, size: { current: { w: number; h: number } | null }): () => void {
  const ro = new ResizeObserver((es) => {
    const r = es[es.length - 1]?.contentRect;
    if (r) size.current = { w: r.width, h: r.height };
  });
  ro.observe(el);
  return () => {
    ro.disconnect();
    size.current = null;
  };
}
