/**
 * `el`'s place on the page, given to `put` whenever it may have changed: when the element, one of the elements it lies
 * in or the window changes size (a panel opening beside the view shrinks the view's box). Read in the observer's
 * callback, where the layout is fresh, never in the frame. Returns the stop.
 */
export function watchRect(el: Element, put: (r: { left: number; top: number; width: number }) => void): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};
  const read = () => {
    const r = el.getBoundingClientRect();
    put({ left: r.left, top: r.top, width: r.width });
  };
  const ro = new ResizeObserver(read);
  for (let e: Element | null = el; e; e = e.parentElement) ro.observe(e);
  window.addEventListener('resize', read);
  return () => {
    ro.disconnect();
    window.removeEventListener('resize', read);
  };
}
