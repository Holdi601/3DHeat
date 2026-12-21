import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { residentColumns } from '../../data/resident';
import { evictColumn, retryColumn, useColumnStore } from '../../data/columnStore';
import { currentHeld, formatBytes, gpuReading, ramMargin } from '../../data/memory';
import { RECHECK_MS, useLiveMemory } from '../../data/liveBudget';
import { effectiveGpuBudget } from '../../render/budget';
import { figureSkinsState } from '../../render/figureSkins';
import { figureCacheState } from '../../figures/meshBudget';
import { formatCount } from '../../data/synth';
import { useStore } from '../../state/store';
import { useSettled } from '../../state/settle';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { num, t } from '../../i18n';
import { Section } from '../controls';
import { useDevTools, useShell } from '../shell/shellStore';
import { reveal } from '../shell/commands';
import { MemoryRoom } from '../docks/MemoryRoom';

/**
 * What is resident right now: the dataset's columns in RAM, the rows on the
 * GPU, and the tab's own JavaScript heap, each against its budget.
 *
 * Read without touching the frame path: the columns once per dataset, the GPU
 * figures from the engine's live counters (written by the renderer as it
 * allocates, no readback), the heap every two seconds.
 */

/** Share of both budgets under which the panel offers more fidelity. */
const ROOMY = 0.25;

interface Heap {
  used: number;
  limit: number | null;
  /** `measureUserAgentSpecificMemory`, which covers workers too, or Chrome's `performance.memory`. */
  source: 'uasm' | 'performance';
}

function quickHeap(): Heap | null {
  const m = (performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
  return m ? { used: m.usedJSHeapSize, limit: m.jsHeapSizeLimit, source: 'performance' } : null;
}

/** The full measurement, where the page is cross-origin isolated; it takes a while and is asked for on demand. */
async function fullHeap(): Promise<Heap | null> {
  const p = performance as Performance & { measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }> };
  if (typeof p.measureUserAgentSpecificMemory !== 'function' || !globalThis.crossOriginIsolated) return null;
  try {
    const r = await p.measureUserAgentSpecificMemory();
    return { used: r.bytes, limit: null, source: 'uasm' };
  } catch {
    return null;
  }
}

