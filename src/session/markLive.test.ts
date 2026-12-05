import { beforeEach, describe, expect, it } from 'vitest';
import { clearLiveLines, drawingLine, liveLines, markLiveTick, receiveMarkLive, useLiveLines } from './markLive';

const pts = (n: number) => Array.from({ length: n }, (_, i) => ({ x: i, y: 0, z: i / 2 }));

describe('a line watched while it is drawn', () => {
  beforeEach(() => clearLiveLines());

  it('grows on the others’ screens and gives way to the finished line', () => {
    const sent: string[] = [];
    const send = (j: string) => sent.push(j);
    drawingLine(pts(3), [1, 0.5, 0]);
    markLiveTick(1000, send);
    // Too soon for the next frame; then one with the line grown.
    drawingLine(pts(5), [1, 0.5, 0]);
    markLiveTick(1100, send);
    markLiveTick(1250, send);
    expect(sent).toHaveLength(2);
    for (const j of sent) expect(receiveMarkLive(7, j, 1300)).toBe(true);
    expect(liveLines(() => false, 1300)[0].points).toHaveLength(5);
    // Let go: its end names the line; the preview stays until the document has that line.
    drawingLine(null, [1, 0.5, 0], 's1');
    markLiveTick(1400, send);
    expect(receiveMarkLive(7, sent[2], 1400)).toBe(true);
    expect(liveLines((id) => id === 'nope', 1500)).toHaveLength(1);
    expect(liveLines((id) => id === 's1', 1500)).toHaveLength(0);
    expect(useLiveLines.getState().lines.size).toBe(0);
  });

  it('a long line is thinned for the preview, a line held still is sent again, a quiet one dropped', () => {
    const sent: string[] = [];
    drawingLine(pts(1000), [0, 1, 0]);
    markLiveTick(0, (j) => sent.push(j));
    markLiveTick(500, (j) => sent.push(j));
    markLiveTick(1500, (j) => sent.push(j));
    expect(sent).toHaveLength(2);
    receiveMarkLive(3, sent[0], 0);
    const l = liveLines(() => false, 100)[0];
    expect(l.points.length).toBeLessThanOrEqual(150);
    expect(l.points.at(-1)).toEqual({ x: 999, y: 0, z: 499.5 });
    expect(liveLines(() => false, 10_000)).toHaveLength(0);
  });

  it('takes nothing else and nothing malformed', () => {
    expect(receiveMarkLive(1, '{"k":"live","b":null}')).toBe(false);
    expect(receiveMarkLive(1, '{"k":"mdraw","c":[1,1],"p":[1,2,3,4,5,6]}')).toBe(true);
    expect(receiveMarkLive(1, '{"k":"mdraw","c":[1,1,1],"p":[1,2,"x",4,5,6]}')).toBe(true);
    expect(useLiveLines.getState().lines.size).toBe(0);
  });
});
