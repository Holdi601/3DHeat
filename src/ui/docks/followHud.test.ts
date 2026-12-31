import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (f: string) => readFileSync(join(__dirname, f), 'utf8');
const rule = (text: string, selector: string) => text.slice(text.indexOf(`${selector} {`)).split('}')[0];
const px = (text: string, prop: string) => Number(new RegExp(`\\n\\s*${prop}: (\\d+)px`).exec(text)![1]);

describe('the unit card while somebody is followed', () => {
  // It lay half under the follow bar at the top right (2026-12-31).
  it('starts under the follow bar, also when the marking bar pushes it down', () => {
    const cut = read('cut.css');
    const docks = read('docks.css');
    const chip = rule(docks, '.follow-chip');
    const chipLow = rule(docks, '.app.docks .stage:has(.mark-bar) .follow-chip');
    expect(px(rule(cut, '.app.docks .stage:has(.cut-bar):has(.follow-chip) .inspect-hud'), 'top')).toBeGreaterThanOrEqual(px(chip, 'top') + px(chip, 'height') + 8);
    expect(px(rule(cut, '.app.docks .stage:has(.cut-bar):has(.follow-chip):has(.mark-bar) .inspect-hud'), 'top')).toBeGreaterThanOrEqual(px(chipLow, 'top') + px(chip, 'height') + 8);
    // Beside the cut bar at the left (small map or damage window at the right) it stays at the top.
    expect(px(rule(cut, '.app.docks .stage:has(.cut-bar):has(.follow-chip):has(.tac-map.pip, .dmg-window) .inspect-hud'), 'top')).toBe(12);
  });
});
