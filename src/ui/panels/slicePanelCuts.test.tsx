import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '../../state/store';
import { t } from '../../i18n';
import { rememberSection, sectionId } from '../shell/sections';
import { SlicePanel } from './SlicePanel';

/** A side cut or a box made in the new layout goes on cutting in the classic one: the panel there must name it. */
describe('the classic slice panel and the cuts of the new layout', () => {
  // A server render draws a store's first state.
  const first = useStore.getInitialState();
  const { slice, level } = first;
  afterEach(() => void Object.assign(first, { slice, level }));
  rememberSection(sectionId(t('heat.slicePanel.title')), true);
  const drawn = (s: Partial<typeof slice>) => {
    const bounds = { minX: 0, minY: 0, minZ: 0, maxX: 9, maxY: 9, maxZ: 9 };
    Object.assign(first, { slice: { ...slice, ...s }, level: { kind: 'model', bounds } });
    return renderToStaticMarkup(<SlicePanel />);
  };
  const boxes = (html: string) => html.split('type="checkbox"').length - 1;

  it('has a tick to take each away, and none where there is no such cut', () => {
    const none = boxes(drawn({}));
    expect(none).toBeGreaterThan(0);
    expect(boxes(drawn({ side: { x: 1, z: 0, from: 3 } }))).toBe(none + 1);
    expect(boxes(drawn({ side: { x: 1, z: 0, from: 3 }, box: { minX: 1, maxX: 2, minZ: 1, maxZ: 2 } }))).toBe(none + 2);
    // And its head says so, where it said off.
    expect(drawn({ side: { x: 1, z: 0, from: 3 } }).split('Side cut')).toHaveLength(3);
  });
});
