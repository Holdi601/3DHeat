import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { useShell } from './shellStore';
import { KeyboardOverview } from './ShortcutSheet';
import { combosOf, hit, hitIndex, PLACES, placesOf, POINTER_CAPS, SHORTCUTS, shortcutAt, type Shortcut } from './shortcuts';
import { layoutFromLanguage, layoutFromMap, printed } from './keyboardLayout';

const press = (code: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}, key = '') => ({
  code,
  key,
  ctrlKey: !!mods.ctrl,
  metaKey: false,
  shiftKey: !!mods.shift,
  altKey: !!mods.alt,
});

/** Every two shortcuts of a table on one press in one place, unless one says it goes ahead of the other. */
function collisions(table: Shortcut[]): string[] {
  // Every press a shortcut answers to, as "modifiers|key": the keys, and the mouse's too (the wheel, a drag).
  // The camera's held keys fly whatever else is held but Ctrl (Shift is faster, Alt slower: camera.ts), so a
  // Shift+W or Alt+A anywhere would fly as well. Each place is checked in the 3D view (perspective) and in
  // the map views (top, isometric), where the camera's keys and mouse are the `parallel` scope's.
  const presses = (s: Shortcut): string[] => {
    const out: string[] = [];
    combosOf(s).forEach((c, i) => {
      if (c.modifierOnly) return;
      const caps = c.pointer ? [s.keys[i][s.keys[i].length - 1]] : c.char ? [`char ${c.char}`] : c.codes;
      const own = (c.ctrl ? 'Ctrl+' : '') + (c.alt ? 'Alt+' : '') + (c.shift ? 'Shift+' : '');
      const flies = s.hold && (s.scope === 'camera' || s.scope === 'parallel') && !c.pointer;
      const mods = flies ? ['', 'Alt+', 'Shift+', 'Alt+Shift+'] : s.shiftBig && !c.shift ? [own, own + 'Shift+'] : [own];
      for (const cap of caps) for (const m of mods) out.push(`${m}|${cap}`);
    });
    return out;
  };
  const clashes = new Set<string>();
  for (const place of PLACES)
    for (const view of ['perspective', 'parallel'] as const) {
      const here = table.filter((s) => placesOf(s).includes(place) && s.scope !== (view === 'perspective' ? 'parallel' : 'camera'));
      for (let i = 0; i < here.length; i++)
        for (let j = i + 1; j < here.length; j++) {
          const a = here[i];
          const b = here[j];
          // A shortcut that goes ahead of the other on purpose says so (`over`): an open window's Esc first.
          if (a.over?.includes(b.id) || b.over?.includes(a.id)) continue;
          const theirs = new Set(presses(b));
          const both = [...new Set(presses(a).filter((p) => theirs.has(p)))];
          if (both.length) clashes.add(`${place} (${view}): ${a.id} / ${b.id} on ${both.join(', ')}`);
        }
    }
  return [...clashes];
}

