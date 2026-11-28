/**
 * Settings > Native viewport: the native app draws the view with its own
 * renderer under the page (Stage 5, src/render/native/nativeRenderer.ts). On by
 * default on Windows since its pictures match the web engine's in every mode
 * (`nativeViewportDefault`); the choice applies when the window loads again. In
 * a browser it renders nothing.
 */
import { useState } from 'react';
import { t, useLang } from '../i18n';
import { useStore } from '../state/store';
import { nativeViewportSetting, setNativeViewport } from '../render/native/nativeRenderer';
import { inApp } from '../appHost';

export function NativeViewportSettingsRow() {
  useLang();
  const backend = useStore((s) => s.stats.backend);
  const [on, setOn] = useState(nativeViewportSetting);
  if (!inApp()) return null;
  const running = backend === 'native';
  return (
    <div className="settings-row app-update-row">
      <label className="check" title={t('app.nativeViewport.hint')}>
        <input
          type="checkbox"
          checked={on}
          data-testid="native-viewport-setting"
          onChange={(e) => {
            setNativeViewport(e.target.checked);
            setOn(e.target.checked);
          }}
        />
        {t('app.nativeViewport.setting')}
      </label>
      {on !== running && (
        <button type="button" onClick={() => globalThis.location.reload()}>
          {t('app.nativeViewport.reload')}
        </button>
      )}
      {running && <span className="hint">{t('app.nativeViewport.active')}</span>}
    </div>
  );
}
