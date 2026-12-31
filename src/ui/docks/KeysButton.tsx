import { t, useLang } from '../../i18n';
import { Icon } from '../shell/Icon';
import { useShell } from '../shell/shellStore';

/**
 * DESIGN.md RA-15: in the new layout a page holds no wall of key hints. This small button stands where it was: the
 * hint is its tooltip, and a click opens the full list of keys (the same as "?").
 */
export function KeysButton({ hint, id }: { hint: string; id: string }) {
  useLang();
  return (
    <button type="button" className="ghost keys-btn" title={hint} aria-label={t('shell.sheet.title')} data-testid={`keys-${id}`} onClick={() => useShell.getState().setSheet(true)}>
      <Icon name="help" size={13} /> {t('shell.sheet.title')}
    </button>
  );
}
