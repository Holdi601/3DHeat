/**
 * Auto-exposure for the heat ramp.
 *
 * The saturation point decides which accumulated density maps to the top of the
 * colour ramp, and getting it wrong is the difference between a heatmap and a
 * blank screen. It cannot be derived reliably: the analytic estimate has to assume
 * a peak-to-mean ratio, and telemetry clusters so hard — a spawn, a chokepoint, a
 * doorway — that the true ratio varies by an order of magnitude between datasets
 * and between camera angles on the same dataset.
 *
 * So it is measured from the field the shader actually produced. This is the same
 * job a camera's meter does, and it has the same failure mode: metering on the
 * whole frame under-exposes a subject against a dark background. A heat field is
 * mostly empty, so the empty part is excluded and the exposure is set from the
 * distribution of what is actually lit.
 */

export interface ExposureResult {
  /** Saturation point to use, or null when there was nothing to meter. */
  saturation: number | null;
  /** Fraction of sampled pixels carrying any heat, 0..1. */
  coverage: number;
  /** The percentile the exposure was set from. */
  reference: number;
  /** Samples that carried heat. */
  lit: number;
}

export interface ExposureOptions {
  /**
   * Percentile of the *lit* pixels to place near the top of the ramp.
   *
   * Not the maximum: the maximum of a stochastic field is itself noisy and a
   * single freak pixel would darken the entire image. High enough that genuine
   * hotspots still reach the top of the ramp.
   */
  percentile?: number;
  /** Where on the ramp the reference percentile should land. */
  target?: number;
  /** Values at or below this count as empty rather than faintly lit. */
  epsilon?: number;
  /**
   * Values below this share of the reference are too faint to see and are left out of the percentile. A sprite's tail
   * lights pixels nobody sees: a small dense battle in a wide view was a fiftieth of what was "lit", so all of it
   * lay past the percentile, one white blob (War Thunder, 2026-12-21).
   */
  visible?: number;
  /**
   * The most leaving the faint out may raise the reference, a factor. Heat gathered in a few spots far hotter than the
   * paths between them (a CS2 match) kept raising it until only the spots were left.
   */
  visibleMost?: number;
}

export const DEFAULT_EXPOSURE: Required<ExposureOptions> = {
  percentile: 0.98,
  // Just below the top, so the ramp's final band is reserved for the real peaks
  // rather than being where most of the data already sits.
  target: 0.85,
  epsilon: 1e-4,
  visible: 0.02,
  visibleMost: 2,
};

/**
 * The bars' exposure: the top of the scale at the tallest bar, so a bar's height (and its colour, on the same
 * scale) is its heat over the tallest's. The meter holds every bar's mean over its footprint, the whole grid
 * whatever the view (so the follower finds nothing to change as the camera moves), each a mean of an exact field
 * rather than a noisy pixel. The 98th percentile the picture is exposed from left any hot place smaller than a
 * fiftieth of the bars - a spawn, a chokepoint - standing as tall as the ordinary ones round it (2026-12-06).
 */
export const BARS_EXPOSURE: Required<ExposureOptions> = {
  percentile: 1,
  target: 1,
  epsilon: 1e-4,
  visible: 0,
  visibleMost: 1,
};

/** A new bars reading this near the scale's top (a factor) leaves it: see `ExposureFollower.propose`. */
export const BARS_DEAD_BAND = 1.02;

/**
 * `src` cut to `max` samples at most, each the largest of its stretch: the bars' meter, whose top is the tallest
 * bar. Every n-th sample alone left the tallest out on a grid of more bars than samples, and the bars past the
 * scale's top stood equally tall.
 */
export function peaksOf(src: ArrayLike<number>, max: number, width = src.length, pitch = width): Float32Array {
  const rows = Math.ceil(src.length / pitch);
  const texels = width * rows;
  const stride = Math.max(1, Math.ceil(texels / Math.max(1, max)));
  const out = new Float32Array(Math.ceil(texels / stride));
  let at = 0;
  let left = stride;
  let peak = 0;
  for (let y = 0; y < rows; y++) {
    for (let i = y * pitch, end = Math.min(i + width, src.length); i < end; i++) {
      const v = Math.abs(src[i]);
      if (v > peak && v < Infinity) peak = v;
      if (--left === 0) {
        out[at++] = peak;
        peak = 0;
        left = stride;
      }
    }
  }
  if (at < out.length) out[at] = peak;
  return out;
}

/**
 * Choose a saturation point from a sample of the accumulated field.
 *
 * `samples` are magnitudes; sign does not matter, since the difference mode's two
 * ramps are scaled by the same point.
 */
export function autoExposure(
  samples: Float32Array | null,
  opts: ExposureOptions = {},
): ExposureResult {
  const { percentile, target, epsilon, visible, visibleMost } = { ...DEFAULT_EXPOSURE, ...opts };
  if (!samples || samples.length === 0) {
    return { saturation: null, coverage: 0, reference: 0, lit: 0 };
  }

  // Copy only the lit values, then sort those. Sorting the whole field would be
  // dominated by the empty majority and is needless work at these sizes.
  const lit: number[] = [];
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    if (Number.isFinite(v) && v > epsilon) lit.push(v);
  }
  const coverage = lit.length / samples.length;
  if (lit.length === 0) {
    return { saturation: null, coverage: 0, reference: 0, lit: 0 };
  }

  lit.sort((a, b) => a - b);
  // The percentile of what is seen on the scale it gives: a higher reference hides more of the faint, which moves it up
  // again, until nothing changes (it only ever rises, a few steps on real fields).
  let from = 0;
  let reference = 0;
  let most = Infinity;
  for (let k = 0; k < 32; k++) {
    const r = Math.min(most, lit[Math.min(lit.length - 1, Math.max(0, from + Math.floor(percentile * (lit.length - from))))]);
    if (k === 0) most = r * Math.max(1, visibleMost);
    if (!(r > reference)) break;
    reference = r;
    while (from < lit.length && lit[from] < visible * reference) from++;
  }
  if (!(reference > 0)) {
    return { saturation: null, coverage, reference: 0, lit: lit.length };
  }

  return {
    saturation: clamp(reference / Math.max(0.05, target), 1e-3, 1e9),
    coverage,
    reference,
    lit: lit.length,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
