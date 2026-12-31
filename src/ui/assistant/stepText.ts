/** A command's step, and its refusal, in the user's words. */

import type { Offer } from '../../assistant/ask';
import { DataChanged } from '../../assistant/ask';
import type { Source } from '../../assistant/numbers';
import type { Step } from '../../commands/runner';
import { NO_VALUE, THE_OTHERS, type CommandError } from '../../commands/types';
import { int, num, t } from '../../i18n';
import { aiErrorText } from '../insights/AiSettings';
import { pctText, sideName } from '../insights/say';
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

/** A name that may be a side's: a colour in the reader's language. A bare number stays one, it may count anything. */
const named = (label: string) => (/^\d+$/.test(label.trim()) ? label : sideName(label));

export function stepText(s: Step): string {
  const v = { ...s.done.values };
  if (typeof v.view === 'string' && VIEW[v.view]) v.view = t(VIEW[v.view]);
  if (typeof v.column === 'string' && v.column) {
    if (typeof v.values === 'string')
      v.values = v.values
        .split(', ')
        .map((x) => (v.column === 'team' ? sideName(x) : valueLabel(v.column as string, x)))
        .join(', ');
    v.column = columnText(v.column);
  }
  if (typeof v.sides === 'string') v.sides = v.sides.split(' / ').map(named).join(' / ');
  return t(`commands.did.${s.done.key}`, v);
}

const MEASURE: Record<string, string> = {
  rows: 'versus.metric.rows',
  players: 'versus.metric.players',
  kills: 'versus.metric.kills',
  deaths: 'versus.metric.deaths',
  kd: 'versus.metric.kd',
  hits: 'assistant.col.hits',
  shots: 'assistant.col.shots',
  hit_share: 'assistant.col.hitShare',
  count: 'charts.measureName.count',
  radius: 'volumes.edit.radius',
  total: 'versus.total',
  confidence: 'assistant.col.confidence',
  text: 'assistant.col.text',
  number: 'assistant.col.number',
  kind: 'assistant.col.kind',
  label: 'assistant.col.label',
  lost: 'assistant.col.lost',
  brakes_later: 'assistant.col.brakesLater',
  slowest: 'assistant.col.slowest',
  slowest_diff: 'assistant.col.slowestDiff',
  against: 'assistant.col.against',
};
/** A column of what a step counted. */
export const measureText = (key: string): string => (MEASURE[key] ? t(MEASURE[key]) : key);

/** A counted line's name: the whole, the side in the reader's words, or that nothing was written there. */
export function lineText(label: string, column?: string | number): string {
  if (label === 'total') return t('versus.total');
  if (label === THE_OTHERS) return t('assistant.line.other');
  if (label.startsWith(NO_VALUE)) return t(/weapon|gun/i.test(label.slice(NO_VALUE.length)) ? 'assistant.line.noWeapon' : 'assistant.line.none');
  return column === 'team' ? sideName(label) : named(label);
}

/** A counted number as it is written there. */
export const countText = (key: string, n: number): string => (key === 'hit_share' ? pctText(n) : Number.isInteger(n) ? int(n) : num(n, 2));

/**
 * The columns worth their room beside each other in a narrow table. Counted by weapon, whoever knocks out and whoever
 * falls are the same rows, so a second column of them and a ratio of 1 say nothing, and neither does the same number of
 * players in each line. What the answer cites always stays.
 */
export function shownKeys(lines: readonly Record<string, unknown>[], column: string | number | undefined, cited: readonly string[] = []): string[] {
  const all = [...new Set(lines.flatMap((l) => Object.keys(l)))];
  if (lines.length < 3) return all;
  const drop = new Set<string>();
  if (lines.every((l) => l.players === lines[0].players)) drop.add('players');
  if (column !== 'team' && column !== 'player' && lines.every((l) => l.kills === l.deaths)) drop.add('deaths').add('kd');
  return all.filter((k) => !drop.has(k) || cited.includes(k));
}

/** Where a number is from, in words: "bow: Kills 300". */
export const countedText = (s: Source): string =>
  t('assistant.from', { label: s.label !== null ? lineText(s.label) : t(s.key === 'text' ? 'assistant.col.text' : 'versus.total'), what: measureText(s.key), n: countText(s.key, s.n) });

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
  race_corners: 'list',
  show_corner: 'pin',
};
