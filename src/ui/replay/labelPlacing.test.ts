import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { LabelCandidates, LabelGrid, claimDistance } from './ReplayOverlay';

describe('placing the units\' labels', () => {
  it('finds a label covering another through the grid, and forgets them all on clear', () => {
    const g = new LabelGrid();
    g.add({ x0: 100, y0: 100, x1: 200, y1: 130, person: 1 });
    // Across a cell edge (cells of 128 px).
    g.add({ x0: 250, y0: 120, x1: 300, y1: 140, person: 2 });
    expect(g.covers(150, 120, 180, 150)).toBe(true);
    expect(g.covers(201, 100, 249, 130)).toBe(false);
    expect(g.covers(280, 135, 400, 160)).toBe(true);
    // Touching edges do not cover.
    expect(g.covers(200, 100, 250, 130)).toBe(false);
    g.clear();
    expect(g.covers(150, 120, 180, 150)).toBe(false);
    expect(g.covers(280, 135, 400, 160)).toBe(false);
  });

  it('orders candidates by rank, then nearest first', () => {
    const c = new LabelCandidates().ensure(5);
    const set = (i: number, rank: number, dist: number) => {
      c.rank[i] = rank;
      c.dist[i] = dist;
    };
    set(0, 3, 50);
    set(1, 0, 900);
    set(2, 3, 10);
    set(3, 2, 5);
    set(4, 7, 1);
    expect([...c.order(5)]).toEqual([1, 3, 2, 0, 4]);
  });

  it('a label drawn last frame keeps its room against a unit a little nearer, not against one much nearer', () => {
    // Where the GPU places the figures, a unit's place worked out afresh moves it a little: without this the labels
    // drawn changed hands every few frames (31 looks made a frame against 8, capacity benchmark 2026-12-14).
    const c = new LabelCandidates().ensure(3);
    c.rank.fill(3);
    c.dist[0] = claimDistance(100, false);
    c.dist[1] = claimDistance(110, true);
    expect([...c.order(2)]).toEqual([1, 0]);
    c.dist[0] = claimDistance(80, false);
    expect([...c.order(2)]).toEqual([0, 1]);
    // Never ahead of a unit in question.
    c.rank[2] = 2;
    c.dist[2] = claimDistance(5000, false);
    expect(c.order(3)[0]).toBe(2);
  });

  it('keeps its columns from frame to frame, growing only past their room', () => {
    const c = new LabelCandidates().ensure(3000);
    const track = c.track;
    c.ensure(2500);
    expect(c.track).toBe(track);
    c.ensure(3001);
    expect(c.track).not.toBe(track);
    expect(c.track.length).toBeGreaterThanOrEqual(3001);
  });

  it('asks the engine for every unit\'s place where the GPU places the figures, and places drawn labels exactly', () => {
    // Without these, no unit of an overlay of 1,000 figures or more (placed by the GPU) had a label (2026-12-13).
    const src = readFileSync(new URL('./ReplayOverlay.tsx', import.meta.url), 'utf8');
    expect(src).toMatch(/if \(showLabels\) engine\.askAllTracks\(\);/);
    expect(src).toMatch(/engine\.labelPlaced\(tr\.person\);/);
    const map = readFileSync(new URL('./TacticalMap.tsx', import.meta.url), 'utf8');
    expect(map).toMatch(/engine\.askAllTracks\(\);/);
  });

  it('draws the units a paused replay asks for, and the tracks once they are built', () => {
    // A DCS mission (4,449 units, placed by the GPU) opened paused or seeked while paused: nothing drew the frame
    // after the tracks were built, and one unit in eight had a label, until the camera moved (2026-12-21).
    const src = readFileSync(new URL('../../render/engine.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/if \(this\.gpuTracksParams && !this\.allTracks\.settled\) this\.invalidate\(1\);/);
    expect(src).toMatch(/if \(gpuAsked && \(gpuAsked !== this\.gpuTracksParams\?\.store \|\|.*!this\.allTracks\.settled\)\)\) compositeOnly = false;/);
  });
});
