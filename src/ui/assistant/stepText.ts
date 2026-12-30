/** A command's step, and its refusal, in the user's words. */

import type { Offer } from '../../assistant/ask';
import { DataChanged } from '../../assistant/ask';
import type { Step } from '../../commands/runner';
import type { CommandError } from '../../commands/types';
import { t } from '../../i18n';
import { aiErrorText } from '../insights/AiSettings';
import { columnLabel, valueLabel } from '../panels/FilterPanel';
import type { IconName } from '../shell/Icon';

const OWN = new Set(['team', 'player']);
/** A column by the name the filters show it under. */
const columnText = (name: string) => (OWN.has(name) ? t(`commands.column.${name}`) : columnLabel(name));

const VIEW: Record<string, string> = {
  heat: 'app.mode.heat.label',
  difference: 'app.mode.difference.label',
  teams: 'app.mode.teamHeat.label',
  lines: 'app.mode.lineHeat.label',
  replay: 'app.mode.overlay.label',
  top: 'heat.viewPanel.camera.preset.top',
  north_east: 'heat.viewPanel.camera.preset.isoNE',
  north_west: 'heat.viewPanel.camera.preset.isoNW',
  south_east: 'heat.viewPanel.camera.preset.isoSE',
  south_west: 'heat.viewPanel.camera.preset.isoSW',
  front: 'heat.viewPanel.camera.preset.front',
  back: 'heat.viewPanel.camera.preset.back',
  left: 'heat.viewPanel.camera.preset.left',
  right: 'heat.viewPanel.camera.preset.right',
};

export function stepText(s: Step): string {
  const v = { ...s.done.values };
  if (typeof v.view === 'string' && VIEW[v.view]) v.view = t(VIEW[v.view]);
  if (typeof v.column === 'string' && v.column) {
    if (typeof v.values === 'string')
      v.values = v.values
        .split(', ')
        .map((x) => valueLabel(v.column as string, x))
        .join(', ');
    v.column = columnText(v.column);
  }
  return t(`commands.did.${s.done.key}`, v);
}

export const refusalText = (e: CommandError): string => t(`commands.err.${e.key}`, { name: '', have: '', column: '', where: '', what: '', at: '', n: 0, of: 0, ...e.values });

/** Why an answer ended early, in words. */
export const askErrorText = (e: unknown): string => (e instanceof DataChanged ? t('assistant.dataChanged') : aiErrorText(e));

export const offerText = (o: Offer): string => (o.name === 'load_map' ? t('commands.offer.loadMap', { name: String(o.args.map) }) : o.name);

export const STEP_ICON: Record<string, IconName> = {
  load_map: 'plan',
  pick_match: 'match',
  go_to_time: 'clock',
  move_camera: 'camera',
  set_view: 'eye',
  set_filter: 'filter',
  clear_filter: 'filter',
  draw_area: 'area',
  add_chart: 'analyse',
  compare: 'compare',
  count: 'list',
  busiest_places: 'heat',
  find_standouts: 'search',
  show_finding: 'pin',
};
