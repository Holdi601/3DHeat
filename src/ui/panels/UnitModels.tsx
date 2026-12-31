import { useMemo, useState, useSyncExternalStore } from 'react';
import { useShell } from '../shell/shellStore';
import { int, num, t } from '../../i18n';
import { useStore } from '../../state/store';
import { currentCatalogSelection, useCatalogSelection, usePacksReady } from '../../state/catalogSelection';
import { figurePackReady } from '../../figures/catalog';
import { modelPackIndexStamp, packGames } from '../../figures/figurepack';
import { FIGURES_ONLY, OTHER_DATA, useModelChoice } from '../../figures/modelChoice';
import { modelUse } from '../../figures/modelUse';
import { onPackModelsChange, packModelsFailures, packModelsStamp, packModelsStatus } from '../../figures/packModels';
import { folderGameName } from '../../data/mapNames';
import { useMemberRoom, useRoom } from '../../session/room';
import { useSessionStore } from '../../session/store';
import { Segmented, Slider } from '../controls';
import { DETAIL_DISTANCE_MIN, distanceLowered, distanceMax, MODEL_DETAILS, type ModelDetail } from '../../figures/detail';
import { useDetailDistance } from '../../figures/detailDistance';
import { inApp } from '../../appHost';

/** The model packs' games once their index is here (null before). */
function usePackGames(): readonly string[] | null {
  const ready = usePacksReady();
  // A pack a session's host shared comes later: its index changes the stamp, and the room's status with it.
  const status = useMemberRoom((s) => s.status);
  const stamp = modelPackIndexStamp();
  return useMemo(() => (ready ? [...packGames()] : null), [ready, status, stamp]);
}

/** What the line on the unit models says is made from (`unitModelsStatus`). */
export interface UnitModelsInput {
  /** The model packs' games (null: their index is not here yet). */
  games: readonly string[] | null;
  /** The data's game as the packs tell it (or the game picked, without data). */
  game: string | null;
  /** The unit models in use for it: '' game models, `FIGURES_ONLY`, or a game drawn first. */
  value: string;
  /** This viewer's role in a session (null: none). */
  role: string | null;
  /** The host's room as a member sees it: model packs it needs, and how each stands here. */
  needs: readonly { id: string; kind: string; name: string }[];
  status: Record<string, string>;
  progress: { done: number; all: number; name: string } | null;
  /** Data loaded, and how many of its units are drawn as game models. */
  use: { units: number; models: number; borrowed?: number } | null;
  /** Game models asked for and still on their way, and those that could not be loaded (`packModelsStatus`). */
  models?: { loading: number; failed: number };
}

/**
 * What the loaded data's units look like now, in a line: game models for so many of them, a pack that is here but
 * not used, none found, or (a session member) the host's models still to get. Null when there is nothing to say.
 */
export function unitModelsStatus(x: UnitModelsInput): { text: string; tone: 'ok' | 'note' } | null {
  if (!x.games) return null;
  // A session member: the host's models that are not here yet.
  if (x.role && x.role !== 'host' && x.value !== FIGURES_ONLY) {
    const need = x.needs.find((n) => n.kind === 'model-pack' && x.status[n.id] && x.status[n.id] !== 'have');
    if (need) {
      const st = x.status[need.id];
      const p = x.progress;
      if (p && p.name === need.name) return { text: t('catalog.models.hostLoading', { done: int(p.done), all: int(p.all) }), tone: 'note' };
      if (st !== 'checking') return { text: st === 'offered' ? t('catalog.models.hostOffers') : t('catalog.models.hostLacks'), tone: 'note' };
    }
  }
  const name = x.game ? folderGameName(x.game) : '';
  if (!x.games.length) return { text: t('catalog.models.notFound'), tone: 'note' };
  if (x.value === FIGURES_ONLY) return { text: x.game && x.games.includes(x.game) ? t('catalog.models.notUsed', { game: name }) : t('catalog.models.notUsedAny'), tone: 'note' };
  if (!x.use || !x.use.units) return null;
  if (!x.use.models) return { text: x.game ? t('catalog.models.noneFor', { game: name }) : t('catalog.models.noneForData'), tone: 'note' };
  const text = t('catalog.models.inUse', { used: int(x.use.models), all: int(x.use.units) });
  // Models of another game's pack standing in for vehicles the game's own pack lacks: said, never counted as its own.
  const borrowed = !x.value && x.game && x.use.borrowed ? t('catalog.models.borrowed', { count: int(x.use.borrowed) }) : '';
  // Said plainly while models are on their way, or when some could not be had: never a stand-in passed off as done.
  const more = [
    x.models?.loading ? t('catalog.models.loading', { count: int(x.models.loading) }) : '',
    x.models?.failed ? t('catalog.models.failed', { count: int(x.models.failed) }) : '',
  ].filter(Boolean);
  return { text: [text, borrowed, ...more].filter(Boolean).join(' '), tone: more.length ? 'note' : 'ok' };
}

