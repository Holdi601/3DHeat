/**
 * The help mode: whether the view explains its colours. Kept in this browser,
 * since someone learning the colours wants them there next time too.
 */

import { create } from 'zustand';

const KEY = 'heat3d.help';

function stored(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

interface HelpState {
  on: boolean;
  toggle: () => void;
}

export const useHelpStore = create<HelpState>((set, get) => ({
  on: stored(),
  toggle: () => {
    const on = !get().on;
    set({ on });
    try {
      localStorage.setItem(KEY, on ? '1' : '0');
    } catch {
      // Blocked storage: the choice lasts as long as the page.
    }
  },
}));

/**
 * Where the pointer last was over the page, for the help to explain what lies
 * under it when F1 is pressed (ui/help/helpTarget.ts). Two numbers written on
 * a move: nothing that could cost a frame.
 */
export const lastPointer = { x: -1, y: -1 };
if (typeof window !== 'undefined') {
  window.addEventListener(
    'pointermove',
    (e) => {
      lastPointer.x = e.clientX;
      lastPointer.y = e.clientY;
    },
    { passive: true, capture: true },
  );
}

const TIPS_KEY = 'heat3d.displayTips';

function storedTips(): boolean {
  try {
    return localStorage.getItem(TIPS_KEY) !== '0';
  } catch {
    return true;
  }
}

interface TipsState {
  /** The explanations under "Show the heat as" (ui/panels/HeatDisplayBar.tsx) are shown. */
  shown: boolean;
  toggle: () => void;
}

/**
 * Whether the explanations under the heat's outputs (spots, paint, cloud, bars) are shown: on until hidden, then
 * hidden in this browser until shown again (user test 2026-12-12, H6). Warnings stay whatever this says.
 */
export const useDisplayTips = create<TipsState>((set, get) => ({
  shown: storedTips(),
  toggle: () => {
    const shown = !get().shown;
    set({ shown });
    try {
      localStorage.setItem(TIPS_KEY, shown ? '1' : '0');
    } catch {
      // Blocked storage: the choice lasts as long as the page.
    }
  },
}));
