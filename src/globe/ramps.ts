/**
 * The World map's colour scales, one list for the shaders and the legend.
 * Each goes steadily from dark to light, so "more" reads without knowing the
 * colours, also in greyscale and with a colour vision deficiency.
 */

export type RampId = 'sand' | 'heat' | 'sea' | 'ice' | 'traffic';

export type Rgb = readonly [number, number, number];

const hex = (s: string): Rgb => [parseInt(s.slice(1, 3), 16) / 255, parseInt(s.slice(3, 5), 16) / 255, parseInt(s.slice(5, 7), 16) / 255];

/** Eight evenly spaced stops each. */
export const RAMPS: Record<RampId, Rgb[]> = {
  sand: ['#9c5129', '#c97838', '#df9450', '#eca968', '#f4bc7e', '#fad09a', '#fde3bb', '#fff5e0'].map(hex),
  heat: ['#5a1a6b', '#8a1f6e', '#b92a58', '#dd4539', '#f26d21', '#fb9a1f', '#fcc945', '#fff3b0'].map(hex),
  sea: ['#1c4f8c', '#1f6d9c', '#238aa3', '#35a7a0', '#5cc295', '#93d987', '#cdec80', '#fbfbb0'].map(hex),
  ice: ['#3a3f9e', '#4a5fc0', '#5a80d6', '#6da1e4', '#8abfee', '#abd8f5', '#d0ecfa', '#f3fbff'].map(hex),
  traffic: ['#12275a', '#1b4a8f', '#1f74b1', '#2a9fae', '#6cc48a', '#a3ce6c', '#f5c866', '#ffe3c8'].map(hex),
};

export const RAMP_IDS: RampId[] = ['sand', 'heat', 'sea', 'ice'];

export function rampAt(id: RampId, t: number): Rgb {
  const r = RAMPS[id];
  const x = Math.max(0, Math.min(1, t)) * (r.length - 1);
  const i = Math.min(r.length - 2, Math.floor(x));
  const k = x - i;
  return [0, 1, 2].map((c) => r[i][c] + (r[i + 1][c] - r[i][c]) * k) as unknown as Rgb;
}

export const rampCss = (id: RampId) => `linear-gradient(90deg, ${RAMPS[id].map((c) => `rgb(${c.map((v) => Math.round(v * 255)).join(' ')})`).join(', ')})`;

export const RAMP_GLSL = `
uniform vec3 uRamp[8];
vec3 ramp(float t) {
  float x = clamp(t, 0.0, 1.0) * 7.0;
  int i = int(min(floor(x), 6.0));
  return mix(uRamp[i], uRamp[i + 1], x - float(i));
}`;

export const rampUniform = (id: RampId) => new Float32Array(RAMPS[id].flatMap((c) => [...c]));
