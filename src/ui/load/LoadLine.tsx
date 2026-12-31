import { useEffect, useRef, useState } from 'react';
import { t, useLang } from '../../i18n';
import { loadParts, onLoadChange } from '../../load/register';
import { startLoadSources } from '../../load/sources';
import { useEngine } from '../EngineContext';
import { amount, kindWord, lineOf, listHead, share, type Line } from '../../load/line';
import './loadLine.css';

/** The line reads the register at most this often (never per frame). */
const EVERY_MS = 250;

const HIDDEN: Line = { mode: 'hidden', text: '', items: [], nextMs: null };

/**
 * One line at the edge of the 3D view while anything of the picture is still on its way (load/register.ts): one
 * sentence, and on a click each part with its bar and what it looks like until then. After the last part a short
 * "Everything loaded"; what failed or is not on this PC stays, in another look.
 */
export function LoadLine() {
  useLang();
  const [line, setLine] = useState<Line>(HIDDEN);
  const [open, setOpen] = useState(false);
  const shownAt = useRef(0);
  const engine = useEngine();
  // The stores and the engine read into the register while the line is on the page.
  useEffect(() => startLoadSources(engine), [engine]);
  useEffect(() => {
    let timer = 0;
    let last = 0;
    const read = () => {
      timer = 0;
      last = performance.now();
      const l = lineOf(loadParts(), last, shownAt.current);
      if (l.mode === 'loading') shownAt.current = last;
      else if (l.mode === 'hidden') shownAt.current = 0;
      setLine((old) => (old.mode === l.mode && old.text === l.text && sameItems(old, l) ? old : l));
      if (l.nextMs !== null) timer = window.setTimeout(read, Math.max(EVERY_MS, l.nextMs));
      else if (l.mode === 'loading') timer = window.setTimeout(read, EVERY_MS * 2);
    };
    const soon = () => {
      if (timer) return;
      timer = window.setTimeout(read, Math.max(0, EVERY_MS - (performance.now() - last)));
    };
    read();
    const off = onLoadChange(soon);
    return () => {
      off();
      if (timer) window.clearTimeout(timer);
    };
  }, []);
  if (line.mode === 'hidden') return null;
  const canOpen = line.items.length > 0;
  return (
    <div className={`load-line ${line.mode}`} role="status" aria-live="polite" data-testid="load-line" data-mode={line.mode}>
      <button
        type="button"
        className="load-line-head"
        disabled={!canOpen}
        aria-expanded={canOpen ? open : undefined}
        title={canOpen ? t('load.line.openTitle') : undefined}
        onClick={() => setOpen(!open)}
      >
        {line.mode === 'loading' && <span className="load-spin" aria-hidden="true" />}
        <span className="load-line-text">{line.text}</span>
      </button>
      {open && canOpen && (
        <ul className="load-list" data-testid="load-list" aria-label={listHead(line.mode)}>
          <li className="load-head">{listHead(line.mode)}</li>
          {line.items.map((p) => {
            const f = share(p);
            return (
              <li key={p.id} className={`${p.state}${p.fine ? ' fine' : ''}`}>
                <div className="load-row">
                  <span>{kindWord(p)}</span>
                  <b>{p.state === 'working' ? amount(p) : t(`load.state.${p.state}`)}</b>
                </div>
                {p.state === 'working' && (
                  <div className={`load-bar${f === null ? ' unknown' : ''}`}>
                    <i style={f === null ? undefined : { width: `${(f * 100).toFixed(1)}%` }} />
                  </div>
                )}
                {p.state === 'waiting' && (
                  <div className="load-bar unknown waits">
                    <i />
                  </div>
                )}
                {p.state !== 'working' && p.why && <div className="load-note">{p.why}</div>}
                {p.state === 'working' && p.look && <div className="load-note">{t('load.until', { look: p.look })}</div>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

const sameItems = (a: Line, b: Line) =>
  a.items.length === b.items.length &&
  a.items.every((p, i) => p === b.items[i] || (p.id === b.items[i].id && p.done === b.items[i].done && p.state === b.items[i].state && p.total === b.items[i].total));
