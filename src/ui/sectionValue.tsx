/** The value of a folded part on its header (DELTA4.md: every folded part says its value), in the new layout only. */

import { t } from '../i18n';
import { useShell } from './shell/shellStore';

export function HeaderValue({ text }: { text: string }) {
  return (
    <span className="sec-value" title={text}>
      {text}
    </span>
  );
}

/** On or off, as a part's header says it; nothing in the classic layout. */
export function useOnOffValue(on: boolean) {
  const docks = useShell((s) => s.layout === 'docks');
  return docks ? <HeaderValue text={t(on ? 'docks.value.on' : 'docks.value.off')} /> : undefined;
}

/** How many of a part's lines are on, or off when none is. */
export function useCountValue(count: number) {
  const docks = useShell((s) => s.layout === 'docks');
  return docks ? <HeaderValue text={count ? t('docks.value.count', { count }) : t('docks.value.off')} /> : undefined;
}
