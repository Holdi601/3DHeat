/**
 * The rail at the left edge of the docks: what is in hand (select, draw, pin,
 * measure, and on the Tactics board its own tools), undo and redo, where the
 * camera looks from, and three saved views. Every button is a shortcut's
 * (`runShortcut`), so a key and a click are one thing, and a tool or a camera
 * view that is on is lit. It draws again when one of those changes, never per
 * frame.
 */

import { useEffect, useRef, useState } from 'react';
import { t, useLang } from '../../i18n';
import { useMarks } from '../../session/marks';
import { usePlanStore, type BoardTool } from '../../state/planStore';
import { useRaceStore } from '../../state/raceStore';
import { useReplayStore } from '../../state/replayStore';
import { useSavedViews, type SavedView } from '../../state/savedViews';
import { useStore } from '../../state/store';
import { useVolumeStore } from '../../volumes/store';
import { useEngine } from '../EngineContext';
import { followSomeone } from './follow';
import { toolKeys } from '../tactics/boardKeys';
import { Icon, type IconName } from '../shell/Icon';
import { toast } from '../shell/kit';
import { bindActions, hit, keyText, runShortcut } from '../shell/shortcuts';
import { typing } from '../viewKeys';
import { openPage } from './pages';
import { useArea } from './AreaTag';
import { copyPicture, textMarked } from './picture';
import { useEyeLevel } from './eyeLevel';

/** The saved views with a button of their own. */
export const SLOTS = 3;

function RailButton({ icon, label, title, keys, on = false, disabled, usage, onClick }: { icon: IconName; label: string; title?: string; keys?: string; on?: boolean; disabled?: boolean; usage: string; onClick: () => void }) {
  return (
    <button type="button" className={on ? 'on' : ''} aria-pressed={on} disabled={disabled} title={`${title ?? label}${keys ? ` (${keys})` : ''}`} data-usage={usage} data-testid={`rail-${usage.split(':')[1]}`} onClick={onClick}>
      <Icon name={icon} size={17} />
      <span>{label}</span>
      {keys && <kbd>{keys.replace('Shift+', '⇧')}</kbd>}
    </button>
  );
}

/** A shortcut's first key, as on its cap. */
const first = (id: string) => keyText(id)?.split(' / ')[0];

export function Rail() {
  useLang();
  const tab = useRaceStore((s) => s.tab);
  if (tab === 'globe') return null;
  return (
    <nav className="dock-rail" aria-label={t('docks.rail')} data-testid="dock-rail">
      {tab === 'plan' ? <BoardTools /> : <MarkTools tab={tab} />}
      <span className="dock-space" />
      <CameraViews tab={tab} />
      {(tab === 'heat' || tab === 'match') && <Slots />}
      <PictureButton />
    </nav>
  );
}

/**
 * A piece of ground marked point by point, and the numbers for inside it: the volumes' polygon, one press away. Once
 * it is closed its numbers are shown on the Analyse page; it only counts, the picture stays whole.
 */
function AreaTool() {
  const on = useVolumeStore((s) => s.drawing === 'polygon');
  const there = useStore((s) => !!s.dataset);
  const count = useVolumeStore((s) => s.volumes.length);
  const was = useRef<number | null>(null);
  useEffect(() => {
    if (on) was.current = count;
    // Closed, not given up: there is one more.
    else if (was.current !== null) {
      if (count > was.current) {
        useArea.setState({ id: useVolumeStore.getState().volumes.at(-1)?.id ?? null });
        openPage('analyse');
      }
      was.current = null;
    }
  }, [on, count]);
  const press = () => {
    const v = useVolumeStore.getState();
    if (on) return v.cancelDraw();
    // One tool in the hand at a time.
    useMarks.getState().setTool('off');
    v.startDraw('polygon');
    toast(t('volumes.hint.polygon'), 'info', 5000, 'tool');
  };
  return <RailButton icon="area" label={t('docks.rail.area')} title={t('docks.rail.areaTitle')} on={on} disabled={!there} usage="tool:area" onClick={press} />;
}

