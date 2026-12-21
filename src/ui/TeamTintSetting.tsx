/** People's team colour: strong, subtle or off (`teamTint.ts`). */

import { t, useLang } from '../i18n';
import { Segmented } from './controls';
import { useTeamTint, type TeamTintSetting as Setting } from './teamTint';

export function TeamTintSetting() {
  useLang();
  const setting = useTeamTint((s) => s.setting);
  return (
    <div className="row" title={t('ui.teamTint.title')}>
      <span>{t('ui.teamTint.label')}</span>
      <Segmented<Setting>
        value={setting}
        onChange={(v) => useTeamTint.getState().set(v)}
        options={[
          { value: 'strong', label: t('ui.teamTint.strong') },
          { value: 'subtle', label: t('ui.teamTint.subtle') },
          { value: 'off', label: t('ui.teamTint.off') },
        ]}
      />
    </div>
  );
}
