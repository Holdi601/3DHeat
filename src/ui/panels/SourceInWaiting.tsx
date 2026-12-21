/**
 * The data panel out of sight, on a tab that has none (Race analysis, Tactics, World map), for as long as files handed
 * over to load by themselves wait for one: a session member who follows the host's race or plan gets the host's match
 * data there too, instead of only once it opens the Heatmap. It goes as the load begins (the load runs on).
 */

import { dataWaiting, useDataHandoff } from '../../session/dataRefs';
import { SourcePanel } from './SourcePanel';

export function SourceInWaiting() {
  const waiting = useDataHandoff(dataWaiting);
  return waiting ? (
    <div hidden data-testid="source-in-waiting">
      <SourcePanel />
    </div>
  ) : null;
}