function MarkTools({ tab }: { tab: string }) {
  const tool = useMarks((s) => s.tool);
  const area = useVolumeStore((s) => s.drawing !== null);
  // Another tool taken up, by a key too: the area is put down.
  useEffect(() => {
    if (tool !== 'off') useVolumeStore.getState().cancelDraw();
  }, [tool]);
  const undo = useMarks((s) => s.past.length > 0);
  const redo = useMarks((s) => s.future.length > 0);
  return (
    <>
      <RailButton icon="cursor" label={t('docks.rail.select')} title={t('docks.rail.selectTitle')} keys={tool === 'off' && !area ? undefined : 'Esc'} on={tool === 'off' && !area} usage="tool:select" onClick={() => (useMarks.getState().setTool('off'), useVolumeStore.getState().cancelDraw())} />
      <RailButton icon="draw" label={t('marks.tool.draw')} title={t('docks.rail.drawTitle')} keys={first('markDraw')} on={tool === 'draw' || tool === 'erase'} usage="tool:draw" onClick={() => (tool === 'draw' ? useMarks.getState().setTool('off') : useMarks.getState().setTool('draw'))} />
      <RailButton icon="pin" label={t('docks.rail.pin')} title={t('marks.tool.pin')} keys={first('markPin')} on={tool === 'pin'} usage="tool:pin" onClick={() => runShortcut('markPin')} />
      <RailButton icon="ruler" label={t('marks.tool.measure')} keys={first('markMeasure')} on={tool === 'measure'} usage="tool:measure" onClick={() => runShortcut('markMeasure')} />
      {(tab === 'heat' || tab === 'match') && <AreaTool />}
      <UndoRedo undo={undo} redo={redo} onUndo={() => runShortcut('markUndo')} onRedo={() => runShortcut('markRedo')} />
    </>
  );
}

const BOARD: Array<{ id: BoardTool; icon: IconName; key: string }> = [
  { id: 'select', icon: 'cursor', key: 'docks.rail.select' },
  { id: 'place', icon: 'above', key: 'tactics.tool.place' },
  { id: 'waypoints', icon: 'match', key: 'docks.rail.route' },
  { id: 'throw', icon: 'arrow', key: 'tactics.tool.throw' },
  { id: 'area', icon: 'circle', key: 'tactics.tool.area' },
  { id: 'draw', icon: 'draw', key: 'tactics.tool.draw' },
  { id: 'note', icon: 'note', key: 'tactics.tool.note' },
  { id: 'measure', icon: 'ruler', key: 'tactics.tool.measure' },
  { id: 'erase', icon: 'erase', key: 'tactics.tool.erase' },
];

function BoardTools() {
  const tool = usePlanStore((s) => s.tool);
  const undo = usePlanStore((s) => s.past.length > 0);
  const redo = usePlanStore((s) => s.future.length > 0);
  const s = usePlanStore.getState;
  return (
    <>
      {BOARD.map((b) => (
        <RailButton key={b.id} icon={b.icon} label={t(b.key)} keys={toolKeys(b.id).split(' / ')[0]} on={tool === b.id} usage={`tool:${b.id}`} onClick={() => s().setTool(b.id)} />
      ))}
      <UndoRedo undo={undo} redo={redo} onUndo={() => s().undo()} onRedo={() => s().redo()} />
    </>
  );
}

function UndoRedo({ undo, redo, onUndo, onRedo }: { undo: boolean; redo: boolean; onUndo: () => void; onRedo: () => void }) {
  return (
    <div className="dock-pair">
      <button type="button" disabled={!undo} aria-label={t('docks.rail.undo')} title={`${t('docks.rail.undo')} (${keyText('markUndo')})`} data-usage="cmd:undo" onClick={onUndo}>
        <Icon name="undo" size={16} />
      </button>
      <button type="button" disabled={!redo} aria-label={t('docks.rail.redo')} title={`${t('docks.rail.redo')} (${keyText('markRedo')})`} data-usage="cmd:redo" onClick={onRedo}>
        <Icon name="redo" size={16} />
      </button>
    </div>
  );
}

