/**
 * The keyboard overview (F1 or `?`, and the quick bar's keyboard button): a
 * keyboard drawn in the user's layout with the keys that do something here
 * coloured by what they belong to, what a key does when pointed at, clicked
 * or pressed, the Shift, Ctrl and Alt layers, and every key in a searchable
 * list, grouped, with the ones that work here first. All from the one table,
 * ui/shell/shortcuts.ts, so it cannot be out of date.
 */

import { useEffect, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { t, useLang } from '../../i18n';
import { useHelpStore } from '../../state/helpStore';
import { useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import { useLibrary } from '../../library/store';
import { useDash } from '../../dashboards/store';
import { isTextEntry } from '../viewKeys';
import { panelSections } from '../viewShortcuts';
import { Dialog } from './kit';
import {
  capCodes,
  combosOf,
  hasAction,
  placesOf,
  POINTER_CAPS,
  runShortcut,
  SCOPES,
  SHORTCUTS,
  type Combo,
  type Place,
  type Shortcut,
  type ShortcutScope,
} from './shortcuts';
import { useShell } from './shellStore';
import {
  browserLayoutMap,
  layoutFromLanguage,
  layoutFromMap,
  LAYOUTS,
  MAIN_ROWS,
  NAV_ROWS,
  printed,
  questionKey,
  saveLayout,
  savedLayout,
  type KeyRow,
  type LayoutName,
} from './keyboardLayout';

type Family = Exclude<LayoutName, 'auto'>;
interface Layer {
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
}
const NO_LAYER: Layer = { ctrl: false, shift: false, alt: false };

/** Words on the keys that print none. */
const KEY_WORDS: Record<string, string> = {
  Escape: 'shell.cap.esc',
  Tab: 'shell.cap.tab',
  CapsLock: 'shell.cap.caps',
  ShiftLeft: 'shell.cap.shift',
  ShiftRight: 'shell.cap.shift',
  ControlLeft: 'shell.cap.ctrl',
  ControlRight: 'shell.cap.ctrl',
  AltLeft: 'shell.cap.alt',
  Space: 'shell.cap.space',
  Enter: 'shell.cap.enter',
  Backspace: 'shell.cap.backspace',
  Insert: 'shell.cap.insert',
  Delete: 'shell.cap.delete',
  Home: 'shell.cap.home',
  End: 'shell.cap.end',
  PageUp: 'shell.cap.pgUp',
  PageDown: 'shell.cap.pgDn',
};
const KEY_SIGNS: Record<string, string> = { AltRight: 'Alt Gr', MetaLeft: '⊞', ContextMenu: '☰', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };
/** Words for the caps of the table that are not one printed character. */
const CAP_WORDS: Record<string, string> = {
  Ctrl: 'shell.cap.ctrl',
  Shift: 'shell.cap.shift',
  Alt: 'shell.cap.alt',
  Space: 'shell.cap.space',
  Esc: 'shell.cap.esc',
  Enter: 'shell.cap.enter',
  Backspace: 'shell.cap.backspace',
  Delete: 'shell.cap.delete',
  Home: 'shell.cap.home',
  End: 'shell.cap.end',
  PgUp: 'shell.cap.pgUp',
  PgDn: 'shell.cap.pgDn',
  Tab: 'shell.cap.tab',
  Drag: 'shell.cap.drag',
  'Right drag': 'shell.cap.rightDrag',
  'Middle drag': 'shell.cap.middleDrag',
  'Middle hold': 'shell.cap.middleHold',
  Wheel: 'shell.cap.wheel',
  Pinch: 'shell.cap.pinch',
  'Double-click': 'shell.cap.doubleClick',
  Touch: 'shell.cap.touch',
};
const MOD_CODES: Record<string, keyof Layer> = { ShiftLeft: 'shift', ShiftRight: 'shift', ControlLeft: 'ctrl', ControlRight: 'ctrl', AltLeft: 'alt' };

/** A cap of the table as the user's keyboard prints it. */
function capText(cap: string, family: Family, map: Map<string, string> | null): string {
  if (CAP_WORDS[cap]) return t(CAP_WORDS[cap]);
  if (cap.length === 1 && !POINTER_CAPS.has(cap) && cap !== '?') {
    const code = capCodes(cap)?.[0];
    if (code) return printed(code, family, map) ?? cap;
  }
  return cap;
}

/** A key's own label on the drawing. */
function keyText(code: string, family: Family, map: Map<string, string> | null): string {
  if (KEY_WORDS[code]) return t(KEY_WORDS[code]);
  return KEY_SIGNS[code] ?? printed(code, family, map) ?? '';
}

/** Where the view is: the Library or a dashboard over it, else the workspace. */
function usePlace(): Place {
  const tab = useRaceStore((s) => s.tab) as Place;
  const library = useLibrary((s) => s.open);
  const dash = useDash((s) => !!s.shown);
  return library ? 'library' : dash ? 'dashboard' : tab;
}

/** Whether a combo is on this key in this layer. */
function onKey(s: Shortcut, c: Combo, code: string, layer: Layer, family: Family): boolean {
  if (c.pointer) return false;
  if (c.modifierOnly) return c.codes.includes(code) && !layer.ctrl && !layer.shift && !layer.alt;
  if (c.char !== undefined) return code === questionKey(family) && layer.shift && !layer.ctrl && !layer.alt;
  if (!c.codes.includes(code) || c.ctrl !== layer.ctrl || c.alt !== layer.alt) return false;
  return c.shift === layer.shift || (!!s.shiftBig && layer.shift && !c.shift);
}

/** Whether a combo is on this key in any layer. */
function onKeyAnyLayer(c: Combo, code: string, family: Family): boolean {
  if (c.pointer) return false;
  if (c.char !== undefined) return code === questionKey(family);
  return c.codes.includes(code);
}

/** The words a list row is found by. */
function rowWords(s: Shortcut, family: Family, map: Map<string, string> | null): string {
  return [t(s.label), s.when ? t(s.when) : '', t(`shell.scope.${s.scope}`), ...s.keys.map((c) => c.map((p) => capText(p, family, map)).join('+'))].join(' ').toLowerCase();
}

export function ShortcutSheet() {
  useLang();
  const open = useShell((s) => s.sheet);
  if (!open) return null;
  return <KeyboardOverview />;
}

/** The overview itself; `all` starts it with the keys of every tab shown (the tests). */
export function KeyboardOverview({ all = false }: { all?: boolean }) {
  const place = usePlace();
  const parallel = useStore((s) => s.camera.projection === 'orthographic');
  const [layer, setLayer] = useState<Layer>(NO_LAYER);
  const [query, setQuery] = useState('');
  const [everywhere, setEverywhere] = useState(all);
  const [focusCode, setFocusCode] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [layoutPick, setLayoutPick] = useState<LayoutName>(savedLayout);
  const [map, setMap] = useState<Map<string, string> | null>(null);
  useEffect(() => {
    let live = true;
    void browserLayoutMap().then((m) => live && setMap(m));
    return () => {
      live = false;
    };
  }, []);
  const family: Family = layoutPick !== 'auto' ? layoutPick : map ? layoutFromMap(map) : layoutFromLanguage(typeof navigator !== 'undefined' ? navigator.language : 'en');
  // The browser's own words only for its own layout; a layout picked by hand is drawn from its family.
  const ownMap = layoutPick === 'auto' ? map : null;
  const sections = useMemo(() => panelSections().map((el) => el.querySelector(':scope > header')?.textContent?.replace('▶', '').trim() ?? ''), []);

  const here = (s: Shortcut) => placesOf(s).includes(place) && (s.scope !== 'parallel' || parallel) && (s.scope !== 'camera' || !parallel || !s.hold);
  const q = query.trim().toLowerCase();
  const shown = SHORTCUTS.filter((s) => (everywhere || here(s)) && (!q || rowWords(s, family, ownMap).includes(q)));
  const pickedShortcut = picked ? SHORTCUTS.find((s) => s.id === picked) : undefined;

  const entriesOn = (code: string) => shown.filter((s) => combosOf(s).some((c) => onKey(s, c, code, layer, family)));
  const close = () => useShell.getState().setSheet(false);

  // A key pressed while the drawing has the focus is shown, not done; Shift, Ctrl and Alt switch the layer while held.
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (isTextEntry(e.target) || e.key === 'Escape' || e.key === 'Tab' || e.key === 'F1') return;
    const mod = MOD_CODES[e.code];
    if (mod) setLayer((l) => ({ ...l, [mod]: true }));
    else {
      setLayer({ ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey, alt: e.altKey });
      setFocusCode(e.code);
      setPicked(null);
    }
    e.preventDefault();
    e.stopPropagation();
  };
  const onKeyUp = (e: ReactKeyboardEvent) => {
    const mod = MOD_CODES[e.code];
    if (mod && !isTextEntry(e.target)) setLayer((l) => ({ ...l, [mod]: false }));
  };

  const keyCell = ([code, width]: [string, number], i: number) => {
    if (!code) return <span key={`gap${i}`} className="kb-gap" style={{ flexGrow: width }} aria-hidden="true" />;
    const mod = MOD_CODES[code];
    const on = entriesOn(code);
    const mark = pickedShortcut && combosOf(pickedShortcut).some((c) => onKeyAnyLayer(c, code, family));
    const scope = on[0]?.scope;
    const label = keyText(code, family, ownMap);
    const says = on.map((s) => t(s.label)).join(' · ');
    return (
      <button
        key={code}
        type="button"
        className={`kb-key${scope ? ` on kc-${scope}` : ''}${mark ? ' mark' : ''}${focusCode === code ? ' focus' : ''}${mod && layer[mod] ? ' held' : ''}${on.length > 1 ? ' many' : ''}`}
        style={{ flexGrow: width }}
        data-code={code}
        aria-label={says ? `${label}: ${says}` : label}
        aria-pressed={mod ? layer[mod] : undefined}
        title={says || undefined}
        onMouseEnter={() => setFocusCode(code)}
        onFocus={() => setFocusCode(code)}
        onClick={() => {
          if (mod) setLayer((l) => ({ ...l, [mod]: !l[mod] }));
          setFocusCode(code);
          setPicked(null);
        }}
      >
        <span className="kb-cap">{label}</span>
      </button>
    );
  };
  const rows = (rs: KeyRow[], cls: string) => (
    <div className={cls}>
      {rs.map((r, i) => (
        <div key={i} className="kb-row">
          {r.map(keyCell)}
        </div>
      ))}
    </div>
  );

  // What the key pointed at does, in every layer.
  const focusRows = focusCode
    ? shown.flatMap((s) =>
        s.keys.flatMap((parts, i) => {
          const c = combosOf(s)[i];
          return onKeyAnyLayer(c, focusCode, family) ? [{ s, parts }] : [];
        }),
      )
    : [];

  const combo = (parts: string[], i: number) => (
    <span key={i} className="combo">
      {parts.map((cap, j) => (
        <kbd key={j}>{capText(cap, family, ownMap)}</kbd>
      ))}
    </span>
  );

  const scopes: ShortcutScope[] = SCOPES.filter((sc) => shown.some((s) => s.scope === sc));
  const layerName = [layer.ctrl && t('shell.cap.ctrl'), layer.shift && t('shell.cap.shift'), layer.alt && t('shell.cap.alt')].filter(Boolean).join('+');

  return (
    <Dialog title={t('shell.sheet.title')} onClose={close} className="key-sheet" wide>
      <p className="hint">{t('shell.sheet.hint')}</p>
      <div className="kb-bar">
        <span className="kb-layers" role="group" aria-label={t('shell.sheet.layers')}>
          {(['shift', 'ctrl', 'alt'] as const).map((m) => (
            <button key={m} type="button" className={`chip${layer[m] ? ' on' : ''}`} aria-pressed={layer[m]} onClick={() => setLayer((l) => ({ ...l, [m]: !l[m] }))}>
              {t(`shell.cap.${m}`)}
            </button>
          ))}
        </span>
        <label className="kb-layout">
          <span>{t('shell.sheet.layout')}</span>
          <select
            value={layoutPick}
            onChange={(e) => {
              const v = e.target.value as LayoutName;
              setLayoutPick(v);
              saveLayout(v);
            }}
          >
            {LAYOUTS.map((l) => (
              <option key={l} value={l}>
                {l === 'auto' ? t('shell.sheet.layoutAuto') : l.toUpperCase()}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="kb" tabIndex={0} data-autofocus onKeyDown={onKeyDown} onKeyUp={onKeyUp} aria-label={t('shell.sheet.keyboard')}>
        {rows(MAIN_ROWS, 'kb-main')}
        {rows(NAV_ROWS, 'kb-nav')}
      </div>
      <div className="kb-info" aria-live="polite">
        {focusCode ? (
          focusRows.length ? (
            <dl>
              {focusRows.map(({ s, parts }, i) => (
                <div key={`${s.id}${i}`} className={`key-row kc-${s.scope}`}>
                  <dt>{combo(parts, 0)}</dt>
                  <dd>
                    {t(s.label)}
                    {s.when && <span className="kb-when"> {t(s.when)}</span>}
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <span className="hint">{t('shell.sheet.nothing', { key: keyText(focusCode, family, ownMap) })}</span>
          )
        ) : (
          <span className="hint">{layerName ? t('shell.sheet.layerOn', { keys: layerName }) : t('shell.sheet.point')}</span>
        )}
      </div>
      <div className="kb-find">
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('shell.sheet.search')} aria-label={t('shell.sheet.search')} />
        <label className="check">
          <input type="checkbox" checked={everywhere} onChange={(e) => setEverywhere(e.target.checked)} />
          <span>{t('shell.sheet.everywhere')}</span>
        </label>
      </div>
      <div className="key-sheet-grid">
        {scopes.map((scope) => (
          <section key={scope} className={`key-group kc-${scope}`}>
            <h3>
              <span className="kb-swatch" aria-hidden="true" />
              {t(`shell.scope.${scope}`)}
            </h3>
            <dl>
              {shown
                .filter((s) => s.scope === scope)
                .map((s) => (
                  <div key={s.id} className={`key-row${picked === s.id ? ' picked' : ''}${here(s) ? '' : ' elsewhere'}`} data-key={s.id} onMouseEnter={() => setPicked(s.id)} onClick={() => setPicked(s.id)}>
                    <dt>{s.keys.map(combo)}</dt>
                    <dd>
                      {t(s.label)}
                      {s.shiftBig && s.smooth && <span className="kb-when"> {t('shell.sheet.bigSteps')}</span>}
                      {s.when && <span className="kb-when"> {t(s.when)}</span>}
                      {s.id === 'sections' && sections.length > 0 && <span className="kb-when"> {sections.slice(0, 9).map((n, i) => `${i + 1} ${n}`).join(' · ')}</span>}
                      {!s.hold && s.id !== 'sheet' && here(s) && hasAction(s.id) && (
                        <button
                          type="button"
                          className="ghost kb-run"
                          title={t('shell.sheet.run')}
                          aria-label={`${t('shell.sheet.run')}: ${t(s.label)}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            close();
                            runShortcut(s.id);
                          }}
                        >
                          ▶
                        </button>
                      )}
                    </dd>
                  </div>
                ))}
            </dl>
          </section>
        ))}
        {!scopes.length && <p className="hint">{t('shell.sheet.none')}</p>}
      </div>
      <div className="dialog-actions">
        <button
          type="button"
          onClick={() => {
            close();
            if (!useHelpStore.getState().on) useHelpStore.getState().toggle();
          }}
        >
          {t('shell.cmd.help')} <kbd>{capText('Shift', family, ownMap)}+F1</kbd>
        </button>
        <button type="button" className="primary" onClick={() => (close(), useShell.getState().setPalette(true))}>
          {t('shell.palette.button')} <kbd>{capText('Ctrl', family, ownMap)}+K</kbd>
        </button>
      </div>
    </Dialog>
  );
}
