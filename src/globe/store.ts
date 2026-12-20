/**
 * The globe tab's settings and what it shows: how the ground is drawn, the
 * heat's points and look, where to fly next, and the readout of where the
 * camera is. The camera itself lives in the view (src/ui/globe/GlobeView.tsx):
 * it moves every frame and nothing here should re-render with it.
 */

import { create } from 'zustand';
import type { HeatPoints } from './heat';

/** How the ground is drawn: a flat map, flat ground with buildings, or the terrain with buildings. */
export type GlobeLook = 'map' | 'buildings' | 'terrain';
export type GlobeDetail = 'low' | 'normal' | 'high';

/** Pixels a drawn tile's cell may span, per detail setting. */
export const DETAIL_ERROR: Record<GlobeDetail, number> = { low: 20, normal: 11, high: 6 };

export interface FlyTarget {
  lat: number;
  lon: number;
  range: number;
  /** Bumped per request, so the same place asked twice flies twice. */
  seq: number;
}

export interface GlobeReadout {
  lat: number;
  lon: number;
  /** Eye height above the ellipsoid, metres. */
  altitude: number;
  range: number;
  tiles: number;
  pending: number;
  downloadedMB: number;
  gpuMB: number;
}

/** The view's turn and tilt as the tilt control shows them, degrees (rounded; set by the view only when they change). */
export interface GlobeViewAngles {
  /** The tilt asked for. */
  tilt: number;
  /** The most the view may tip at this height. */
  maxTilt: number;
  /** Clockwise from north. */
  heading: number;
}

/** A turn or tilt asked from outside the view (the tilt control, a look switched on), degrees. */
export interface ViewRequest {
  tilt?: number;
  heading?: number;
  seq: number;
}

const KEY = 'heat3d.globe';

interface Kept {
  look: GlobeLook;
  imagery: boolean;
  detail: GlobeDetail;
}

function load(): Kept {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Kept>;
    return {
      look: v.look === 'map' || v.look === 'buildings' || v.look === 'terrain' ? v.look : 'terrain',
      imagery: v.imagery === true,
      detail: v.detail === 'low' || v.detail === 'high' ? v.detail : 'normal',
    };
  } catch {
    return { look: 'terrain', imagery: false, detail: 'normal' };
  }
}

function keep(s: Kept): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ look: s.look, imagery: s.imagery, detail: s.detail }));
  } catch {
    // Private mode: the choice lasts this visit.
  }
}

export interface GlobeHeat {
  points: HeatPoints;
  /** Metres; `auto` follows the points' spread. */
  radius: number;
  auto: boolean;
  /** Multiplies the colour scale: above 1 hotter. */
  gain: number;
  opacity: number;
  visible: boolean;
  /** One over the highest density at this radius; 0 while it is worked out. */
  scale: number;
}

interface GlobeState extends Kept {
  heat: GlobeHeat | null;
  /** Reading a file or the loaded data: a word for the panel. */
  heatBusy: string | null;
  heatError: string | null;
  fly: FlyTarget | null;
  readout: GlobeReadout | null;
  angles: GlobeViewAngles;
  viewRequest: ViewRequest | null;
  setAngles: (a: GlobeViewAngles) => void;
  /** Asks the view to turn or tilt (degrees). */
  requestView: (r: Omit<ViewRequest, 'seq'>) => void;
  setLook: (look: GlobeLook) => void;
  setImagery: (on: boolean) => void;
  setDetail: (d: GlobeDetail) => void;
  setHeat: (h: GlobeHeat | null) => void;
  patchHeat: (p: Partial<GlobeHeat>) => void;
  setHeatBusy: (b: string | null, error?: string | null) => void;
  flyTo: (lat: number, lon: number, range: number) => void;
  setReadout: (r: GlobeReadout) => void;
}

export const useGlobeStore = create<GlobeState>((set, get) => ({
  ...load(),
  heat: null,
  heatBusy: null,
  heatError: null,
  fly: null,
  readout: null,
  angles: { tilt: 0, maxTilt: 0, heading: 0 },
  viewRequest: null,
  setAngles: (angles) => set({ angles }),
  requestView: (r) => set({ viewRequest: { ...r, seq: (get().viewRequest?.seq ?? 0) + 1 } }),
  setLook: (look) => {
    const before = get().look;
    set({ look });
    keep(get());
    // Heights switched on: tip the view so they are seen, unless it is tilted already.
    if (look !== 'map' && before === 'map' && get().angles.tilt < 20) get().requestView({ tilt: 55 });
  },
  setImagery: (imagery) => {
    set({ imagery });
    keep(get());
  },
  setDetail: (detail) => {
    set({ detail });
    keep(get());
  },
  setHeat: (heat) => set({ heat, heatError: null }),
  patchHeat: (p) => {
    const h = get().heat;
    if (h) set({ heat: { ...h, ...p } });
  },
  setHeatBusy: (heatBusy, heatError = null) => set({ heatBusy, heatError }),
  flyTo: (lat, lon, range) => set({ fly: { lat, lon, range, seq: (get().fly?.seq ?? 0) + 1 } }),
  setReadout: (readout) => set({ readout }),
}));
