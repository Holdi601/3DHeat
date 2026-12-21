/**
 * Memory in the window "Data, map, memory": one bar for the computer's memory,
 * one for the graphics card's, each with a sentence, and what takes the room.
 *
 * In the desktop app the bars are as long as the computer's own memory and the
 * card's, read from the machine (`liveBudget.ts`): nothing in it is held to a
 * number of ours. Only a browser tab has a limit, the browser's, and says so.
 */

import { useEffect, useState } from 'react';
import { inApp } from '../../appHost';
import { useLiveMemory } from '../../data/liveBudget';
import type { HostMemory } from '../../data/hostMemory';
import { currentHeld, formatBytes, gpuReading, ramMargin, type Budgets } from '../../data/memory';
import { int, t, useLang } from '../../i18n';
import { unloadData, unloadLevel } from '../../session/unload';
import { useStore } from '../../state/store';
import { useEngine } from '../EngineContext';
import { useMapName, useMemoryUsed } from './DataWindow';
import { matchesHeld } from './mapRow';
import { memoryLine } from './partLines';
import { ramRoom } from './room';

function Bar({ name, used, total, note }: { name: string; used: number; total: number; note: string }) {
  const part = total > 0 ? Math.min(1, used / total) : 0;
  return (
    <div className="dw-room">
      <div>
        <b>{name}</b>
        <span>{memoryLine(used, total)}</span>
      </div>
      <div className="bar" role="meter" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(part * 100)}>
        <div style={{ width: `${(part * 100).toFixed(1)}%` }} />
      </div>
      <div className="hint">{note}</div>
    </div>
  );
}

export function ramNote(rows: number, budgets: Budgets, host: HostMemory | null, app: boolean): string {
  const said = t('docks.dw.mem.rows', { rows: int(rows) });
  if (!app) return `${said} ${t('docks.dw.mem.tab', { budget: formatBytes(budgets.ram) })}`;
  return host && host.freeBytes !== null ? `${said} ${t('docks.dw.mem.free', { free: formatBytes(host.freeBytes), margin: formatBytes(ramMargin(host.totalBytes)) })}` : said;
}

export function MemoryRoom() {
  useLang();
  const engine = useEngine();
  const dataset = useStore((s) => s.dataset);
  const budgets = useStore((s) => s.budgets);
  const loading = useStore((s) => s.load.active);
  const map = useMapName();
  const host = useLiveMemory((s) => s.host);
  const used = useMemoryUsed();
  // What the card holds changes while parts of the data go up: read once a second, as long as this is on screen.
  const [, again] = useState(0);
  useEffect(() => {
    const id = setInterval(() => again((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, []);
  if (!dataset) return null;
  const app = inApp();
  const live = engine?.live;
  const onCard = live ? live.gpuBytes + live.levelBytes + (live.worldBytes ?? 0) : 0;
  const card = app && host ? gpuReading(host, currentHeld()) : null;
  return (
    <div data-testid="memory-room">
      <Bar name={t('docks.dw.mem.ram')} used={used} total={ramRoom(budgets, host, app)} note={ramNote(dataset.count, budgets, host, app)} />
      <Bar
        name={t('docks.dw.mem.gpu')}
        used={onCard}
        total={card?.card ?? budgets.gpu}
        note={`${t('docks.dw.mem.gpuBoth')}${card?.others ? ` ${t('docks.dw.mem.gpuOthers', { others: formatBytes(card.others) })}` : ''}`}
      />
      <h4 className="dw-head">{t('docks.dw.fold.mem.use')}</h4>
      <div className="dw-takes">
        <div>
          <span>{t('docks.dw.mem.heat', { count: matchesHeld(dataset) })}</span>
          <span className="val">{formatBytes(used)}</span>
          <button type="button" disabled={loading} title={t('heat.unload.dataTitle')} onClick={() => unloadData()}>
            {t('heat.memoryPanel.evict')}
          </button>
        </div>
        {map && (
          <div>
            <span>{t('docks.dw.mem.map', { name: map })}</span>
            <span className="val">{formatBytes(live?.levelBytes ?? 0)}</span>
            <button type="button" title={t('heat.unload.levelTitle')} onClick={() => unloadLevel()}>
              {t('heat.memoryPanel.evict')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
