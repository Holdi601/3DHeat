/**
 * How strongly people take their team's colour (`figures/personRig.ts` `personTint`): strong, subtle (the default:
 * strong turned a model's textured uniform into the team's colour all over, a blue-grey one into bare skin), or off
 * (their own colours alone). A model's own look stays on top at every strength; a built person's uniform is the
 * team's colour anyway. The ring under a person shows their side at every strength. Kept in this browser.
 */

import { create } from 'zustand';
import type { TeamTint } from '../figures/personRig';

export type TeamTintSetting = 'strong' | 'subtle' | 'off';

const KEY = '3dheat.teamTint';
/** What a browser that never chose gets. */
export const TEAM_TINT_DEFAULT: TeamTintSetting = 'subtle';

/** The setting this browser keeps, else the default. */
export function loadTeamTint(): TeamTintSetting {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'strong' || v === 'off' ? v : TEAM_TINT_DEFAULT;
  } catch {
    return TEAM_TINT_DEFAULT;
  }
}

interface TeamTintState {
  setting: TeamTintSetting;
  set: (s: TeamTintSetting) => void;
}

export const useTeamTint = create<TeamTintState>((set) => ({
  setting: loadTeamTint(),
  set: (setting) => {
    try {
      localStorage.setItem(KEY, setting);
    } catch {
      // Not kept: it lasts the session.
    }
    set({ setting });
  },
}));

/** The ring under a person's feet at a strength: wide with strong, thin otherwise, never none (their side stays shown). */
export function ringLevel(t: TeamTint): 1 | 2 {
  return t === 2 ? 2 : 1;
}

/** The setting as a pose word's team colour strength. */
export function teamTintLevel(s: TeamTintSetting = useTeamTint.getState().setting): TeamTint {
  return s === 'off' ? 0 : s === 'subtle' ? 1 : 2;
}
