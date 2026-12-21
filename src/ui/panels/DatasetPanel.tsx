import { formatCount } from '../../data/synth';
import { useStore } from '../../state/store';
import { int, num, t, useLang } from '../../i18n';
import { startNew, unloadData, unloadLevel, useHitsLoaded, useMapLeft } from '../../session/unload';
import { signed, useGroundFit } from '../../data/groundFitRun';
import { LoadedRow } from '../docks/LoadedRow';
import { matchesHeld } from '../docks/mapRow';
import { useShell } from '../shell/shellStore';

/**
 * What is loaded: the dataset's name, its groups, persons and span, what the
 * load decided differently, and Unload. At the top of the Source panel, so the
 * first thing the panel says is what the view is showing; nothing at all while
 * nothing is loaded.
 *
 * The test-data generator that used to share this panel is a developer tool
 * now (`DevToolsPanel`): it is how performance is checked, not how anyone
 * starts an analysis.
 */
export function DatasetSummary() {
  const dataset = useStore((s) => s.dataset);
  const docks = useShell((s) => s.layout === 'docks');
  const fit = useGroundFit();
  const fixes = fit.dataset === dataset ? fit.fixes : [];
  const grounded = fit.dataset === dataset ? fit.grounded : [];
  if (!dataset) return null;
  return (
    <div className="field dataset-summary" data-testid="dataset-summary">
      {docks ? (
        <LoadedRow name={dataset.name} line={t('docks.dw.line.data', { count: matchesHeld(dataset), rows: int(dataset.count) })} />
      ) : (
      <div className="label">
        <span>{t('heat.datasetPanel.loaded')}</span>
        <span className="val">{formatCount(dataset.count)}</span>
      </div>
      )}
      <div className="hint">
        {!docks && (
          <>
        <b>{dataset.name}</b>
        <br />
          </>
        )}
        {t('heat.datasetPanel.summary', {
          teams: dataset.teamLabels.length,
          persons: dataset.personLabels.length,
          span: num(dataset.timeRange[1] - dataset.timeRange[0], 0),
        })}
      </div>
      {/* What the load decided differently, kept visible for as long as the
          dataset is: an empty Groups panel needs its reason to hand. */}
      {dataset.warnings.length > 0 && (
        <div className="hint" style={{ color: 'var(--warm)' }}>
          {dataset.warnings.map((w, i) => (
            <div key={i}>· {w}</div>
          ))}
        </div>
      )}
      {/* Matches whose ground units were lifted onto the level (`data/groundFit.ts`): said for as long as they are shown so. */}
      {fixes.length > 0 && (
        <div className="hint" style={{ color: 'var(--warm)' }}>
          {fixes.map((f) => (
            <div key={f.session}>· {t('heat.groundFit.fixed', { match: f.label || '-', metres: signed(f.metres), spread: num(f.spread, 1) })}</div>
          ))}
        </div>
      )}
      {/* Recordings without heights whose units were put on the level's ground: said for as long as they are shown so. */}
      {grounded.length > 0 && (
        <div className="hint" style={{ color: 'var(--warm)' }}>
          {grounded.map((g) => (
            <div key={g.session}>· {t('heat.groundFit.grounded', { match: g.label || '-', rows: formatCount(g.rows) })}</div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Putting things away, under what is loaded (`session/unload.ts`): Unload the data, Unload the level, and New for
 * another level and other data. Each is forgotten for the next start too. Nothing while nothing is loaded. A map
 * that stayed when its data went still takes memory: said, right over the button that unloads it.
 */
export function WorkspaceActions() {
  useLang();
  const dataset = useStore((s) => s.dataset);
  const level = useStore((s) => s.level);
  const busy = useStore((s) => s.load.active);
  const hits = useHitsLoaded();
  const left = useMapLeft((s) => s.map);
  if (!dataset && !level && !hits) return null;
  return (
    <>
    {!dataset && !hits && level && left?.deref() === level && (
      <div className="hint" data-testid="map-left">
        {t('heat.unload.mapLeft')}
      </div>
    )}
    <div className="row wrap" data-testid="workspace-actions">
      {(dataset || hits) && (
        <button onClick={() => unloadData()} disabled={busy} title={t('heat.unload.dataTitle')} data-testid="unload-data" data-usage="cmd:unloadData">
          {t('heat.unload.data')}
        </button>
      )}
      {level && (
        <button onClick={() => unloadLevel()} title={t('heat.unload.levelTitle')} data-testid="unload-level" data-usage="cmd:unloadLevel">
          {t('heat.unload.level')}
        </button>
      )}
      <button onClick={() => void startNew()} disabled={busy} title={t('heat.unload.newTitle')} data-testid="start-new" data-usage="cmd:startNew">
        {t('heat.unload.new')}
      </button>
    </div>
    </>
  );
}