export function MemoryPanel() {
  const dataset = useStore((s) => s.dataset);
  const budgets = useStore((s) => s.budgets);
  const budget = useStore((s) => s.budget);
  const patchBudget = useStore((s) => s.patchBudget);
  const engine = useEngine();
  // The columns on demand: what is in memory, what waits in the files, what was evicted.
  const onDemand = useColumnStore();
  const columns = useMemo(() => (dataset ? residentColumns(dataset) : []), [dataset, onDemand.version]);
  const ram = columns.reduce((a, c) => a + c.bytes, 0);
  const [heap, setHeap] = useState<Heap | null>(() => quickHeap());
  const [showAll, setShowAll] = useState(false);
  const dev = useDevTools();
  const docks = useShell((s) => s.layout === 'docks');
  const settled = useSettled();

  // Only while the heap is shown: a render every two seconds for nothing otherwise.
  useEffect(() => {
    if (!dev) return;
    const h = setInterval(() => setHeap((prev) => (prev?.source === 'uasm' ? prev : quickHeap())), 2000);
    return () => clearInterval(h);
  }, [dev, settled]);

  // GPU figures straight into the DOM: they change while chunks upload, and a
  // React render per frame for three numbers is work the frame does not need.
  const gpuLine = useRef<HTMLDivElement>(null);
  const worldLine = useRef<HTMLDivElement>(null);
  const listLine = useRef<HTMLDivElement>(null);
  const skinLine = useRef<HTMLDivElement>(null);
  const shapeLine = useRef<HTMLDivElement>(null);
  const gpuUsed = useRef(0);
  useAnimationFrame(() => {
    if (!engine || !gpuLine.current) return;
    const l = engine.live;
    gpuUsed.current = l.gpuBytes + l.levelBytes + (l.worldBytes ?? 0);
    const text = t('heat.memoryPanel.gpu', {
      rows: formatBytes(l.gpuBytes),
      level: formatBytes(l.levelBytes),
      budget: formatBytes(budgets.gpu),
      resident: formatCount(l.residentRows),
      dropped: formatCount(l.droppedRows),
    });
    if (gpuLine.current.textContent !== text) gpuLine.current.textContent = text;
    // The paint and cloud grid (render/worldHeat.ts), while it holds memory.
    if (worldLine.current) {
      const w = l.worldBytes ?? 0;
      const wt = w > 0 ? t('heat.display.memory', { bytes: formatBytes(w) }) : '';
      if (worldLine.current.textContent !== wt) worldLine.current.textContent = wt;
      worldLine.current.style.display = w > 0 ? '' : 'none';
    }
    // The models' textures, and how many are drawn smaller because the room is short (`render/skinRoom.ts`).
    if (skinLine.current) {
      const s = figureSkinsState();
      const held = t('heat.memoryPanel.models', { count: s.ready, used: formatBytes(s.mb * 1e6), room: formatBytes(s.budgetMb * 1e6) });
      const st = s.ready + s.coming === 0 ? '' : s.smaller > 0 ? `${held} ${t('heat.memoryPanel.modelsSmaller', { count: s.smaller })}` : held;
      if (skinLine.current.textContent !== st) skinLine.current.textContent = st;
      skinLine.current.style.display = st ? '' : 'none';
    }
    // The models' shapes against their room (`figures/meshBudget.ts`), and how many were let go for it.
    if (shapeLine.current) {
      const c = figureCacheState();
      const n = c.models.n + c.fine.n;
      const held = n ? t('heat.memoryPanel.shapes', { used: formatBytes((c.models.mb + c.fine.mb) * 1e6), room: formatBytes((c.models.budgetMb + c.fine.budgetMb) * 1e6) }) : '';
      const gone = c.models.evicted + c.fine.evicted;
      const st = held && gone > 0 ? `${held} ${t('heat.memoryPanel.shapesLetGo', { count: gone })}` : held;
      if (shapeLine.current.textContent !== st) shapeLine.current.textContent = st;
      shapeLine.current.style.display = st ? '' : 'none';
    }
    // The heat list against the card's limits (developer tools): every row has room, in one round
    // unless the card's limits are small.
    if (listLine.current) {
      const h = l.heatList;
      const lt = h ? t('heat.memoryPanel.heatList', { rows: formatCount(h.rows), max: formatCount(h.max), rounds: h.rounds }) : '';
      if (listLine.current.textContent !== lt) listLine.current.textContent = lt;
    }
  });

  if (!dataset) return null;
  const roomy = ram < (docks ? (budgets.ramCore ?? budgets.ram) : budgets.ram) * ROOMY && gpuUsed.current < budgets.gpu * ROOMY;
  const canFiner = budget.heatScale < 1;
  const shown = showAll ? columns : columns.slice(0, 8);

  return (
    <Section title={t('heat.memoryPanel.title')} home="mem.use">
      <div data-testid="memory-panel">
        {docks && <MemoryRoom />}
        <Numbers docks={docks}>
        <div className="hint">
          {t('heat.memoryPanel.ram', {
            used: formatBytes(ram),
            budget: formatBytes(budgets.ram),
            percent: num((ram / Math.max(1, budgets.ram)) * 100, 0),
            rows: formatCount(dataset.count),
          })}
        </div>
        <div className="hint" ref={gpuLine} />
        <div className="hint" ref={worldLine} style={{ display: 'none' }} />
        <div className="hint" ref={skinLine} data-testid="memory-models" style={{ display: 'none' }} />
        <div className="hint" ref={shapeLine} data-testid="memory-shapes" style={{ display: 'none' }} />
        <LiveBudget />
        {/* The tab's heap and every column's bytes are for debugging the viewer:
            with the developer tools only. The totals above, the columns on
            demand and the room to spare are what a user acts on. */}
        {dev && (
          <div data-dev-tool="memory">
        <div className="hint" ref={listLine} />
        {heap && (
          <div className="hint">
            {heap.limit
              ? t('heat.memoryPanel.heap', { used: formatBytes(heap.used), limit: formatBytes(heap.limit) })
              : t('heat.memoryPanel.heapAll', { used: formatBytes(heap.used) })}
          </div>
        )}
        {typeof (performance as { measureUserAgentSpecificMemory?: unknown }).measureUserAgentSpecificMemory === 'function' &&
          globalThis.crossOriginIsolated && (
            <button onClick={() => void fullHeap().then((h) => h && setHeap(h))}>{t('heat.memoryPanel.measure')}</button>
          )}
        <div className="team-list">
          {shown.map((c) => (
            <div className="team-row" key={`${c.kind}:${c.name}`}>
              <span className="name" title={c.name}>
                {c.kind === 'attr' ? c.name : t('heat.memoryPanel.core', { name: c.name })}
              </span>
              <span className="val">{formatBytes(c.bytes)}</span>
            </div>
          ))}
        </div>
        {columns.length > 8 && (
          <button onClick={() => setShowAll((v) => !v)}>
            {showAll ? t('heat.memoryPanel.fewer') : t('heat.memoryPanel.all', { count: columns.length })}
          </button>
        )}
          </div>
        )}
        </Numbers>
        {docks && (
          <button type="button" className="link" onClick={() => void reveal({ path: ['heat.viewPanel.performance'] })}>
            {t('docks.dw.mem.speed')}
          </button>
        )}
        {Object.keys(onDemand.entries).length > 0 && <OnDemandList entries={Object.values(onDemand.entries)} mapBytes={onDemand.mapBytes} evicted={onDemand.evicted} />}
        {roomy && (
          <div className={docks ? 'dw-fit' : 'hint'} style={docks ? undefined : { color: 'var(--good)' }}>
            {t('heat.memoryPanel.roomy')}{' '}
            {canFiner && (
              <button onClick={() => patchBudget({ heatScale: 1, splatsPerFrame: Math.max(budget.splatsPerFrame, 8_000_000) })}>
                {t('heat.memoryPanel.finer')}
              </button>
            )}
          </div>
        )}
      </div>
    </Section>
  );
}

