/**
 * What the globe draws from a vector tile beyond the flat backdrop's
 * features (src/world/backdrop.ts collect): the borders of countries and of
 * their states or provinces, and the names of continents, countries and
 * states. These are the "top-level geometry" of the country view: from space
 * a zoom-3 tile carries little else, and they stay as the camera comes down.
 *
 * Borders are ribbons whose width is a share of the tile's own pixels, so
 * they keep about the same width on screen whatever zoom is drawn.
 */

import type { Layer, WorldLabel } from '../world/backdrop';
import type { Rgb } from '../world/mesh';
import { clipLine } from '../world/mesh';
import { GEOM_LINE, type MvtLayer } from '../world/mvt';

export interface GlobeFeatures {
  borders: Array<{ line: number[]; half: number; colour: Rgb }>;
  names: Array<{ text: string; kind: WorldLabel['kind']; x: number; y: number }>;
}

const COUNTRY_BORDER: Rgb = [0.93, 0.9, 0.78];
const STATE_BORDER: Rgb = [0.72, 0.7, 0.64];

/** The map also names regions such as "Eurasia" as continents: only the usual seven are written. */
const CONTINENTS = new Set(['Africa', 'Antarctica', 'Asia', 'Europe', 'North America', 'South America', 'Oceania', 'Australia']);

const NAME_KIND: Record<string, WorldLabel['kind']> = {
  continent: 'continent',
  country: 'country',
  state: 'state',
  province: 'state',
};

/** A feature's name for the map: English where the map has it (country names), else in Latin script. */
function nameOf(props: Record<string, unknown>): string {
  return String(props['name:en'] ?? props['name:latin'] ?? props.name ?? '');
}

/**
 * Borders and names of one vector tile (z, x, y), in the layer's terrain
 * pixels, clipped to its first region (the tile being built).
 */
export function globeFeatures(layer: Layer, layers: Map<string, MvtLayer>, tile: { z: number; x: number; y: number }): GlobeFeatures {
  const out: GlobeFeatures = { borders: [], names: [] };
  const n = 2 ** tile.z;
  const span = layer.S / n;
  const tx0 = tile.x * span;
  const ty0 = tile.y * span;
  const [x0, y0, x1, y1] = layer.regions[0];
  const toPx = (l: MvtLayer, part: number[]) => {
    const k = span / l.extent;
    const o = new Array<number>(part.length);
    for (let i = 0; i < part.length; i += 2) {
      o[i] = tx0 + part[i] * k;
      o[i + 1] = ty0 + part[i + 1] * k;
    }
    return o;
  };
  // The tile's own pixels are 256 across it: a border about a pixel and a half wide at the zoom drawn.
  const px = (x1 - x0) / 256;
  const b = layers.get('boundary');
  if (b) {
    for (const f of b.features) {
      if (f.type !== GEOM_LINE) continue;
      const level = Number(f.props.admin_level ?? 99);
      if (level > 4 || Number(f.props.maritime ?? 0) === 1) continue;
      // States and provinces only from a country's view down: from space they are noise.
      if (level > 2 && tile.z < 5) continue;
      const country = level <= 2;
      const half = (country ? 0.8 : 0.45) * px;
      for (const part of f.parts) for (const line of clipLine(toPx(b, part), x0, y0, x1, y1)) out.borders.push({ line, half, colour: country ? COUNTRY_BORDER : STATE_BORDER });
    }
  }
  const pl = layers.get('place');
  if (pl) {
    for (const f of pl.features) {
      const kind = NAME_KIND[String(f.props.class ?? '')];
      const text = nameOf(f.props);
      if (!kind || !text || !f.parts.length) continue;
      if (kind === 'continent' && !CONTINENTS.has(String(f.props['name:en'] ?? f.props.name ?? ''))) continue;
      const [x, y] = toPx(pl, f.parts[0].slice(0, 2));
      if (x >= x0 && x < x1 && y >= y0 && y < y1) out.names.push({ text, kind, x, y });
    }
  }
  return out;
}
