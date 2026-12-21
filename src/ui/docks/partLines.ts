/**
 * What the window "Data, map, memory" says of each part and each closed fold
 * (DataWindow.tsx), in a few words: the left column is a summary, so the
 * window is worth a look without opening anything in it.
 */

import { create } from 'zustand';
import { formatBytes } from '../../data/memory';
import { int, num, t } from '../../i18n';

export const percent = (v: number): string => t('heat.levelPanel.percent', { value: num(v * 100, 0) });

/** How much of a pick is loaded: every row of every match, some matches whole, or every n-th row of all. */
export type Way = 'all' | 'some' | 'thin';

/** What the data panel knows of the files picked last (SourcePanel.tsx), for the lines here. */
export interface PickStatus {
  /** The files by name; empty before any. */
  name: string;
  /** They are loaded, not only picked. */
  loaded: boolean;
  /** Whether what the columns are is known: said by the files, guessed, or something is missing; null while they are read. */
  columns: 'ok' | 'unsure' | 'bad' | null;
  /** Rules that leave rows out. */
  rules: number;
  way: Way;
  fit: 'fits' | 'tight' | 'too-big' | null;
}

export const NO_PICK: PickStatus = { name: '', loaded: false, columns: null, rules: 0, way: 'all', fit: null };

export const usePickStatus = create<PickStatus>(() => NO_PICK);

export interface DataNow {
  loading: boolean;
  /** Of the load, 0 to 1; null while it cannot be told. */
  fraction: number | null;
  matches: number;
  rows: number;
  /** The hit analysis has the files, and no rows are loaded. */
  hits: boolean;
  pick: PickStatus;
}

export function dataLine(d: DataNow): string {
  if (d.loading) return d.fraction ? t('docks.dw.line.loading', { percent: percent(d.fraction) }) : t('docks.dw.line.reading');
  if (d.rows > 0) return t('docks.dw.line.data', { count: d.matches, rows: int(d.rows) });
  if (d.hits) return t('docks.dw.line.hits');
  return d.pick.name ? t('docks.dw.line.picked') : t('docks.dw.line.noData');
}

export interface MapNow {
  /** The map on screen by name; empty for none. */
  name: string;
  /** It was found by itself, from the data. */
  auto: boolean;
  loading: string | null;
}

export function mapLine(m: MapNow): string {
  if (m.loading !== null) return m.loading ? t('docks.dw.line.mapLoading', { name: m.loading }) : t('docks.dw.line.mapReading');
  if (!m.name) return t('docks.dw.line.noMap');
  return m.auto ? t('docks.dw.line.mapAuto', { name: m.name }) : m.name;
}

export function columnsLine(p: PickStatus): string {
  if (p.columns === 'bad') return t('docks.dw.line.columnsBad');
  if (p.columns === 'unsure') return t('docks.dw.line.columnsGuessed');
  return t('docks.dw.line.columnsOk');
}

export const memoryLine = (used: number, budget: number): string => t('docks.dw.line.memory', { used: formatBytes(used), budget: formatBytes(budget) });

/** Beside "How much to load": the choice, and whether it fits. */
export function muchNote(p: PickStatus): string {
  if (!p.name) return '';
  const way = t(`docks.dw.way.${p.way}`);
  return p.fit ? `${way} · ${fitWord(p.fit)}` : way;
}

export const fitWord = (fit: 'fits' | 'tight' | 'too-big'): string => t(`docks.dw.fit.${fit === 'too-big' ? 'no' : fit}`);