let packsHere = false;
void figurePackReady.then(() => (packsHere = true));

/** The line on the unit models now, from the stores (the panels, and the session smoke test through the room's hook). */
export function currentUnitModelsStatus(fallback = ''): { text: string; tone: 'ok' | 'note' } | null {
  const dataset = useStore.getState().dataset;
  const game = dataset ? currentCatalogSelection().dataGame : fallback || null;
  const key = game || OTHER_DATA;
  const mc = useModelChoice.getState();
  const value = mc.host && mc.host.game === key ? mc.host.choice : (mc.choices[key] ?? '');
  const member = useMemberRoom.getState();
  return unitModelsStatus({
    games: packsHere ? packGames() : null,
    game,
    value,
    role: useSessionStore.getState().role,
    needs: useRoom.getState().doc.needs,
    status: member.status,
    progress: member.progress,
    use: dataset && packsHere ? modelUse(dataset, game) : null,
    models: packModelsStatus(),
  });
}

/** `currentUnitModelsStatus`, drawn again whenever what it is made from changes. */
export function useUnitModelsStatus(fallback = ''): { text: string; tone: 'ok' | 'note' } | null {
  usePackGames();
  useCatalogSelection();
  useStore((s) => s.dataset);
  useModelChoice((s) => s.choices);
  useModelChoice((s) => s.host);
  useRoom((s) => s.doc);
  useMemberRoom((s) => s.status);
  useMemberRoom((s) => s.progress);
  useSessionStore((s) => s.role);
  useSyncExternalStore(onPackModelsChange, packModelsStamp);
  return currentUnitModelsStatus(fallback);
}

/**
 * The unit models the loaded data is drawn with, chosen for its game: game models (the default: the game's own model
 * pack, at full detail where the figure is big on screen), simple figures, or another game's pack for the vehicles
 * it has (War Thunder's models on a DCS recording). Without data, the choice is for the game picked above (`game`).
 * Always shown, with a line on what it does now: so many units as game models, a pack here but not used, none found,
 * or the session host's models still to get (a member follows the host's choice, `session/room.ts`).
 */
export function UnitModels({ game: fallback = '' }: { game?: string }) {
  const games = usePackGames() ?? [];
  const selection = useCatalogSelection();
  const hasData = useStore((s) => !!s.dataset);
  const choices = useModelChoice((s) => s.choices);
  const host = useModelChoice((s) => s.host);
  const setChoice = useModelChoice((s) => s.set);
  const status = useUnitModelsStatus(fallback);
  const game = hasData ? selection.dataGame : fallback || null;
  const key = game || OTHER_DATA;
  const following = !!host && host.game === key;
  const value = following ? host.choice : (choices[key] ?? '');
  const options = [
    { value: '', label: t('catalog.models.game') },
    { value: FIGURES_ONLY, label: t('catalog.models.simple') },
    ...games.filter((g) => g !== game).map((g) => ({ value: g, label: t('catalog.models.other', { game: folderGameName(g) }) })),
  ];
  return (
    <div className="field" data-unit-models>
      <div className="label">
        <span>{t('catalog.models.label')}</span>
      </div>
      <select
        data-unit-models-select
        value={value}
        disabled={following}
        title={following ? t('catalog.models.hostPicks') : undefined}
        onChange={(e) => {
          setChoice(key, e.target.value);
          // The view draws again with the figures worked out anew; models or figures, they are what is drawn now.
          useStore.getState().patchTeam({ figures: true });
        }}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {status && (
        <div className="hint" data-unit-models-status={status.tone}>
          {status.text}
        </div>
      )}
      {following && <div className="hint">{t('catalog.models.hostPicks')}</div>}
      {value && value !== FIGURES_ONLY && <div className="hint">{t('catalog.models.otherHint', { game: folderGameName(value) })}</div>}
    </div>
  );
}

