import { useRef, useState } from 'react';
import { t } from '../../i18n';
import { SITE_OWNER } from '../../render/objectives';
import { useObjectivesStore } from '../../state/objectivesStore';
import { useStore } from '../../state/store';
import { Section } from '../controls';
import { openPage } from '../docks/pages';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { flyTo } from '../replay/replayView';
import { useShell } from '../shell/shellStore';
import { nowKey, objectivesNow, type ObjectiveNow } from './objectiveStates';
import { useObjectivesHeld } from './ObjectivesPanel';

/** How often the list looks at the objectives, ms: a capture's share moves slowly. */
const LOOK_MS = 250;

const css = (rgb: readonly number[]) => `rgb(${rgb.map((v) => Math.round(Math.min(1, v) * 255)).join(',')})`;

/**
 * Players › Objectives (DELTA4.md): each zone and site with its state at the playhead, who holds it, a capture under
 * way, the site being played; a click flies there. Read from what the view draws, so it is drawn again only when a
 * state changes, never each frame.
 */
export function ObjectivesNow() {
  const engine = useEngine();
  const docks = useShell((s) => s.layout === 'docks');
  const held = useObjectivesHeld();
  const on = useObjectivesStore((s) => s.on);
  const [list, setList] = useState<ObjectiveNow[]>([]);
  const last = useRef({ at: 0, key: '' });
  useAnimationFrame(
    () => {
      const now = performance.now();
      if (!engine || now - last.current.at < LOOK_MS) return;
      last.current.at = now;
      const next = objectivesNow(engine.objectiveDraw.labels, SITE_OWNER);
      const key = nowKey(next);
      if (key !== last.current.key) {
        last.current.key = key;
        setList(next);
      }
    },
    docks && held && on,
  );
  if (!docks || !held) return null;
  const fly = (o: ObjectiveNow) => {
    const d = useStore.getState().dataset;
    if (engine && d) flyTo(engine, d, o, 220);
  };
  return (
    <Section title={t('docks.objectivesNow.title')} right={<span className="count">{list.length || ''}</span>}>
      {!on ? (
        <div className="hint">{t('docks.objectivesNow.off')}</div>
      ) : list.length === 0 ? (
        <div className="hint">{t('docks.objectivesNow.none')}</div>
      ) : (
        <ul className="obj-now" data-testid="objectives-now">
          {list.map((o) => (
            <li key={`${o.kind}${o.name}`}>
              <button type="button" className="ghost" title={t('docks.objectivesNow.flyTitle')} data-usage="objectives:fly" onClick={() => fly(o)}>
                <i style={{ background: css(o.rgb) }} />
                <b>{o.name}</b>
                <span>{o.state === 'capturing' ? t('docks.objectivesNow.capturing', { share: o.share }) : t(`docks.objectivesNow.${o.state}`)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="small link" data-usage="page:display" onClick={() => openPage('display')}>
        {t('docks.objectivesNow.howDrawn')}
      </button>
    </Section>
  );
}
