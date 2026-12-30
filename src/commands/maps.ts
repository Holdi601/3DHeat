/** The maps kept on this computer, by name: the levels folder's and those saved in this browser. */

import { listLevels } from '../data/levelLibrary';
import { catalogItems } from '../ui/panels/autoLevel';

export async function levelsOf(): Promise<string[]> {
  const [folder, saved] = await Promise.all([catalogItems().catch(() => []), listLevels().catch(() => [])]);
  return [...new Set([...folder.filter((i) => i.kind === 'level').map((i) => i.name), ...saved.map((m) => m.name)])].sort((a, b) => a.localeCompare(b));
}
