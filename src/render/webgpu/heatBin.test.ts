import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cardRoomBeside } from '../../data/memory';
import { BIN_LIST_ROWS, BIN_MAX_BYTES, LIST_HEAD, binWgsl, listHeatWgsl, listMaxRows, listRounds, listRowsFor } from './heatBin';
import { HEAT_WGSL } from './shaders';

/**
 * The bin and list shaders are cut from the splat's own text, so that what a
 * row adds is the same code in both paths. A change to the splat that moves
 * one of the anchors throws at load and the heat quietly stays on the splat;
 * this is where it shows instead.
 */
describe('heat binning shaders', () => {
  it('derive from the splat shader', () => {
    expect(() => binWgsl()).not.toThrow();
    expect(() => listHeatWgsl()).not.toThrow();
  });

  it('keep every per-row rule of the splat', () => {
    const bin = binWgsl();
    // Up to where the sprite is placed, the bin pass is the splat's vertex stage.
    const head = HEAT_WGSL.slice(HEAT_WGSL.indexOf('  let blockShift = u.rowCfg.z;'), HEAT_WGSL.indexOf('  var clip = u.viewProj * vec4<f32>(p - u.camCull.xyz, 1.0);'));
    const kept = head.split('\n').filter((l) => l.trim() && !l.includes('dirs[row'));
    for (const line of kept) expect(bin).toContain(line);
    expect(bin).toContain('fn csBin');
    expect(bin).not.toContain('@vertex');
    expect(bin).not.toContain('dirs[row');
  });

  it('fold a pre-summed cell from the sums, gathered or not, never as a sparse row', () => {
    // Drawn as sparse rows, the desktop app's summed cells cost the fold up to 8 kernel taps
    // a cell: at 100M rows the fold went from 2.8 to 8.7 ms while the bin fell from 10.4 to 1.2.
    const bin = binWgsl();
    expect(bin).toContain('rank = atomicAdd(&wgCount[at], select(1u, bp.sparse.z + 1u, u.binCfg.x > 0.5));');
    expect(bin).toContain('select(1u, bp.sparse.z + 1u, abs(w) > 65000.0 || u.binCfg.x > 0.5)');
    expect(HEAT_WGSL).toMatch(/dirCfg2 +: vec4<f32>,\n(?: +\/\/.*\n)* +binCfg +: vec4<f32>,\n(?: +\/\/.*\n)* +cutHi +: vec4<f32>,\n +cutSlab +: vec4<f32>,\n\};/);
  });

  it('read the listed rows instead of the block starts', () => {
    const list = listHeatWgsl();
    expect(list).toMatch(/let row = blockStarts\[\d+u \+ u\.filterModes\.y \+ sprite\];/);
    expect(list).toContain('fn fsHeat');
  });
});

describe('heat bin list', () => {
  const M = 1024 * 1024;
  // This PC's card (RTX 5080, DX12): 2 GB a binding (the device asks the adapter's limits).
  const big = listMaxRows({ maxStorageBufferBindingSize: 2_147_483_644, maxBufferSize: 2 ** 40 });
  // WebGPU's guaranteed minimum: 128 MiB a binding, 256 MiB a buffer.
  const small = listMaxRows({ maxStorageBufferBindingSize: 128 * M, maxBufferSize: 256 * M });

  it('is sized from the card, not a fixed number of rows', () => {
    expect(big).toBe(Math.floor(2_147_483_644 / 4) - LIST_HEAD);
    expect(small).toBe(32 * M - LIST_HEAD);
    expect(listRowsFor([100], big)).toBe(BIN_LIST_ROWS);
  });

  it('has room for every row of the plan: 17 real matches in one round', () => {
    // 6.8M rows used to overflow a list of 4.2M.
    const slots = Array.from({ length: 17 }, () => 400_000);
    const rows = listRowsFor(slots, big);
    expect(rows).toBe(6_800_000);
    const { bases, rounds } = listRounds(slots, rows);
    expect(rounds).toHaveLength(1);
    slots.forEach((n, i) => expect(bases[i] + n).toBeLessThanOrEqual(rows));
  });

  it('draws 200M rows in one round on a big card, in rounds on a small one', () => {
    const slots = Array.from({ length: 200 }, () => M);
    const onBig = listRounds(slots, listRowsFor(slots, big));
    expect(onBig.rounds).toHaveLength(1);
    const rows = listRowsFor(slots, small);
    expect(rows).toBe(small);
    const { bases, rounds } = listRounds(slots, rows);
    expect(rounds.length).toBe(7);
    expect(rounds.flat()).toEqual(slots.map((_, i) => i));
    for (const round of rounds) {
      let used = 0;
      for (const i of round) {
        expect(bases[i]).toBe(used);
        used += slots[i];
      }
      expect(used).toBeLessThanOrEqual(rows);
    }
  });
});

describe('the binning grid\'s room', () => {
  const GB = 1024 ** 3;
  it('a browser keeps 768 MiB', () => {
    expect(BIN_MAX_BYTES).toBe(768 * 1024 * 1024);
  });

  it('the app\'s viewport bins by the room the card\'s account leaves the heat, not 768 MiB', () => {
    const rs = readFileSync(join(__dirname, '../../../native/crates/viewport/src/renderer.rs'), 'utf8');
    // Both places that decide (points and lines) go through `bin_fits` with the heat's room.
    expect(rs.match(/self\.bin_fits\(&f\)/g)?.length).toBe(2);
    expect(rs).toMatch(/bin_fits\(cells, bin_cell_bytes\(f\), self\.heat_room\(/);
    // The fixed cap only where no budget came (`None`), never beside a room.
    expect(rs).not.toMatch(/\(BIN_MAX_BYTES as f64\)\.min\(/);
  });

  it('the heat\'s buffers are counted on the account, so the other parts\' rooms see them', () => {
    const app = readFileSync(join(__dirname, '../../App.tsx'), 'utf8');
    expect(app).toMatch(/gpuRows: \(engine\?\.live\.gpuBytes \?\? 0\) \+ \(engine\?\.live\.heatBytes \?\? 0\)/);
    // A 16 GB card, the rows 6 GB, 1.5 GB of binning grid: the textures' room is that much less.
    const host = { totalBytes: 64 * GB, freeBytes: 32 * GB, cpus: 16, platform: 'win32', vramBytes: 16 * GB, vramSource: 't', vramBudgetBytes: 15 * GB };
    const without = cardRoomBeside(host, { gpuRows: 6 * GB, gpuOther: GB, ram: 0 }, 0)!;
    const withBins = cardRoomBeside(host, { gpuRows: 7.5 * GB, gpuOther: GB, ram: 0 }, 0)!;
    expect(without - withBins).toBeCloseTo(1.5 * GB, -6);
  });
});
