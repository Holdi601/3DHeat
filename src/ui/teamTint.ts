/**
 * How strongly people take their team's colour (`figures/personRig.ts` `personTint`): strong, subtle, or off (their
 * own colours alone). A model's own look stays on top at every strength; a built person's uniform is the team's
 * colour anyway. Kept in this browser.
 */

import { create } from 'zustand';
import type { TeamTint } from '../figures/personRig';

export type TeamTintSetting = 'strong' | 'subtle' | 'off';

const KEY = '3dheat.teamTint';

function load(): TeamTintSetting {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'subtle' || v === 'off' ? v : 'strong';
  } catch {
    return 'strong';
  }
}

interface TeamTintState {
  setting: TeamTintSetting;
  set: (s: TeamTintSetting) => void;
}

export const useTeamTint = create<TeamTintState>((set) => ({
  setting: load(),
  set: (setting) => {
    try {
      localStorage.setItem(KEY, setting);
    } catch {
      // Not kept: it lasts the session.
    }
    set({ setting });
  },
}));

/** The setting as a pose word's team colour strength. */
export function teamTintLevel(s: TeamTintSetting = useTeamTint.getState().setting): TeamTint {
  return s === 'off' ? 0 : s === 'subtle' ? 1 : 2;
}