describe('the shortcut table', () => {
  it('has no key or mouse action doing two things in one place (FB12-I1)', () => {
    expect(collisions(SHORTCUTS)).toEqual([]);
  });

  it('names only real shortcuts it goes ahead of', () => {
    const ids = new Set(SHORTCUTS.map((s) => s.id));
    expect(SHORTCUTS.flatMap((s) => (s.over ?? []).filter((o) => !ids.has(o)).map((o) => `${s.id} > ${o}`))).toEqual([]);
    expect(new Set(SHORTCUTS.map((s) => s.id)).size).toBe(SHORTCUTS.length);
  });

  it('finds a collision when there is one', () => {
    // The checker itself, on the two collisions the user met: the gizmo's W took flying on the board,
    // and the wheel did two jobs at once.
    const gizmoW: Shortcut = { id: 'testGizmoW', scope: 'tactics', keys: [['W']], label: '', when: 'shell.when.selection' };
    expect(collisions([...SHORTCUTS, gizmoW]).filter((c) => c.includes('testGizmoW'))).toEqual(['plan (perspective): forward / testGizmoW on |KeyW', 'plan (parallel): isoPan / testGizmoW on |KeyW']);
    const wheelSpeed: Shortcut = { id: 'testWheelSpeed', scope: 'camera', keys: [['Wheel']], label: '' };
    expect(collisions([...SHORTCUTS, wheelSpeed]).some((c) => c.includes('wheel / testWheelSpeed on |Wheel'))).toBe(true);
    // Shift+W would fly forward, faster, as well.
    const shiftW: Shortcut = { id: 'testShiftW', scope: 'view', keys: [['Shift', 'W']], label: '' };
    expect(collisions([...SHORTCUTS, shiftW]).some((c) => c.includes('forward / testShiftW on Shift+|KeyW'))).toBe(true);
    // Ctrl+W does not: Ctrl with a key never flies.
    const ctrlW: Shortcut = { id: 'testCtrlW', scope: 'view', keys: [['Ctrl', 'W']], label: '' };
    expect(collisions([...SHORTCUTS, ctrlW]).filter((c) => c.includes('testCtrlW'))).toEqual([]);
  });

  it('is all in the keyboard reference (docs/keyboard-reference.md)', () => {
    const doc = readFileSync(join(__dirname, '../../../docs/keyboard-reference.md'), 'utf8');
    const named: Record<string, string> = { PgDn: 'Page Down', PgUp: 'Page Up' };
    const missing: string[] = [];
    for (const s of SHORTCUTS)
      for (const combo of s.keys) {
        if (combo.some((c) => POINTER_CAPS.has(c)) || (combo.length === 1 && /^(Ctrl|Shift|Alt)$/.test(combo[0]))) continue;
        const mods = combo.slice(0, -1).join('+');
        const last = named[combo[combo.length - 1]] ?? combo[combo.length - 1];
        // A run (`Shift+1…9`) is written as its first and last key.
        const run = /^(\d)…(\d)$/.exec(last);
        const caps = run ? [run[1], run[2]] : [last];
        for (const cap of caps) {
          const all = mods ? `${mods}+${cap}` : cap;
          const text = cap === '`' ? `\`\` ${all} \`\`` : `\`${all}\``;
          if (!doc.includes(text)) missing.push(`${s.id}: ${text}`);
        }
      }
    expect(missing).toEqual([]);
  });

  it('binds no key the browser or the system keeps for itself', () => {
    const reserved = ['Ctrl+W', 'Ctrl+T', 'Ctrl+N', 'Ctrl+Tab', 'Ctrl+L', 'Ctrl+R', 'Ctrl+P', 'Ctrl+S', 'Ctrl+Q', 'Ctrl+H', 'Ctrl+J', 'Alt+F4', 'F5', 'F11', 'F12', 'Ctrl+Shift+N', 'Ctrl+Shift+T', 'Ctrl+Shift+I'];
    const all = SHORTCUTS.flatMap((s) => s.keys.map((k) => k.join('+')));
    // Alt with a digit changes the tab in browsers on Linux, but the page is asked first and keeps it: taken only for the saved views (design v3.1).
    expect(all.filter((k) => (reserved.includes(k) || /^(Ctrl|Alt)\+\d/.test(k)) && k !== 'Alt+1…3')).toEqual([]);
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
    // One scheme (2026-12-20): a digit is the heat's, never a tool - on the board none at all.
    expect(shortcutAt('plan', press('Digit6'))).toBe(null);
    // The marking keys are the same on every 3D tab.
    for (const place of ['heat', 'match', 'race', 'plan', 'vehicle'] as const) {
      expect(shortcutAt(place, press('KeyB'))?.id).toBe('markDraw');
      expect(shortcutAt(place, press('KeyB', { shift: true }))?.id).toBe('markPin');
      expect(shortcutAt(place, press('KeyX'))?.id).toBe('markErase');
      expect(shortcutAt(place, press('KeyU'))?.id).toBe('markMeasure');
    }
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