function CameraViews({ tab }: { tab: string }) {
  const engine = useEngine();
  const parallel = useStore((s) => s.camera.projection === 'orthographic');
  const there = useStore((s) => !!s.dataset || !!s.level) || tab !== 'heat';
  const figures = useStore((s) => s.mode === 'team' && !!s.dataset);
  const follow = useReplayStore((s) => s.follow !== null);
  const eye = useEyeLevel((s) => !!s.from);
  // Which parallel view it is, is only known from the last button: the camera itself keeps no name.
  const [top, setTop] = useState(false);
  // On the board these letters are its tools.
  const keys = (id: string) => (tab === 'plan' ? undefined : first(id));
  return (
    <>
      <span className="dock-rail-head">{t('docks.rail.camera')}</span>
      {((tab === 'match' && figures) || (follow && tab !== 'race')) && (
        <RailButton icon="follow" label={t('docks.rail.follow')} title={t(follow ? 'docks.rail.followOff' : 'docks.rail.followTitle')} keys={first('followToggle')} on={follow} usage="cam:follow" onClick={() => followSomeone(engine) || toast(t('docks.rail.noOne'))} />
      )}
      <RailButton icon="above" label={t('docks.rail.top')} title={t('shell.key.topView')} keys={keys('topView')} on={parallel && top} disabled={!there} usage="cam:top" onClick={() => (parallel && top ? engine?.setProjection('perspective') : runShortcut('topView'), setTop(true))} />
      <RailButton icon="plan" label={t('docks.rail.tilted')} title={t('shell.key.isoView')} keys={keys('isoView')} on={parallel && !top} disabled={!there} usage="cam:tilted" onClick={() => (runShortcut('isoView'), setTop(false))} />
      <RailButton icon="stand" label={t('docks.rail.eye')} title={t(eye ? 'docks.rail.eyeOff' : 'docks.rail.eyeTitle')} keys={first('eyeLevel')} on={eye} disabled={!there} usage="cam:eye" onClick={() => runShortcut('eyeLevel')} />
      <RailButton icon="sync" label={t('docks.rail.reset')} title={t('shell.key.resetView')} keys={keys('resetView')} disabled={!there} usage="cam:reset" onClick={() => runShortcut('resetView')} />
    </>
  );
}

/** The view as a picture on the clipboard: here and with Ctrl+C. */
function PictureButton() {
  const engine = useEngine();
  useEffect(() => {
    if (!engine) return;
    const take = () => void copyPicture(engine);
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || typing(e) || textMarked() || !hit('picture', e)) return;
      e.preventDefault();
      take();
    };
    const unbind = bindActions({ picture: take });
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      unbind();
    };
  }, [engine]);
  return <RailButton icon="picture" label={t('docks.picture.label')} title={t('docks.picture.title')} disabled={!engine} usage="cmd:picture" onClick={() => runShortcut('picture')} />;
}

function Slots() {
  const views = useSavedViews((s) => s.views);
  return (
    <>
      <span className="dock-rail-head">{t('docks.page.views')}</span>
      <div className="dock-slots">
        {Array.from({ length: SLOTS }, (_, i) => {
          const v = views[i] as SavedView | undefined;
          const key = `Alt+${i + 1}`;
          return (
            <button key={i} type="button" className={v ? '' : 'free'} aria-label={v ? v.name : t('docks.rail.slotFree', { n: i + 1 })} title={v ? `${v.name} (${key})` : `${t('docks.rail.slotFree', { n: i + 1 })} (${first('saveView')})`} data-usage="view:slot" data-testid={`slot-${i + 1}`} onClick={() => (v ? runShortcut('goView', i) : runShortcut('saveView'))}>
              {i + 1}
            </button>
          );
        })}
      </div>
    </>
  );
}
