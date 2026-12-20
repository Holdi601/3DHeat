/**
 * The marking bar over the view, on every tab but the Tactics board's (which
 * has the same tools in its own bar, at the same keys): Pin, the five Draw
 * shapes, Measure and Erase, the colour and the width, undo and redo, and
 * whether marks show all the time or only around their moment
 * (docs/marking-tools.md). Opened by the quick bar's pen or any marking key;
 * re-renders only when what it shows changes.
 */

import { t, useLang } from '../../i18n';
import { eraseMine, MARK_COLORS, MARK_SHAPES, MARK_WIDTHS, useMarks, type MarkShape, type MarkTool } from '../../session/marks';
import { useRaceStore } from '../../state/raceStore';
import { Icon, type IconName } from '../shell/Icon';
import { confirmDialog } from '../shell/kit';
import { keyText } from '../shell/shortcuts';
import { dropDraft } from './MarksOverlay';
import './marks.css';

const SHAPE_ICON: Record<MarkShape, IconName> = { pen: 'draw', highlight: 'highlight', circle: 'circle', line: 'line', arrow: 'arrow' };

const css = (c: [number, number, number]) => `rgb(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)})`;

function ToolButton({ icon, label, keys, on, onClick, disabled }: { icon: IconName; label: string; keys?: string; on: boolean; onClick: () => void; disabled?: boolean }) {
  const tip = keys ? `${label} (${keys})` : label;
  return (
    <button type="button" className={`quick-btn${on ? ' on' : ''}`} aria-label={label} aria-pressed={on} data-tip={tip} onClick={onClick} disabled={disabled}>
      <Icon name={icon} size={16} />
    </button>
  );
}

export function MarkBar() {
  useLang();
  const tab = useRaceStore((s) => s.tab);
  const bar = useMarks((s) => s.bar);
  const tool = useMarks((s) => s.tool);
  const shape = useMarks((s) => s.shape);
  const color = useMarks((s) => s.color);
  const width = useMarks((s) => s.width);
  const nearTime = useMarks((s) => s.nearTime);
  const visible = useMarks((s) => s.visible);
  const canUndo = useMarks((s) => s.past.length > 0);
  const canRedo = useMarks((s) => s.future.length > 0);
  if (tab === 'plan' || tab === 'globe' || (!bar && tool === 'off')) return null;
  const m = useMarks.getState;
  const pick = (x: MarkTool) => m().setTool(tool === x ? 'off' : x);
  const pickShape = (s: MarkShape) => {
    dropDraft();
    m().setShape(s);
    m().setTool('draw');
  };
  const hint = tool === 'off' ? t('marks.hint.off') : tool === 'draw' ? t(`marks.hint.${shape === 'pen' || shape === 'highlight' ? 'drag' : 'shape'}`) : t(`marks.hint.${tool}`);
  return (
    <div className="mark-bar" role="toolbar" aria-label={t('marks.title')}>
      <div className="mark-bar-row">
        <ToolButton icon="pin" label={t('marks.tool.pin')} keys={keyText('markPin')} on={tool === 'pin'} onClick={() => pick('pin')} />
        {MARK_SHAPES.map((s) => (
          <ToolButton key={s} icon={SHAPE_ICON[s]} label={t(`marks.shape.${s}`)} keys={keyText('markDraw')} on={tool === 'draw' && shape === s} onClick={() => (tool === 'draw' && shape === s ? m().setTool('off') : pickShape(s))} />
        ))}
        <ToolButton icon="ruler" label={t('marks.tool.measure')} keys={keyText('markMeasure')} on={tool === 'measure'} onClick={() => pick('measure')} />
        <ToolButton icon="erase" label={t('marks.tool.erase')} keys={keyText('markErase')} on={tool === 'erase'} onClick={() => pick('erase')} />
        <span className="quick-sep" />
        <span className="mark-swatches" role="radiogroup" aria-label={t('marks.color')}>
          {MARK_COLORS.map((c) => (
            <button
              key={c.join()}
              type="button"
              role="radio"
              aria-checked={c.join() === color.join()}
              aria-label={t('marks.color')}
              className={`mark-swatch${c.join() === color.join() ? ' on' : ''}`}
              style={{ background: css(c) }}
              onClick={() => m().setColor(c)}
            />
          ))}
        </span>
        <span className="mark-widths" role="radiogroup" aria-label={t('marks.width')}>
          {MARK_WIDTHS.map((w) => (
            <button key={w} type="button" role="radio" aria-checked={w === width} aria-label={`${t('marks.width')} ${w}`} data-tip={`${t('marks.width')} ${w}`} className={`mark-width${w === width ? ' on' : ''}`} onClick={() => m().setWidth(w)}>
              <span style={{ height: w, background: css(color) }} />
            </button>
          ))}
        </span>
        <span className="quick-sep" />
        <ToolButton icon="undo" label={t('shell.key.undo')} keys={keyText('markUndo')} on={false} onClick={() => m().undo()} disabled={!canUndo} />
        <ToolButton icon="redo" label={t('shell.key.redo')} keys={keyText('markRedo')} on={false} onClick={() => m().redo()} disabled={!canRedo} />
        <ToolButton icon="clock" label={t('marks.nearTime')} on={nearTime} onClick={() => m().setNearTime(!nearTime)} />
        <ToolButton icon="eye" label={t('session.marks.show')} on={visible} onClick={() => m().setVisible(!visible)} />
        <ToolButton icon="trash" label={t('session.marks.eraseMine')} on={false} onClick={async () => (await confirmDialog(t('marks.eraseMineConfirm'), t('session.marks.eraseMine'))) && eraseMine()} />
        <ToolButton icon="close" label={t('marks.close')} keys="Esc" on={false} onClick={() => m().setBar(false)} />
      </div>
      <p className="mark-bar-hint" aria-live="polite">
        {hint}
      </p>
    </div>
  );
}