/**
 * Over the view: the loaded data's game models that could not be read, how many, until it is read (the reasons as its
 * tooltip and in the log). A pack nobody can read once looked like one that was not there: its units were simply
 * drawn as simple figures.
 */
export function UnitModelsFailed() {
  useSyncExternalStore(onPackModelsChange, packModelsStamp);
  const hasData = useStore((s) => !!s.dataset);
  const [seen, setSeen] = useState(0);
  const { failed } = packModelsStatus();
  if (!hasData || failed <= seen) return null;
  return (
    <div className="auto-level auto-level-error" role="status" data-testid="unit-models-failed" title={packModelsFailures().join('\n')}>
      {`${t('catalog.models.label')}: ${t('catalog.models.failed', { count: int(failed) })}`}
      {' · '}
      <button type="button" className="link" onClick={() => setSeen(failed)}>
        {t('app.autoLevel.dismiss')}
      </button>
    </div>
  );
}

/** One line where the match replay lists its units: how they are drawn, and where to change it. */
export function UnitModelsNote() {
  const status = useUnitModelsStatus();
  const docks = useShell((s) => s.layout === 'docks');
  if (!status) return null;
  // DESIGN.md RA-18: the Players page speaks of the match, not of the program; models on their way are a small ring.
  if (docks) return packModelsStatus().loading ? <span className="models-ring" role="status" title={status.text} aria-label={status.text} data-testid="models-ring" /> : null;
  return (
    <div className="hint" data-unit-models-note={status.tone}>
      {t('catalog.models.note', { status: status.text, where: `${t(docks ? 'docks.style.title' : 'units.figures.title')} › ${t('catalog.models.label')}` })}
    </div>
  );
}

/**
 * How fine the game models are drawn (`team.modelDetail`, figures/detail.ts): Automatic keeps full detail where it
 * shows and steps the finest build back while frames run late; High never draws the finest build; Highest draws it
 * wherever a unit is big enough on screen. Saved with the settings and shared in a session with the figures.
 */
export function ModelDetailSetting() {
  const detail = useStore((s) => s.team.modelDetail);
  const patchTeam = useStore((s) => s.patchTeam);
  const label = (d: ModelDetail) => (d === 'auto' ? 'detailAuto' : d === 'high' ? 'detailHigh' : 'detailHighest');
  return (
    <div className="field" data-testid="model-detail">
      <div className="label">
        <span>{t('catalog.models.detail')}</span>
      </div>
      <Segmented<ModelDetail>
        value={detail}
        options={MODEL_DETAILS.map((d) => ({ value: d, label: t(`catalog.models.${label(d)}`), title: t(`catalog.models.${label(d)}Title`) }))}
        onChange={(v) => patchTeam({ modelDetail: v })}
      />
    </div>
  );
}

/**
 * "Figure detail distance" (`figures/detailDistance.ts`): how far away the figures keep their detailed models. This
 * viewer's own (in a session every member sets its own, never shared). When the figures hold the frames up, the
 * distance in force is lowered for a while and this says so, with the number in force.
 */
export function DetailDistanceSetting() {
  const distance = useDetailDistance((s) => s.distance);
  const now = useDetailDistance((s) => s.now);
  const set = useDetailDistance((s) => s.set);
  const fmt = (v: number) => `${num(v, v < 1 ? 2 : 1)}×`;
  return (
    <div data-testid="detail-distance">
      <Slider
        label={t('catalog.models.distance')}
        value={distance}
        min={DETAIL_DISTANCE_MIN}
        max={distanceMax(inApp())}
        step={0.25}
        onChange={set}
        format={fmt}
        hint={t('catalog.models.distanceHint')}
      />
      {distanceLowered(distance, now) && (
        <div className="hint" data-testid="detail-distance-lowered">
          {t('catalog.models.distanceLowered', { now: fmt(now) })}
        </div>
      )}
    </div>
  );
}
