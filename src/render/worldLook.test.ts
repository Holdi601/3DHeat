import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { withWorldLook, worldLookOf } from './worldHeat';
import type { FrameParams } from './types';

/**
 * A field is drawn with the look it was folded for until the next one is shown (user test 2026-12-12, H4: the cloud
 * went haywire on a click on Difference - the old field drawn in the difference's colours while the new one built).
 */
describe('the field shown keeps the look it was folded for', () => {
  const frame = (mode: FrameParams['mode'], o: { signed?: boolean; teams?: boolean; rate?: boolean; gain?: number } = {}) =>
    ({
      mode,
      heatGain: o.gain ?? 1,
      heat: { signed: !!o.signed, teamColors: !!o.teams, rate: o.rate ? { overall: 0.5, prior: 1, minSamples: 2, span: 1 } : null, saturation: 3 },
    }) as unknown as Pick<FrameParams, 'mode' | 'heat' | 'heatGain'>;

  it('reads the frame: the difference is signed, the teams and the rate map as set', () => {
    expect(worldLookOf(frame('heat-difference'))).toEqual({ signed: true, teams: false, rate: false, gain: 1 });
    expect(worldLookOf(frame('heat-simple', { teams: true, rate: true, gain: 8 }))).toEqual({ signed: false, teams: true, rate: true, gain: 8 });
  });

  it('leaves the frame alone when the look is the same, or there is no field yet', () => {
    const f = frame('heat-simple', { gain: 4 });
    expect(withWorldLook(f, worldLookOf(f))).toBe(f);
    expect(withWorldLook(f, null)).toBe(f);
  });

  it('draws a plain field as plain heat after a switch to Difference, until the signed one is shown', () => {
    const plain = worldLookOf(frame('heat-simple', { gain: 4 }));
    const now = frame('heat-difference', { gain: 2 });
    const drawn = withWorldLook(now, plain);
    expect(worldLookOf(drawn)).toEqual(plain);
    // Only the look changes: the scale stays the frame's.
    expect(drawn.heat.saturation).toBe(3);
    expect(now.mode).toBe('heat-difference');
  });

  it('draws a signed field signed, and a team field in team colours, after a switch away', () => {
    const signed = worldLookOf(frame('heat-difference'));
    expect(worldLookOf(withWorldLook(frame('heat-simple'), signed)).signed).toBe(true);
    const teams = worldLookOf(frame('heat-simple', { teams: true }));
    expect(worldLookOf(withWorldLook(frame('heat-simple'), teams)).teams).toBe(true);
    expect(worldLookOf(withWorldLook(frame('heat-simple', { teams: true }), worldLookOf(frame('heat-simple')))).teams).toBe(false);
  });

  it('drops the rate map over a field of plain sums', () => {
    const plain = worldLookOf(frame('heat-simple'));
    expect(withWorldLook(frame('heat-simple', { rate: true }), plain).heat.rate).toBeNull();
  });

  const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

  it('every renderer folds with the look of the publish and draws with the look of the field shown', () => {
    const gpu = read('./webgpu/renderer.ts');
    expect(gpu).toContain('world.publish(wh, worldLookOf(params))');
    expect(gpu).toContain('params = withWorldLook(params, world.frontLook)');
    expect(gpu).toContain('withWorldLook(params, this.world.frontLook) : params');
    expect(read('./webgpu/worldHeat.ts')).toContain('look: job.look');
    const gl = read('./webgl2/renderer.ts');
    expect(gl).toContain('world.publish(wh, worldLookOf(params))');
    expect(gl).toContain('params = withWorldLook(params, world.frontLook)');
    expect(gl).toContain('withWorldLook(params, this.world.frontLook) : params');
    const native = read('../../native/crates/viewport/src/renderer/world_heat.rs');
    expect(native).toContain('look: job.look');
    expect(native).toContain('publish(&self.device, p.seq, Look::of(p))');
    expect(native).toContain('v[30] = if look.signed');
    expect(native).toContain('v[22] = if folded.signed');
    expect(read('../../native/crates/viewport/src/renderer.rs')).toContain('self.world_heat.look(p)');
  });
});
