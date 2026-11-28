import { describe, expect, it } from 'vitest';
import { collectLabels, labelsFrom, labelsMessage, parseLabels, type WorldLabel } from './videoLabels';

const one: WorldLabel = { p: [1, 2, 3], t: 'A', g: 'objective-labels', k: 'objective-label zone', dy: -12, tf: 'translate(-50%, -50%)', st: { '--c': 'rgb(255,0,0)' } };

describe('video labels', () => {
  it('round-trips through the stream', () => {
    const got = parseLabels(labelsMessage([one, { p: [0, 0, 0], q: [1, 1, 1], t: '', g: '', k: '', st: { stroke: '#ffb347', dash: '2 4' } }]));
    expect(got).toHaveLength(2);
    expect(got![0]).toMatchObject({ p: [1, 2, 3], t: 'A', g: 'objective-labels', k: 'objective-label zone', dy: -12, st: { '--c': 'rgb(255,0,0)' } });
    expect(got![1].q).toEqual([1, 1, 1]);
  });

  it('keeps what a page must not take: no markup classes, no url() styles, no bad numbers', () => {
    const msg = JSON.stringify({
      labels: [
        { p: [1, 2, 3], t: '<b>x</b>', g: 'a"><img', k: 'b onload=1', st: { background: 'url(http://x)', color: 'red', 'x;y': '1' } },
        { p: [1, 'a', 3], t: 'bad' },
        { p: [1, 2, Infinity], t: 'bad' },
      ],
    });
    const got = parseLabels(msg)!;
    expect(got).toHaveLength(1);
    // The words go in as text, never as markup; class names lose all but word characters.
    expect(got[0].t).toBe('<b>x</b>');
    expect(got[0].g).toBe('aimg');
    expect(got[0].k).toBe('b onload1');
    expect(got[0].st).toEqual({ color: 'red' });
    expect(parseLabels('{"other":1}')).toBeNull();
    expect(parseLabels('not json')).toBeNull();
  });

  it('keeps one message within its size', () => {
    const many = Array.from({ length: 2000 }, (_, i) => ({ ...one, t: `label ${i} `.repeat(10) }));
    const msg = labelsMessage(many);
    expect(msg.length).toBeLessThanOrEqual(60 * 1024);
    expect(parseLabels(msg)!.length).toBeGreaterThan(50);
  });

  it('collects nothing unless the host page asked for labels', () => {
    labelsFrom('objectives', [one]);
    expect(collectLabels()).toHaveLength(0);
  });

  it('takes pictures and screen places only of the safe kind', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    const got = parseLabels(
      JSON.stringify({
        labels: [
          { p: [0, 0, 0], s: [0.5, 0.25], t: '', g: 'cockpit-hud', k: '', img: png, sz: [1, 1], hc: true },
          { p: [0, 0, 0], s: [0.5, 'x'], t: 'x', g: 'a', k: 'b', img: 'javascript:alert(1)', sz: [1, 1] },
          { p: [0, 0, 0], t: 'svg', g: 'a', k: 'b', img: 'data:image/svg+xml;base64,PHN2Zz4=' },
        ],
      }),
    )!;
    expect(got[0]).toMatchObject({ s: [0.5, 0.25], img: png, sz: [1, 1], hc: true });
    expect(got[1].s).toBeUndefined();
    expect(got[1].img).toBeUndefined();
    expect(got[2].img).toBeUndefined();
  });
});
