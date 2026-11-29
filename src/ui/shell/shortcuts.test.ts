import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { useShell } from './shellStore';
import { KeyboardOverview } from './ShortcutSheet';
import { combosOf, comboHits, hit, hitIndex, PLACES, placesOf, SHORTCUTS, shortcutAt, type Shortcut } from './shortcuts';
import { layoutFromLanguage, layoutFromMap, printed } from './keyboardLayout';

const press = (code: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}, key = '') => ({
  code,
  key,
  ctrlKey: !!mods.ctrl,
  metaKey: false,
  shiftKey: !!mods.shift,
  altKey: !!mods.alt,
});

/** Every key press a shortcut answers to. */
function pressesOf(s: Shortcut) {
  return combosOf(s).flatMap((c) => {
    if (c.pointer || c.modifierOnly) return [];
    if (c.char) return [press('Slash', { shift: true }, c.char)];
    const out = c.codes.map((code) => press(code, c));
    if (s.shiftBig && !c.shift) out.push(...c.codes.map((code) => press(code, { ...c, shift: true })));
    return out;
  });
}

describe('the shortcut table', () => {
  it('has no key doing two things in one place', () => {
    const clashes: string[] = [];
    for (const place of PLACES) {
      const here = SHORTCUTS.filter((s) => placesOf(s).includes(place) && s.scope !== 'parallel');
      for (const a of here)
        for (const ev of pressesOf(a))
          for (const b of here) {
            // A key used only under a condition (something selected, a session) goes ahead of the other on it, by design.
            if (a === b || a.when || b.when) continue;
            if (combosOf(b).some((c) => comboHits(c, ev, b.shiftBig))) clashes.push(`${place}: ${ev.code} ${a.id} / ${b.id}`);
          }
    }
    expect(clashes).toEqual([]);
  });

  it('binds no key the browser or the system keeps for itself', () => {
    const reserved = ['Ctrl+W', 'Ctrl+T', 'Ctrl+N', 'Ctrl+Tab', 'Ctrl+L', 'Ctrl+R', 'Ctrl+P', 'Ctrl+S', 'Ctrl+Q', 'Ctrl+H', 'Ctrl+J', 'Alt+F4', 'F5', 'F11', 'F12', 'Ctrl+Shift+N', 'Ctrl+Shift+T', 'Ctrl+Shift+I'];
    const all = SHORTCUTS.flatMap((s) => s.keys.map((k) => k.join('+')));
    expect(all.filter((k) => reserved.includes(k) || /^(Ctrl|Alt)\+\d/.test(k))).toEqual([]);
  });

  it('matches by where the key is, with exactly its modifiers', () => {
    expect(hit('play', press('KeyK'))).toBe(true);
    expect(hit('play', press('KeyK', { ctrl: true }))).toBe(false);
    expect(hit('frameAll', press('KeyF', { shift: true }))).toBe(true);
    expect(hit('frame', press('KeyF', { shift: true }))).toBe(false);
    // Shift makes a value key's step bigger: still the same key.
    expect(hit('radiusUp', press('BracketRight', { shift: true }))).toBe(true);
    expect(hit('cullOut', press('BracketRight', { alt: true }))).toBe(true);
    expect(hit('radiusUp', press('BracketRight', { alt: true }))).toBe(false);
    // `?` by the character, wherever the keyboard has it.
    expect(hit('sheet', press('Minus', { shift: true }, '?'))).toBe(true);
    expect(hitIndex('sheet', press('F1'))).toBe(0);
    expect(hit('help', press('F1', { shift: true }))).toBe(true);
    // The number pad's digits are the row's.
    expect(hit('modes', press('Numpad3'))).toBe(true);
    expect(shortcutAt('heat', press('Digit6'))?.id).toBe('display');
    expect(shortcutAt('plan', press('Digit6'))?.id).toBe('tools');
  });

  it('never flies down with Ctrl by default: Ctrl+W closes the tab', () => {
    const src = readFileSync(join(__dirname, '../../state/store.ts'), 'utf8');
    expect(/function savedDescendKey[\s\S]*?return 'none';\s*\n\}/.test(src)).toBe(true);
  });

  it('is the only place the key handlers take their keys from', () => {
    const files = [
      '../../App.tsx',
      '../viewShortcuts.ts',
      '../replay/ReplayExtras.tsx',
      '../tactics/boardKeys.ts',
      './keys.ts',
      '../notes/keys.ts',
      '../../volumes/gestures.ts',
      '../dashboards/DashboardWindow.tsx',
      '../../library/LibraryView.tsx',
    ];
    const stray: string[] = [];
    for (const f of files) {
      const text = readFileSync(join(__dirname, f), 'utf8');
      for (const m of text.matchAll(/\.code\s*[!=]==\s*'[^']+'|case '(?:Key|Digit|Numpad|Arrow|Page|Comma|Period|Bracket|Backslash)\w*'|\.key\.toLowerCase\(\)\s*===/g)) stray.push(`${f}: ${m[0]}`);
    }
    expect(stray).toEqual([]);
  });
});

describe('the keyboard overview', () => {
  it('lists every shortcut of the table, with its words', () => {
    useShell.setState({ sheet: true });
    const html = renderToString(createElement(KeyboardOverview, { all: true }));
    const missing = SHORTCUTS.filter((s) => !html.includes(`data-key="${s.id}"`)).map((s) => s.id);
    expect(missing).toEqual([]);
    // The keyboard is drawn, with the bound keys coloured.
    expect(html).toContain('data-code="KeyK"');
    expect(/class="kb-key on kc-[a-z]+[^"]*" [^>]*data-code="KeyK"/.test(html)).toBe(true);
  });

  it('draws the keys as the keyboard prints them', () => {
    expect(printed('KeyZ', 'qwertz', null)).toBe('Y');
    expect(printed('BracketLeft', 'qwertz', null)).toBe('Ü');
    expect(printed('KeyQ', 'azerty', null)).toBe('A');
    expect(printed('Digit1', 'azerty', new Map([['Digit1', '&']]))).toBe('1');
    expect(printed('KeyW', 'qwerty', new Map([['KeyW', 'z']]))).toBe('Z');
    expect(layoutFromLanguage('de-DE')).toBe('qwertz');
    expect(layoutFromLanguage('fr-FR')).toBe('azerty');
    expect(layoutFromLanguage('en-GB')).toBe('qwerty');
    expect(layoutFromMap(new Map([['KeyY', 'z']]))).toBe('qwertz');
  });
});
