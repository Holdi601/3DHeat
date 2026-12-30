/**
 * The Charts bar on Tactics: from the level's movement map, how long each side
 * takes from its start to the named places and so who is first there, and for
 * the place chosen what players did against the least the map allows. A click
 * on a place asks the board's own "Fastest way" for it.
 */

import { useEffect, useMemo, useState } from 'react';
import { ChartView } from '../../charts/ChartView';
import type { ChartData } from '../../charts/types';
import { t, useLang } from '../../i18n';
import { useBar } from '../../volumes/signs/bar';
import { currentMap, useMoveMap } from '../../tactics/movemap/store';
import { startsOf, type Arrival } from '../../tactics/movemap/firstThere';
import type { FirstReply, FirstRequest } from '../../tactics/movemap/firstThere.worker';
import { BarFrame, Card } from './ChartsBar';

/** Places drawn: more bars than this are too thin to read; the table has them all. */
const SHOWN = 6;

export function TravelCharts() {
  useLang();
  const open = useBar((s) => s.open);
  return open ? <Open /> : null;
}

function useFirstThere(): Arrival[] | null {
  const map = useMoveMap((s) => currentMap(s));
  const cls = useMoveMap((s) => s.cls);
  const knife = useMoveMap((s) => s.knife);
  const [got, setGot] = useState<{ map: unknown; list: Arrival[] } | null>(null);
  const [worker, setWorker] = useState<Worker | null>(null);
  useEffect(() => {
    if (!map) return;
    const w = new Worker(new URL('../../tactics/movemap/firstThere.worker.ts', import.meta.url), { type: 'module' });
    w.postMessage({ id: 0, map, cls: 'all', knife: true } satisfies FirstRequest);
    setWorker(w);
    return () => {
      w.terminate();
      setWorker(null);
    };
  }, [map]);
  useEffect(() => {
    if (!worker) return;
    const id = performance.now();
    worker.onmessage = (e: MessageEvent<FirstReply>) => e.data.id === id && setGot({ map, list: e.data.list });
    worker.postMessage({ id, cls, knife } satisfies FirstRequest);
  }, [worker, map, cls, knife]);
  return map && got?.map === map ? got.list : null;
}

const secs = (v: number) => (Number.isFinite(v) ? v : NaN);

function Open() {
  const map = useMoveMap((s) => currentMap(s));
  const answer = useMoveMap((s) => s.answer);
  const list = useFirstThere();
  const [table, setTable] = useState(false);
  const starts = useMemo(() => (map ? startsOf(map) : []), [map]);
  const first = useMemo((): ChartData | null => {
    if (!list?.length) return null;
    const some = table ? list : list.slice(0, SHOWN);
    return {
      kind: 'bar',
      series: starts.map((s, k) => ({ key: s, label: t('tactics.move.spawn', { side: s }), team: k })),
      groups: some.map((a, k) => ({ key: String(k), label: a.place })),
      values: starts.map((_, k) => some.map((a) => secs(a.seconds[k]))),
      format: 'seconds',
      valueLabel: t('chartsBar.travel.seconds'),
      rows: some.length,
    };
  }, [list, starts, table]);
  const way = useMemo((): ChartData | null => {
    if (!answer) return null;
    const bars: [string, number | null | undefined][] = [
      [t('chartsBar.travel.fastest'), answer.seen?.fastest],
      [t('chartsBar.travel.usual'), answer.seen?.median],
      [t('chartsBar.travel.least'), answer.allowed],
    ];
    const has = bars.filter((b): b is [string, number] => typeof b[1] === 'number');
    if (!has.length) return null;
    return { kind: 'bar', series: [{ key: 's', label: t('chartsBar.travel.seconds') }], groups: has.map(([label]) => ({ key: label, label })), values: [has.map(([, v]) => v)], format: 'seconds', valueLabel: t('chartsBar.travel.seconds'), rows: answer.seen?.n ?? 0 };
  }, [answer]);
  const colours = useMemo(() => new Map<string, number>(), []);
  const note = !map ? t('chartsBar.travel.noMap') : list && !list.length ? t('chartsBar.travel.noPlaces') : t('chartsBar.travel.hint');
  return (
    <BarFrame says={note}>
      {map && !list && <div className="cb-wait">{t('chartsBar.travel.working')}</div>}
      {first && (
        <Card
          id="first"
          title={t('chartsBar.travel.first')}
          note={!table && list!.length > SHOWN ? t('chartsBar.travel.closest', { n: SHOWN, all: list!.length }) : undefined}
          tools={
            <button type="button" className="ghost" onClick={() => setTable(!table)}>
              {t(table ? 'chartsBar.asChart' : 'chartsBar.asTable')}
            </button>
          }
        >
          {(w) => <ChartView data={first} width={w} height={132} table={table} colorMemory={colours} onPick={(_, hit) => list![hit.g] && useMoveMap.getState().click(list![hit.g].at)} />}
        </Card>
      )}
      {way && (
        <Card id="way" title={t('chartsBar.travel.way')}>
          {(w) => <ChartView data={way} width={w} height={132} colorMemory={colours} />}
        </Card>
      )}
    </BarFrame>
  );
}
