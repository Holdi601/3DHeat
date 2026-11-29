/**
 * The keyboard the overview draws (ui/shell/ShortcutSheet.tsx): the rows of
 * keys by their codes, and what is printed on each in the user's layout.
 *
 * Shortcuts are matched by where a key is (`KeyboardEvent.code`), so a German
 * keyboard's Z is the key a US one prints Y on. The browser says what each key
 * prints where it can (`navigator.keyboard.getLayoutMap()`, Chromium); else the
 * layout follows the language, and the user can pick it.
 */

export type LayoutName = 'auto' | 'qwerty' | 'qwertz' | 'azerty';
export const LAYOUTS: LayoutName[] = ['auto', 'qwerty', 'qwertz', 'azerty'];

/** A row of keys: code and width in key units. */
export type KeyRow = Array<[code: string, width: number]>;

const letters = (s: string): KeyRow => [...s].map((c) => [`Key${c}`, 1]);

export const MAIN_ROWS: KeyRow[] = [
  [['Escape', 1], ['', 0.5], ['F1', 1], ['F2', 1], ['F3', 1], ['F4', 1], ['', 0.5], ['F5', 1], ['F6', 1], ['F7', 1], ['F8', 1], ['', 0.5], ['F9', 1], ['F10', 1], ['F11', 1], ['F12', 1]],
  [['Backquote', 1], ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map((d): [string, number] => [`Digit${d}`, 1]), ['Minus', 1], ['Equal', 1], ['Backspace', 2]],
  [['Tab', 1.5], ...letters('QWERTYUIOP'), ['BracketLeft', 1], ['BracketRight', 1], ['Backslash', 1.5]],
  [['CapsLock', 1.75], ...letters('ASDFGHJKL'), ['Semicolon', 1], ['Quote', 1], ['Enter', 2.25]],
  [['ShiftLeft', 2.25], ...letters('ZXCVBNM'), ['Comma', 1], ['Period', 1], ['Slash', 1], ['ShiftRight', 2.75]],
  [['ControlLeft', 1.5], ['MetaLeft', 1.25], ['AltLeft', 1.25], ['Space', 6.25], ['AltRight', 1.25], ['ContextMenu', 1.25], ['ControlRight', 1.5]],
];

export const NAV_ROWS: KeyRow[] = [
  [['Insert', 1], ['Home', 1], ['PageUp', 1]],
  [['Delete', 1], ['End', 1], ['PageDown', 1]],
  [['', 1], ['ArrowUp', 1], ['', 1]],
  [['ArrowLeft', 1], ['ArrowDown', 1], ['ArrowRight', 1]],
];

/** What a US keyboard prints. */
const US: Record<string, string> = {
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
};

const QWERTZ: Record<string, string> = {
  KeyZ: 'Y',
  KeyY: 'Z',
  Backquote: '^',
  Minus: 'ß',
  Equal: '´',
  BracketLeft: 'Ü',
  BracketRight: '+',
  Backslash: '#',
  Semicolon: 'Ö',
  Quote: 'Ä',
  Slash: '-',
};

const AZERTY: Record<string, string> = {
  KeyQ: 'A',
  KeyA: 'Q',
  KeyW: 'Z',
  KeyZ: 'W',
  KeyM: ',',
  Semicolon: 'M',
  Backquote: '²',
  Minus: ')',
  Equal: '=',
  BracketLeft: '^',
  BracketRight: '$',
  Backslash: '*',
  Quote: 'Ù',
  Comma: ';',
  Period: ':',
  Slash: '!',
};

/** The key `?` is on, with Shift. */
const QUESTION: Record<Exclude<LayoutName, 'auto'>, string> = { qwerty: 'Slash', qwertz: 'Minus', azerty: 'KeyM' };

/** The layout family the language suggests where the browser does not say. */
export function layoutFromLanguage(lang: string): Exclude<LayoutName, 'auto'> {
  const l = lang.toLowerCase();
  if (/^(de|cs|sk|hu|hr|sl|bs|sr|sq|lb)\b/.test(l) || /-(at|ch|li)$/.test(l)) return 'qwertz';
  if (/^fr\b/.test(l) || /^nl-be$/.test(l)) return 'azerty';
  return 'qwerty';
}

/** The layout family a layout map is (from what two telltale keys print). */
export function layoutFromMap(map: Map<string, string>): Exclude<LayoutName, 'auto'> {
  if (map.get('KeyQ') === 'a') return 'azerty';
  if (map.get('KeyY') === 'z') return 'qwertz';
  return 'qwerty';
}

/** What is printed on a key: the browser's word where it gave one, else the layout family's. */
export function printed(code: string, family: Exclude<LayoutName, 'auto'>, map: Map<string, string> | null): string | null {
  // A digit key is its digit, though AZERTY types a symbol on it unshifted.
  if (/^Digit\d$/.test(code)) return code.slice(5);
  const own = map?.get(code);
  if (own && own.length === 1) return own.toUpperCase();
  const fam = family === 'qwertz' ? QWERTZ : family === 'azerty' ? AZERTY : null;
  if (fam?.[code]) return fam[code];
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^F\d+$/.test(code)) return code;
  return US[code] ?? null;
}

/** The key code `?` is typed with in a layout. */
export function questionKey(family: Exclude<LayoutName, 'auto'>): string {
  return QUESTION[family];
}

type KeyboardApi = { getLayoutMap?: () => Promise<Map<string, string>> };

/** The browser's layout map, where it gives one. */
export async function browserLayoutMap(): Promise<Map<string, string> | null> {
  try {
    const kb = (navigator as Navigator & { keyboard?: KeyboardApi }).keyboard;
    if (!kb?.getLayoutMap) return null;
    const m = await kb.getLayoutMap();
    return new Map(m);
  } catch {
    return null;
  }
}

const KEY = 'heat3d.kbLayout';

export function savedLayout(): LayoutName {
  try {
    const v = localStorage.getItem(KEY);
    return (LAYOUTS as string[]).includes(v ?? '') ? (v as LayoutName) : 'auto';
  } catch {
    return 'auto';
  }
}

export function saveLayout(v: LayoutName): void {
  try {
    localStorage.setItem(KEY, v);
  } catch {
    // Kept for this visit only.
  }
}
