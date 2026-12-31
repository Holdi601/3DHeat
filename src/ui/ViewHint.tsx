import { useEffect, useState } from 'react';
import { useStore } from '../state/store';
import { Rich } from './controls';
import { t, useLang } from '../i18n';
import { viewHasKeys } from './viewKeys';
import { useShell } from './shell/shellStore';

/**
 * The key hint under the view, which says whether the view has the keys.
 *
 * Its letters act only while it has the focus (ui/viewKeys.ts), so the line
 * says "click the view" until it does, and what the keys and the wheel do once
 * it has.
 */
/** The key strip stands in the view for the first session only in the new layout; then it is behind "?" (DESIGN.md RA-9). */
export const FIRST_KEY = 'heat3d.hint.firstSession';

function readFirst(): boolean {
  try {
    const seen = localStorage.getItem(FIRST_KEY);
    if (!seen) localStorage.setItem(FIRST_KEY, String(Date.now()));
    return !seen;
  } catch {
    return true;
  }
}

/** Whether this run is the first one on this PC: read once, when the page starts. */
export const firstSession = typeof localStorage === 'undefined' ? true : readFirst();

export function ViewHint() {
  useLang();
  const docks = useShell((s) => s.layout === 'docks');
  const zoom = useStore((s) => s.camera.wheel !== 'speed');
  // The isometric and top views are moved like a map: their own line.
  const parallel = useStore((s) => s.camera.projection === 'orthographic');
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    // A focus change has settled by the next task; the events fire before it has.
    const check = () => window.setTimeout(() => setFocused(viewHasKeys()), 0);
    check();
    window.addEventListener('focusin', check);
    window.addEventListener('focusout', check);
    return () => {
      window.removeEventListener('focusin', check);
      window.removeEventListener('focusout', check);
    };
  }, []);
  if (docks && !firstSession) return null;
  const text = !focused ? t('shell.hint.click') : parallel ? t('shell.hint.map') : zoom ? t('shell.hint.fly') : t('shell.hint');
  return (
    <div className={`help${focused ? ' has-keys' : ''}`} data-testid="view-hint">
      <Rich text={text} />
    </div>
  );
}
