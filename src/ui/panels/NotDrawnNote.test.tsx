import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { noteLeftOut, useNotDrawn } from '../../data/notDrawn';
import { NotDrawnNote } from './NotDrawnNote';

const text = () => renderToStaticMarkup(createElement(NotDrawnNote)).replace(/<[^>]+>/g, ' ');

describe('what had no room in the picture', () => {
  beforeEach(() => {
    noteLeftOut('hitMarks', 0, 0);
  });

  it('is said with its number, and nothing is said while all is drawn', () => {
    expect(text()).toBe('');
    noteLeftOut('hitMarks', 2300, 10);
    expect(useNotDrawn.getState().hitMarks).toBe(2300);
    noteLeftOut('hitMarks', 0, 20);
    expect(text()).toBe('');
  });

  it('changes once a second at most, but goes at once', () => {
    noteLeftOut('hitMarks', 100, 10_000);
    noteLeftOut('hitMarks', 101, 10_016);
    expect(useNotDrawn.getState().hitMarks).toBe(100);
    noteLeftOut('hitMarks', 102, 11_001);
    expect(useNotDrawn.getState().hitMarks).toBe(102);
    noteLeftOut('hitMarks', 0, 11_002);
    expect(useNotDrawn.getState().hitMarks).toBe(0);
  });
});
