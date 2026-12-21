/** How long the bar of the computer's memory is (MemoryRoom.tsx), and the figure of the part's line. */

import type { HostMemory } from '../../data/hostMemory';
import type { Budgets } from '../../data/memory';

/**
 * In the desktop app all of the computer's memory, as the machine says it;
 * in a browser what a tab may take of it.
 */
export function ramRoom(budgets: Pick<Budgets, 'ram' | 'ramCore' | 'ramTotalBytes'>, host: Pick<HostMemory, 'totalBytes'> | null, app: boolean): number {
  if (!app) return budgets.ram;
  return host?.totalBytes || budgets.ramTotalBytes || budgets.ramCore || budgets.ram;
}
