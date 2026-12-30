import type { Workspace } from './keys';

/**
 * What a workspace needs before it has anything to show (DESIGN.md R3-3): the message key of its hint, or null when it
 * has its own start (Tactics, the vehicle heatmap, the world map) or what it needs is loaded. Such a tab is drawn dim
 * and says what to open on hover; it can still be clicked.
 */
export function tabNeeds(w: Workspace, has: { data: boolean; laps: boolean }): string | null {
  if ((w === 'heat' || w === 'match') && !has.data) return `docks.tabNeeds.${w}`;
  if (w === 'race' && !has.laps) return 'docks.tabNeeds.race';
  return null;
}
