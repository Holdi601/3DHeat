/**
 * Whether people move through their stances (walk, crouch, lie down, lean, hold their weapon as recorded) or everybody
 * stands and glides along. On unless this browser chose otherwise; the switch is in Display › People and stances.
 */

import { create } from 'zustand';

const KEY = '3dheat.peopleMove';

/** The setting this browser keeps, else on. */
export function loadPeopleMove(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

export const usePeopleMove = create<{ on: boolean; set: (on: boolean) => void }>((set) => ({
  on: loadPeopleMove(),
  set: (on) => {
    try {
      if (on) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, 'off');
    } catch {
      // Not kept: it lasts the session.
    }
    set({ on });
  },
}));

export function peopleMove(): boolean {
  return usePeopleMove.getState().on;
}
