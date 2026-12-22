/** The overlay built elsewhere than it should be, or with fewer columns, is said in plain words with its numbers. */
import { describe, expect, it } from 'vitest';
import { overlayNoteText } from './FigureOverlay';

describe('the figure overlay note', () => {
  it('names why the core did not build it, how many rows, and how big it would be with every column', () => {
    const s = overlayNoteText({ why: 'no memory', rows: 18_156_071, bytes: 4.2e9, slim: true, step: 1 });
    expect(s).toContain('no memory');
    expect(s).toMatch(/18[,.]?156[,.]?071 rows/);
    expect(s).toContain('4.2 GB');
  });

  it('says when only every few positions of each unit are kept, and that every shot and explosion stays', () => {
    const s = overlayNoteText({ why: 'no memory', rows: 18_156_071, bytes: 4.2e9, slim: true, step: 4 });
    expect(s).toContain('every 4th position');
    expect(s).toContain('explosion stays');
    expect(overlayNoteText({ why: 'no memory', rows: 10, bytes: 9e9, slim: true, step: 1 })).not.toContain('position');
  });

  it('says nothing of the core where it was built on the page from the start', () => {
    expect(overlayNoteText({ why: '', rows: 10, bytes: 9e9, slim: true, step: 1 })).not.toContain('core');
  });
});