/** The panel's figures: behind a click where the bars say it already (ui/docks/MemoryRoom.tsx). */
function Numbers({ docks, children }: { docks: boolean; children: ReactNode }) {
  if (!docks) return children;
  return (
    <details>
      <summary>{t('docks.dw.sizes')}</summary>
      {children}
    </details>
  );
}

/**
 * How the budgets were made from the machine's own reading: the card, what the
 * system allows, what other programs and 3DHeat hold, what is kept free; and
 * when it was read. In the native app it is read again every few seconds
 * (`liveBudget.ts`); elsewhere once, when a host answered at all.
 */
function LiveBudget() {
  const host = useLiveMemory((s) => s.host);
  const at = useLiveMemory((s) => s.at);
  const budgets = useStore((s) => s.budgets);
  const live = useStore((s) => s.budget.gpuBudgetLive);
  const ago = useRef<HTMLDivElement>(null);
  const periodic = typeof globalThis !== 'undefined' && '__TAURI_INTERNALS__' in globalThis;

  // The age straight into the DOM once a second: no render for a number.
  useEffect(() => {
    if (!at) return;
    const write = () => {
      if (!ago.current) return;
      const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
      const text = periodic
        ? t('heat.memoryPanel.live.checked', { seconds, every: Math.round(RECHECK_MS / 1000) })
        : t('heat.memoryPanel.live.checkedOnce', { seconds });
      if (ago.current.textContent !== text) ago.current.textContent = text;
    };
    write();
    const h = setInterval(write, 1000);
    return () => clearInterval(h);
  }, [at, periodic]);

  if (!host) return null;
  const gpu = gpuReading(host, currentHeld());
  const chosen = budgets.gpu;
  const capped = live != null && chosen > live * 1.001 && effectiveGpuBudget(chosen, budgets.gpuCeiling, live) < chosen;
  return (
    <div data-testid="memory-live">
      {gpu && (
        <>
          <div className="hint">
            {gpu.osBudget !== null
              ? t('heat.memoryPanel.live.gpu', { card: formatBytes(gpu.card), budget: formatBytes(gpu.osBudget) })
              : t('heat.memoryPanel.live.gpuCard', { card: formatBytes(gpu.card) })}
          </div>
          {gpu.others !== null && gpu.own !== null && (
            <div className="hint">{t('heat.memoryPanel.live.use', { others: formatBytes(gpu.others), own: formatBytes(gpu.own) })}</div>
          )}
          <div className="hint">{t('heat.memoryPanel.live.rows', { rows: formatBytes(gpu.rows), headroom: formatBytes(gpu.headroom) })}</div>
          {capped && <div className="hint" style={{ color: 'var(--warn)' }}>{t('heat.memoryPanel.live.capped', { chosen: formatBytes(chosen), live: formatBytes(live!) })}</div>}
        </>
      )}
      {host.freeBytes !== null && (
        <div className="hint">
          {t('heat.memoryPanel.live.ram', {
            total: formatBytes(host.totalBytes),
            free: formatBytes(host.freeBytes),
            margin: formatBytes(ramMargin(host.totalBytes)),
            budget: formatBytes(budgets.ramMax),
          })}
        </div>
      )}
      <div className="hint" ref={ago} />
    </div>
  );
}

/** The columns a load can read again from its files, each with where it is now. */
function OnDemandList({ entries, mapBytes, evicted }: { entries: ReturnType<typeof useColumnStore.getState>['entries'][string][]; mapBytes: number; evicted: number }) {
  const docks = useShell((s) => s.layout === 'docks');
  const resident = entries.filter((e) => e.state === 'resident');
  return (
    <div data-testid="memory-on-demand">
      <div className="hint">
        {t('heat.memoryPanel.onDemand', {
          resident: resident.length,
          count: entries.length,
          bytes: formatBytes(resident.reduce((a, e) => a + e.bytes, 0)),
          map: formatBytes(mapBytes),
          evicted,
        })}
      </div>
      <div className="team-list">
        {[...entries]
          .sort((a, b) => b.lastUsed - a.lastUsed)
          .map((e) => (
            <div className="team-row" key={e.name} data-testid={`on-demand-${e.name}`} data-state={e.state}>
              <span className="name" title={e.name}>
                {e.name}
              </span>
              <span className="val" style={{ color: e.state === 'resident' ? undefined : 'var(--text-dim)' }}>
                {t(`heat.memoryPanel.state.${e.state}`)}
              </span>
              <span className="val">{formatBytes(e.bytes)}</span>
              {e.state === 'resident' && (
                <button title={t('heat.memoryPanel.evictTitle')} onClick={() => evictColumn(e.name)}>
                  {t('heat.memoryPanel.evict')}
                </button>
              )}
              {docks && (e.state === 'deferred' || e.state === 'evicted' || e.state === 'error') && (
                <button onClick={() => void retryColumn(e.name)}>{t('docks.dw.mem.load')}</button>
              )}
            </div>
          ))}
      </div>
    </div>
  );
}
