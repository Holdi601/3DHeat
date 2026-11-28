/** War Thunder for the detector: battles from the converter's `.3dheat` (or table + sidecars), its own signals. */

import type { GameModule } from '../../types';
import type { GameEnv } from '../common/env';
import { groupMatches } from '../common/group';
import { loadWt } from './load';
import { WT_SIGNALS } from './signals';

export function warThunderModule(env?: GameEnv): GameModule {
  return {
    game: 'warthunder',
    matches: (files) => groupMatches(files, 'warthunder'),
    load: (files) => loadWt(files, env),
    signals: WT_SIGNALS,
  };
}
