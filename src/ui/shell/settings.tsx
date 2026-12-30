/**
 * The settings, each a row: behind the gear in the classic layout, one under
 * the other; in the docks a full page with the rows in groups
 * (ui/docks/SettingsPage.tsx). A row is written once and both show it.
 */

import { useEffect, useRef, type ReactNode } from 'react';
import { t, useLang } from '../../i18n';
import { setRestoreOnStart, useRestorePref } from '../../session/restorePref';
import { AppUpdateSettingsRow } from '../AppUpdate';
import { CrashSettingsRow } from '../crash/CrashUI';
import { LanguagePicker } from '../LanguagePicker';
import { MapsFrom } from '../levels/LevelsFolder';
import { MotionSetting } from '../MotionSetting';
import { NativeViewportSettingsRow } from '../NativeViewportSetting';
import { DetailDistanceSetting, ModelDetailSetting } from '../panels/UnitModels';
import { TeamTintSetting } from '../TeamTintSetting';
import { UnitsPicker } from '../UnitsPicker';
import { UsageSettingsRow } from '../usage/UsageUI';
import { Icon, type IconName } from './Icon';
import { useShell, type Layout, type Theme } from './shellStore';
import { CloseX } from './wayBack';
import { openLibrarySettings, useLibrary } from '../../library/store';

/** When 3DHeat starts: the last level, data and session put back, or an empty start (`session/restorePref.ts`). */
function RestoreSetting() {
  const on = useRestorePref((s) => s.on);
  return (
    <label className="check" title={t('shell.restore.hint')}>
      <input type="checkbox" checked={on} onChange={(e) => setRestoreOnStart(e.target.checked)} data-testid="restore-setting" />
      {t('shell.restore.setting')}
    </label>
  );
}

/** Classic or the docks: at any time, and back; nothing loaded, picked or placed changes with it. */
function LayoutSetting() {
  const layout = useShell((s) => s.layout);
  const setLayout = useShell((s) => s.setLayout);
  return (
    <div className="settings-row" data-testid="layout-setting">
      <span title={t('shell.layout.hint')}>{t('shell.layout.label')}</span>
      <div className="seg">
        {(['classic', 'docks'] as Layout[]).map((v) => (
          <button key={v} type="button" className={layout === v ? 'on' : ''} aria-pressed={layout === v} title={t('shell.layout.hint')} data-testid={`layout-${v}`} onClick={() => setLayout(v)}>
            {t(`shell.layout.${v}`)}
          </button>
        ))}
      </div>
    </div>
  );
}

const THEMES: Array<{ v: Theme; icon: IconName }> = [
  { v: 'dark', icon: 'moon' },
  { v: 'light', icon: 'sun' },
  { v: 'system', icon: 'settings' },
];

function ThemeSetting() {
  const theme = useShell((s) => s.theme);
  const setTheme = useShell((s) => s.setTheme);
  return (
    <div className="settings-row">
      <span>{t('shell.theme.label')}</span>
      <div className="seg">
        {THEMES.map(({ v, icon }) => (
          <button key={v} type="button" className={theme === v ? 'on' : ''} aria-pressed={theme === v} onClick={() => setTheme(v)}>
            <Icon name={icon} size={13} /> {t(`shell.theme.${v}`)}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Off by default: test data, the frame readout and render internals (ui/panels/DevToolsPanel.tsx). */
function DevToolsSetting() {
  const devTools = useShell((s) => s.devTools);
  const setDevTools = useShell((s) => s.setDevTools);
  return (
    <div className="settings-row">
      <label className="check" title={t('shell.dev.settingHint')}>
        <input type="checkbox" checked={devTools} onChange={(e) => setDevTools(e.target.checked)} data-testid="dev-tools-setting" />
        {t('shell.dev.setting')}
      </label>
    </div>
  );
}

/** Where the Library keeps replays and what the Watcher does with new ones: the Library's own settings (`library/store.ts`). */
function LibrarySetting({ onOpen }: { onOpen: () => void }) {
  const available = useLibrary((s) => s.available);
  if (available === false) return null;
  return (
    <div className="settings-row">
      <span title={t('shell.library.hint')}>{t('shell.library.label')}</span>
      <button
        type="button"
        data-usage="settings:library"
        data-testid="library-settings"
        onClick={() => {
          onOpen();
          openLibrarySettings();
        }}
      >
        {t('shell.library.open')}
      </button>
    </div>
  );
}

const Row = ({ label, children }: { label?: string; children: ReactNode }) => (
  <div className="settings-row">
    {label && <span>{label}</span>}
    {children}
  </div>
);

/** Every setting by name. `onOpen`: a row opens a window of its own, and the settings step aside. */
const SETTINGS = {
  theme: () => <ThemeSetting />,
  layout: () => <LayoutSetting />,
  motion: () => <Row><MotionSetting /></Row>,
  tint: () => <Row><TeamTintSetting /></Row>,
  detail: () => <Row><ModelDetailSetting /></Row>,
  distance: () => <Row><DetailDistanceSetting /></Row>,
  maps: () => <Row><MapsFrom /></Row>,
  library: (onOpen: () => void) => <LibrarySetting onOpen={onOpen} />,
  restore: () => <Row><RestoreSetting /></Row>,
  units: () => <Row label={t('units.title')}><UnitsPicker /></Row>,
  language: () => <Row label={t('common.language')}><LanguagePicker /></Row>,
  devTools: () => <DevToolsSetting />,
  usage: (onOpen: () => void) => <UsageSettingsRow onOpen={onOpen} />,
  crash: (onOpen: () => void) => <CrashSettingsRow onOpen={onOpen} />,
  update: (onOpen: () => void) => <AppUpdateSettingsRow onOpen={onOpen} />,
  native: () => <NativeViewportSettingsRow />,
} satisfies Record<string, (onOpen: () => void) => ReactNode>;

export type SettingId = keyof typeof SETTINGS;
export const ALL_SETTINGS = Object.keys(SETTINGS) as SettingId[];

export function Setting({ id, onOpen }: { id: SettingId; onOpen: () => void }) {
  return SETTINGS[id](onOpen);
}

/** The settings behind the gear, one under the other. */
export function SettingsMenu() {
  useLang();
  const open = useShell((s) => s.settings);
  const setOpen = useShell((s) => s.setSettings);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open, setOpen]);
  return (
    <div className="settings-menu" ref={box}>
      <button
        type="button"
        className={`ghost icon-btn${open ? ' on' : ''}`}
        aria-expanded={open}
        data-usage="panel:settings"
        aria-label={t('shell.settings.title')}
        title={t('shell.settings.title')}
        onClick={() => setOpen(!open)}
      >
        <Icon name="settings" />
      </button>
      {open && (
        <div className="settings-popover" role="dialog" aria-label={t('shell.settings.title')}>
          <div className="settings-title">
            {t('shell.settings.title')}
            <CloseX way="settings" onClose={() => setOpen(false)} />
          </div>
          {ALL_SETTINGS.map((id) => (
            <Setting key={id} id={id} onOpen={() => setOpen(false)} />
          ))}
        </div>
      )}
    </div>
  );
}
