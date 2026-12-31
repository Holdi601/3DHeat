import { describe, expect, it } from 'vitest';
import { cameraFrame, effectiveTilt, flight, FULL_TILT_RANGE, maxTilt, NO_TILT_RANGE, OBLIQUE_TILT, orbitBy, panBy, pixelRay, project, relativeModelView, viewOf, zoomBy, type GlobeCamera } from './camera';
import { heldStep, keyAction, viewKey } from './input';
import { fromMgrs, parseCoordinate, toUtmText } from './coords';
import { behindHorizon, ecefToGeodetic, enuBasis, geodeticToEcef, rayEllipsoid, splitDouble, surfaceDistance, WGS84, type Vec3d } from './geodesy';
import { autoRadius, kernel, maxDensity, packPoints, parseHeatText, PointSink, splatValue } from './heat';
import { hidden, selectTiles, tileAt, tileBounds, tileError, type Selected } from './lod';
import { drawSet, GlobeTiles, type TileSource } from './tiles';
import { toMgrs } from '../world/mgrs';
import { buildTile, orthoPart, type TileIo } from '../world/tileBuild';
import { OPENFREEMAP_TILEJSON } from '../world/backdrop';
import { GEOM_LINE, GEOM_POINT, GEOM_POLYGON } from '../world/mvt';
import { bytes, commands, double, feature, layer, str } from '../world/mvtWriter';

/** Places spread over the earth, both hemispheres, near the poles and the date line. */
const PLACES: Array<[number, number]> = [
  [48.8566, 2.3522],
  [-33.8688, 151.2093],
  [40.7128, -74.006],
  [-54.8019, -68.303],
  [64.1466, -21.9426],
  [78.2232, 15.6267],
  [0.0001, 179.9999],
  [-0.5, -179.9],
  [35.6762, 139.6503],
  [-79.5, 0.1],
  [83.9, -40],
  [60.5, 5.3],
  [72.5, 20.5],
];

describe('geodesy', () => {
  it('goes to earth-centred metres and back to well under a millimetre, from the sea floor to orbit', () => {
    for (const [lat, lon] of PLACES) {
      for (const h of [-10_000, 0, 8848, 400_000, 36_000_000]) {
        const p = geodeticToEcef(WGS84, lat, lon, h);
        const [la, lo, hh] = ecefToGeodetic(WGS84, p[0], p[1], p[2]);
        const q = geodeticToEcef(WGS84, la, lo, hh);
        expect(Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2])).toBeLessThan(1e-4);
        expect(hh).toBeCloseTo(h, 3);
      }
    }
  });

  it('puts the equator and the poles where WGS84 has them', () => {
    expect(geodeticToEcef(WGS84, 0, 0, 0)).toEqual([6378137, 0, 0]);
    const pole = geodeticToEcef(WGS84, 90, 0, 0);
    expect(pole[2]).toBeCloseTo(6356752.314245, 5);
    expect(ecefToGeodetic(WGS84, 0, 0, 6356852.314245)[2]).toBeCloseTo(100, 5);
  });

  it('has a right-handed east, north, up frame with up the ellipsoid normal', () => {
    for (const [lat, lon] of PLACES) {
      const { east, north, up } = enuBasis(lat, lon);
      const c: Vec3d = [east[1] * north[2] - east[2] * north[1], east[2] * north[0] - east[0] * north[2], east[0] * north[1] - east[1] * north[0]];
      for (let k = 0; k < 3; k++) expect(c[k]).toBeCloseTo(up[k], 12);
      // A metre up along the normal is a metre higher.
      const p = geodeticToEcef(WGS84, lat, lon, 0);
      expect(ecefToGeodetic(WGS84, p[0] + up[0], p[1] + up[1], p[2] + up[2])[2]).toBeCloseTo(1, 6);
    }
  });

  it('splits a double into two floats that keep it to a fraction of a millimetre', () => {
    for (const [lat, lon] of PLACES) {
      const p = geodeticToEcef(WGS84, lat, lon, 123.456);
      for (const v of p) {
        const [hi, lo] = splitDouble(v);
        expect(Math.abs(hi + lo - v)).toBeLessThan(1e-4);
        expect(Math.fround(hi)).toBe(hi);
        expect(Math.fround(lo)).toBe(lo);
      }
    }
  });

  it('finds where a ray meets the ground, and what the horizon hides', () => {
    const eye = geodeticToEcef(WGS84, 45, 7, 10_000_000);
    const down = (() => {
      const g = geodeticToEcef(WGS84, 45, 7, 0);
      const d: Vec3d = [g[0] - eye[0], g[1] - eye[1], g[2] - eye[2]];
      const l = Math.hypot(...d);
      return d.map((v) => v / l) as Vec3d;
    })();
    const t = rayEllipsoid(WGS84, eye, down)!;
    const hit = ecefToGeodetic(WGS84, eye[0] + down[0] * t, eye[1] + down[1] * t, eye[2] + down[2] * t);
    expect(hit[0]).toBeCloseTo(45, 3);
    expect(hit[1]).toBeCloseTo(7, 6);
    expect(behindHorizon(WGS84, eye, geodeticToEcef(WGS84, 45, 7, 0))).toBe(false);
    expect(behindHorizon(WGS84, eye, geodeticToEcef(WGS84, -45, -173, 0))).toBe(true);
    expect(surfaceDistance(WGS84, 0, 0, 0, 90)).toBeCloseTo((Math.PI / 2) * ((2 * WGS84.a + WGS84.b) / 3), 0);
  });
});

describe('typed places', () => {
  it('reads decimal degrees in the usual ways', () => {
    const cases: Array<[string, number, number]> = [
      ['48.8566, 2.3522', 48.8566, 2.3522],
      ['48.8566 2.3522', 48.8566, 2.3522],
      ['-33.8688,151.2093', -33.8688, 151.2093],
      ['48.8566N 2.3522E', 48.8566, 2.3522],
      ['48.8566 S, 2.3522 W', -48.8566, -2.3522],
      ['N 48.8566 E 2.3522', 48.8566, 2.3522],
      ['2.3522 E 48.8566 N', 48.8566, 2.3522],
      ['48,8566; 2,3522', 48.8566, 2.3522],
      ['48.8566°, -2.3522°', 48.8566, -2.3522],
    ];
    for (const [text, lat, lon] of cases) {
      const c = parseCoordinate(text);
      expect(c, text).not.toBeNull();
      expect(c!.lat, text).toBeCloseTo(lat, 9);
      expect(c!.lon, text).toBeCloseTo(lon, 9);
    }
  });

  it('reads degrees, minutes and seconds', () => {
    const cases: Array<[string, number, number]> = [
      [`48°51'24"N 2°21'08"E`, 48 + 51 / 60 + 24 / 3600, 2 + 21 / 60 + 8 / 3600],
      [`48°51′24″N, 2°21′08″W`, 48 + 51 / 60 + 24 / 3600, -(2 + 21 / 60 + 8 / 3600)],
      ['48 51 24 N 2 21 8 E', 48 + 51 / 60 + 24 / 3600, 2 + 21 / 60 + 8 / 3600],
      [`48°51.4'N 2°21.1'E`, 48 + 51.4 / 60, 2 + 21.1 / 60],
      [`S33°52'7.7" E151°12'33.5"`, -(33 + 52 / 60 + 7.7 / 3600), 151 + 12 / 60 + 33.5 / 3600],
      [`-33° 52' 7.7", 151° 12' 33.5"`, -(33 + 52 / 60 + 7.7 / 3600), 151 + 12 / 60 + 33.5 / 3600],
    ];
    for (const [text, lat, lon] of cases) {
      const c = parseCoordinate(text);
      expect(c, text).not.toBeNull();
      expect(c!.format, text).toBe('dms');
      expect(c!.lat, text).toBeCloseTo(lat, 9);
      expect(c!.lon, text).toBeCloseTo(lon, 9);
    }
  });

  it('takes longitude first only when the first number cannot be a latitude', () => {
    const c = parseCoordinate('151.2093, -33.8688')!;
    expect(c.lat).toBeCloseTo(-33.8688, 9);
    expect(c.lon).toBeCloseTo(151.2093, 9);
    expect(c.swapped).toBe(true);
  });

  it('says no to what is not a place', () => {
    for (const bad of ['', 'Paris', '95, 100', '10, 181', '48 61 N 2 E', '1 2 3', '31U', '31U DQ 123', '12,34,56', 'N 48 N 2', `48°51'61"N 2E`]) expect(parseCoordinate(bad), bad).toBeNull();
  });

  it('reads MGRS back to the corner of its square, at every precision, all over the world', () => {
    for (const [lat, lon] of PLACES) {
      if (lat < -80 || lat > 84) continue;
      for (const digits of [5, 4, 3, 2, 1]) {
        const text = toMgrs(lat, lon, digits);
        const c = fromMgrs(text);
        expect(c, text).not.toBeNull();
        const unit = 10 ** (5 - digits);
        expect(c!.precision).toBe(unit);
        // The square's south-west corner: within one square of the place.
        expect(surfaceDistance(WGS84, lat, lon, c!.lat, c!.lon), text).toBeLessThan(unit * 1.5 + 1);
      }
      // Written without spaces, and in lower case.
      const c = parseCoordinate(toMgrs(lat, lon, 5).replace(/ /g, '').toLowerCase())!;
      expect(c.format).toBe('mgrs');
      expect(surfaceDistance(WGS84, lat, lon, c.lat, c.lon)).toBeLessThan(1.5);
    }
  });

  it('reads known MGRS references', () => {
    // The Washington Monument (USNG/MGRS 18S UJ 23487 06483).
    const w = parseCoordinate('18S UJ 23487 06483')!;
    expect(w.lat).toBeCloseTo(38.8895, 3);
    expect(w.lon).toBeCloseTo(-77.0352, 3);
    // A 100 km square alone: its corner.
    expect(parseCoordinate('31U DQ')!.precision).toBe(100_000);
  });

  it('reads UTM with a band letter', () => {
    for (const [lat, lon] of PLACES) {
      if (lat < -80 || lat > 84) continue;
      const c = parseCoordinate(toUtmText(lat, lon))!;
      expect(c.format).toBe('utm');
      expect(surfaceDistance(WGS84, lat, lon, c.lat, c.lon)).toBeLessThan(1.5);
    }
  });
});

const view = (cam: GlobeCamera, w = 1600, h = 900) => cameraFrame(WGS84, cam, w, h);
const lod = (cam: GlobeCamera, maxError = 11) => {
  const f = view(cam);
  return selectTiles({ el: WGS84, eye: f.eye, pixelScale: f.pixelScale, planes: f.planes, maxError, maxZoom: 15, minZoom: 2 });
};
const zoomsOf = (tiles: Selected[]) => tiles.map((t) => t.z);

describe('level of detail', () => {
  it('shows the whole earth from space with a few dozen coarse tiles', () => {
    const { tiles } = lod(viewOf(30, 10, 18_000_000));
    expect(tiles.length).toBeGreaterThan(8);
    expect(tiles.length).toBeLessThan(80);
    expect(Math.max(...zoomsOf(tiles))).toBeLessThanOrEqual(4);
  });

  it('shows a country at the country zooms', () => {
    const { tiles } = lod(viewOf(51, 10, 1_200_000));
    const zs = zoomsOf(tiles);
    expect(Math.max(...zs)).toBeGreaterThanOrEqual(5);
    expect(Math.max(...zs)).toBeLessThanOrEqual(8);
    expect(tiles.length).toBeLessThan(150);
  });

  it('reaches the building zooms only a few kilometres from the camera, and stays bounded', () => {
    const cam: GlobeCamera = { ...viewOf(48.8566, 2.3522, 1200), tilt: 1.2 };
    const { tiles } = lod(cam);
    const deep = tiles.filter((t) => t.z >= 14);
    expect(deep.length).toBeGreaterThan(0);
    for (const t of deep) expect(t.distance).toBeLessThan(8000);
    // A tilted street-level view out to the horizon: still a few hundred tiles at most.
    expect(tiles.length).toBeLessThan(400);
    // Detail falls off with distance.
    const far = tiles.filter((t) => t.distance > 50_000);
    expect(far.length).toBeGreaterThan(0);
    for (const t of far) expect(t.z).toBeLessThan(12);
  });

  it('keeps every drawn tile within the error it was asked for, unless at the deepest zoom', () => {
    for (const cam of [viewOf(10, 20, 5_000_000), viewOf(46, 7.5, 30_000), { ...viewOf(36, -112, 8000), tilt: 1 }]) {
      for (const t of lod(cam, 8).tiles) if (t.z < 15 && t.z >= 2) expect(t.error).toBeLessThanOrEqual(8);
    }
  });

  it('draws nothing behind the horizon or outside the view', () => {
    const cam = viewOf(48, 2, 600_000);
    const f = view(cam);
    for (const t of lod(cam).tiles) {
      const b = tileBounds(WGS84, t.z, t.x, t.y, -500, 9000);
      expect(hidden(WGS84, f.eye, b)).toBe(false);
    }
    // The antipode is never asked for.
    const anti = tileAt(-48, -178, 6);
    expect(lod(cam).tiles.some((t) => t.z >= 6 && t.x >> (t.z - 6) === anti.x && t.y >> (t.z - 6) === anti.y)).toBe(false);
  });

  it('never hides the ground the camera looks at (regression: low over the Alps nothing was drawn)', () => {
    // Sampled points over a big tile all lay past the horizon of a low eye, so the tile under it was culled.
    const alps = { lat: 45.92, lon: 6.87, height: 90, range: 9000, heading: 2.6, tilt: 1.2 };
    expect(lod(alps).tiles.length).toBeGreaterThan(50);
    // Any camera: the place it looks at lies in a drawn tile.
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    for (let i = 0; i < 150; i++) {
      const cam = {
        lat: -80 + rnd() * 160,
        lon: -180 + rnd() * 360,
        height: rnd() * 4000,
        range: 30 * 10 ** (rnd() * 5),
        heading: rnd() * 2 * Math.PI,
        tilt: rnd() * 1.3,
      };
      const tiles = lod(cam).tiles;
      const at = tileAt(cam.lat, cam.lon, 15);
      const covered = tiles.some((t) => at.x >> (15 - t.z) === t.x && at.y >> (15 - t.z) === t.y);
      expect(covered, JSON.stringify(cam)).toBe(true);
    }
  });

  it('gives deeper tiles smaller errors', () => {
    expect(tileError(WGS84, 14, 5000)).toBeLessThan(tileError(WGS84, 13, 2500));
    expect(tileError(WGS84, 0, 0) / tileError(WGS84, 1, 0)).toBeCloseTo(2 / Math.cos(Math.atan(Math.sinh(Math.PI / 2))), 1);
  });

  it('is the same picture whichever way it is panned to: the tile set covers the view', () => {
    // Coverage: the ground under every pixel of a grid over the view lies in one drawn tile.
    const cam: GlobeCamera = { ...viewOf(47.4, 8.5, 20_000), tilt: 0.6, heading: 0.4 };
    const f = view(cam);
    const { tiles } = lod(cam);
    for (let py = 450; py < 900; py += 50) {
      for (let px = 0; px < 1600; px += 80) {
        const d = pixelRay(f, px, py);
        const s = rayEllipsoid(WGS84, f.eye, d);
        if (s === null) continue;
        const g = ecefToGeodetic(WGS84, f.eye[0] + d[0] * s, f.eye[1] + d[1] * s, f.eye[2] + d[2] * s);
        const covered = tiles.some((t) => {
          const k = tileAt(g[0], g[1], t.z);
          return k.x === t.x && k.y === t.y;
        });
        expect(covered, `${px},${py}`).toBe(true);
      }
    }
  });
});

describe('camera and precision', () => {
  it('draws a vertex at street level to under a millimetre, where plain floats would be off by decimetres', () => {
    // A tile at zoom 15 in Sydney; a vertex 400 m from its centre; the eye 30 m away.
    const centre = geodeticToEcef(WGS84, -33.8688, 151.2093, 0);
    const vertex = geodeticToEcef(WGS84, -33.8652, 151.2093, 25);
    const cam: GlobeCamera = { ...viewOf(-33.8652, 151.2093, 30), height: 25, tilt: 0.7 };
    const f = view(cam);
    const mv = relativeModelView(f, centre, new Float32Array(16));
    const local = vertex.map((v, k) => Math.fround(v - centre[k]));
    // The GPU's sum, in floats.
    const gpu = [0, 1, 2].map((r) => Math.fround(Math.fround(mv[r] * local[0]) + Math.fround(mv[4 + r] * local[1]) + Math.fround(mv[8 + r] * local[2]) + mv[12 + r]));
    // The truth, in doubles.
    const d = vertex.map((v, k) => v - f.eye[k]);
    const R = f.rotation;
    const truth = [0, 1, 2].map((r) => R[r] * d[0] + R[4 + r] * d[1] + R[8 + r] * d[2]);
    const err = Math.hypot(gpu[0] - truth[0], gpu[1] - truth[1], gpu[2] - truth[2]);
    expect(err).toBeLessThan(1e-3);
    // The naive way: float ECEF positions minus a float eye.
    const naive = vertex.map((v, k) => Math.fround(Math.fround(v) - Math.fround(f.eye[k])));
    const naiveErr = Math.hypot(...naive.map((v, k) => v - d[k]));
    expect(naiveErr).toBeGreaterThan(0.05);
  });

  it('puts the target in the middle of the view and pixels back on their rays', () => {
    const cam: GlobeCamera = { ...viewOf(46.5, 8, 5000), tilt: 0.8, heading: 2 };
    const f = view(cam);
    const s = project(f, f.target)!;
    expect(s.x).toBeCloseTo(800, 6);
    expect(s.y).toBeCloseTo(450, 6);
    const d = pixelRay(f, 300, 200);
    const p: Vec3d = [f.eye[0] + d[0] * 1000, f.eye[1] + d[1] * 1000, f.eye[2] + d[2] * 1000];
    const back = project(f, p)!;
    expect(back.x).toBeCloseTo(300, 5);
    expect(back.y).toBeCloseTo(200, 5);
  });

  it('pans the ground with the pointer, zooms towards it, and keeps its limits', () => {
    const cam = viewOf(0, 0, 100_000);
    const f = view(cam);
    const moved = panBy(WGS84, cam, 100, 0, f.pixelScale);
    // Dragged right: the camera's target goes west by about 100 pixels' worth.
    expect(moved.lon).toBeLessThan(0);
    expect(-moved.lon * 111_320).toBeCloseTo((100 * 100_000) / f.pixelScale, -2);
    const z = zoomBy(WGS84, cam, 0.5, { lat: 1, lon: 1 });
    expect(z.range).toBe(50_000);
    expect(z.lat).toBeCloseTo(0.5, 9);
    expect(zoomBy(WGS84, cam, 1e-9).range).toBe(25);
    // Zoomed out to space the view looks straight down, but the tilt asked for is kept (see 'tilt' below).
    const out = zoomBy(WGS84, { ...cam, tilt: 1.2 }, 1e5);
    expect(effectiveTilt(out)).toBe(0);
    expect(out.tilt).toBe(1.2);
  });

  it('flies the short way round and arrives exactly', () => {
    const a = viewOf(10, 170, 1000);
    const b = viewOf(-10, -170, 2000);
    expect(flight(WGS84, a, b, 0).lon).toBeCloseTo(170, 9);
    const mid = flight(WGS84, a, b, 0.5);
    expect(Math.abs(mid.lon)).toBeGreaterThan(175);
    expect(mid.range).toBeGreaterThan(b.range);
    const end = flight(WGS84, a, b, 1);
    expect(end.lat).toBeCloseTo(-10, 9);
    expect(end.lon).toBeCloseTo(-170, 9);
    expect(end.range).toBeCloseTo(2000, 6);
  });
});

describe('heat on the globe', () => {
  const sink = new PointSink();
  for (let i = 0; i < 200; i++) sink.add(52.52 + (i % 20) * 0.0001, 13.405 + Math.floor(i / 20) * 0.0001, 0, 1);
  sink.add(52.6, 13.5, 0, 5);
  const pts = sink.done('test');

  it('reads the same density at every zoom: a spot does not get hotter or colder as the camera moves', () => {
    const r = 50;
    const ps = 1000;
    for (const d of [0, 10, 25, 40]) {
      const near = splatValue(2, d, r, 100, ps);
      const mid = splatValue(2, d, r, 5_000, ps);
      const far = splatValue(2, d, r, 30_000, ps);
      expect(near).toBeCloseTo(2 * kernel(d, r), 12);
      expect(mid).toBeCloseTo(near, 12);
      expect(far).toBeCloseTo(near, 12);
    }
  });

  it('keeps a spot smaller than a pixel from vanishing, with the same total heat', () => {
    // From very far a 50 m spot is far under a pixel: drawn larger and fainter, its sum over the ground unchanged.
    const r = 50;
    const ps = 1000;
    const dist = 1_000_000;
    const integral = (rEff: number) => {
      let s = 0;
      const n = 400;
      for (let i = 0; i < n; i++) {
        const d = ((i + 0.5) / n) * rEff;
        s += splatValue(1, d, r, dist, ps) * 2 * Math.PI * d * (rEff / n);
      }
      return s;
    };
    const rEff = (1.5 * dist) / ps;
    expect(integral(rEff)).toBeCloseTo((Math.PI / 3) * r * r, -1);
    expect(splatValue(1, 0, r, dist, ps)).toBeGreaterThan(0);
  });

  it('merges points within a metre and counts rows honestly', () => {
    const s = new PointSink();
    s.add(10, 10, 0, 1);
    s.add(10.000001, 10.000001, 0, 2);
    s.add(10.01, 10, 0, 1);
    s.add(NaN, 10, 0, 1);
    s.add(95, 10, 0, 1);
    const p = s.done('x');
    expect(p.count).toBe(2);
    expect(p.rows).toBe(5);
    expect(p.skipped).toBe(2);
    expect(p.weight[0]).toBe(3);
  });

  it('finds the hottest spot the shader will show, so its colour is the top of the scale', async () => {
    const max = await maxDensity(pts, 30);
    // A 20 x 10 grid of points 11 m by 7 m apart: dozens of bumps of radius 30 m overlap at the middle.
    let truth = 0;
    for (let i = 0; i < pts.count; i++) {
      const cy = 52.52 + 0.00095;
      const cx = 13.405 + 0.00045;
      const dy = (pts.lat[i] - cy) * 111_320;
      const dx = (pts.lon[i] - cx) * 111_320 * Math.cos((52.52 * Math.PI) / 180);
      truth += pts.weight[i] * kernel(Math.hypot(dx, dy), 30);
    }
    expect(max).toBeGreaterThan(truth * 0.8);
    expect(max).toBeLessThan(truth * 1.3);
    expect(autoRadius(pts)).toBeGreaterThan(2);
  });

  it('packs each position as two floats exact to a millimetre', () => {
    const packed = packPoints(WGS84, pts);
    expect(packed.length).toBe(pts.count * 7);
    for (let i = 0; i < pts.count; i += 37) {
      const p = geodeticToEcef(WGS84, pts.lat[i], pts.lon[i], pts.alt[i]);
      for (let k = 0; k < 3; k++) expect(Math.abs(packed[i * 7 + k] + packed[i * 7 + 3 + k] - p[k])).toBeLessThan(1e-3);
      expect(packed[i * 7 + 6]).toBe(pts.weight[i]);
    }
  });

  it('reads tables with latitude and longitude, a column of grids, and GeoJSON', async () => {
    const csv = await parseHeatText('name,lat,lon,value\na,48.85,2.35,2\nb,"48.86","2.36",\nc,x,y,1\n', 'a.csv');
    expect(csv.points!.count).toBe(2);
    expect(csv.points!.weight[0]).toBe(2);
    expect(csv.points!.weight[1]).toBe(1);
    expect(csv.points!.skipped).toBe(1);
    const semi = await parseHeatText('Latitude;Longitude\n48,85;2,35\n', 'b.csv');
    expect(semi.points!.lat[0]).toBeCloseTo(48.85, 9);
    // A sheet saved as text by a spreadsheet that writes decimal commas.
    const tabs = await parseHeatText('Latitude\tLongitude\tWert\n48,85\t2,35\t1,5\n48.86\t2.36\t2\n', 'b.txt');
    expect([...tabs.points!.lat, tabs.points!.weight[0], tabs.points!.skipped]).toEqual([48.85, 48.86, 1.5, 0]);
    const grid = await parseHeatText(`mgrs\tweight\n${toMgrs(48.85, 2.35)}\t3\n18S UJ 23487 06483\t1\n`, 'c.tsv');
    expect(grid.points!.count).toBe(2);
    expect(grid.points!.lat[1]).toBeCloseTo(38.8895, 3);
    const geo = await parseHeatText(
      JSON.stringify({
        type: 'FeatureCollection',
        features: [
          { type: 'Feature', geometry: { type: 'Point', coordinates: [2.35, 48.85, 30] }, properties: { value: 4 } },
          { type: 'Feature', geometry: { type: 'MultiPoint', coordinates: [[13.4, 52.5], [-74, 40.7]] }, properties: {} },
          { type: 'Feature', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] }, properties: {} },
        ],
      }),
      'd.geojson',
    );
    expect(geo.points!.count).toBe(3);
    expect(geo.points!.weight[0]).toBe(4);
    expect(geo.points!.alt[0]).toBe(30);
    expect(geo.points!.skipped).toBe(1);
    expect((await parseHeatText('a,b\n1,2\n', 'e.csv')).error).toBe('noColumns');
    expect((await parseHeatText('{bad', 'f.json')).error).toBe('notGeoJson');
  });
});

describe('the tiles drawn while others load', () => {
  const built = (keys: string[]) => {
    const s = new Set(keys);
    return (k: string) => s.has(k);
  };

  it('stands in a built ancestor for a missing tile, never both a tile and its ancestor', () => {
    const wanted = [
      { z: 5, x: 16, y: 10 },
      { z: 5, x: 17, y: 10 },
      { z: 6, x: 36, y: 20 },
    ];
    const out = drawSet(wanted, built(['3/4/2', '5/17/10', '0/0/0']));
    expect(out.map((t) => `${t.z}/${t.x}/${t.y}`).sort()).toEqual(['3/4/2']);
  });

  it('shows built children when neither the tile nor an ancestor is there', () => {
    const out = drawSet([{ z: 4, x: 8, y: 5 }], built(['5/16/10', '6/34/21', '5/17/11']));
    expect(out.map((t) => `${t.z}/${t.x}/${t.y}`).sort()).toEqual(['5/16/10', '5/17/11', '6/34/21']);
  });

  it('asks coarse and near first, at most eight at a time, and drops what is no longer wanted', () => {
    const asked: Array<{ id: number; z: number }> = [];
    const dropped: number[] = [];
    const src: TileSource = {
      request: (id, req) => asked.push({ id, z: req.z }),
      drop: (ids) => dropped.push(...ids),
      onDone: null,
      restart: () => undefined,
      dispose: () => undefined,
    };
    const set = new GlobeTiles(src);
    const wanted: Selected[] = [];
    for (let i = 0; i < 12; i++) wanted.push({ z: 12, x: 2000 + i, y: 1400, distance: 1000 * i, error: 5 });
    set.update(wanted, 1);
    expect(asked.length).toBe(8);
    // The ancestors two levels up come first.
    expect(asked[0].z).toBe(10);
    set.update([{ z: 3, x: 4, y: 2, distance: 0, error: 1 }], 2);
    expect(dropped.length).toBe(8);
  });
});

describe('the tile budget', () => {
  it('never gives back a tile that is wanted: it would be asked for again for ever (seen in the probe after a long flight)', () => {
    let done: ((r: Parameters<NonNullable<TileSource['onDone']>>[0]) => void) | null = null;
    const ids: Array<{ id: number; z: number; x: number; y: number }> = [];
    const src: TileSource = {
      request: (id, req) => ids.push({ id, z: req.z, x: req.x, y: req.y }),
      drop: () => undefined,
      onDone: null,
      restart: () => undefined,
      dispose: () => undefined,
    };
    const set = new GlobeTiles(src);
    done = src.onDone;
    const empty = () => ({
      key: '',
      mesh: { vertices: new Float32Array(600), colours: new Float32Array(300), indices: new Uint32Array(30), structureIndices: new Uint32Array(0), structureEdges: new Uint32Array(0), waterIndices: new Uint32Array(0), partNames: [], partRuns: { ground: new Uint32Array(0), structure: new Uint32Array(0), water: new Uint32Array(0) }, bounds: { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 }, groundBand: { minY: 0, maxY: 0 } },
      uvs: null,
      image: null,
      labels: [],
      sources: [],
      downloaded: 0,
      notes: [],
      heightRange: [0, 120] as [number, number],
    });
    // A leaf at zoom 12 is wanted: it and its ancestor two levels up are asked for.
    const leaf: Selected = { z: 12, x: 2075, y: 1409, distance: 100, error: 5 };
    set.update([leaf], 1);
    expect(ids.map((r) => r.z).sort()).toEqual([10, 12]);
    // The ancestor arrives first and is taken up; the budget is far exceeded.
    const anc = ids.find((r) => r.z === 10)!;
    done!({ id: anc.id, kind: 'done', tile: empty() });
    for (const e of set.arrived.splice(0)) set.adopt(e);
    expect(set.evictable(0, 1)).toEqual([]);
    set.update([leaf], 2);
    expect(set.evictable(0, 2)).toEqual([]);
    // The leaf arrives: the ancestor is no longer wanted and may go.
    const lf = ids.find((r) => r.z === 12)!;
    done!({ id: lf.id, kind: 'done', tile: empty() });
    for (const e of set.arrived.splice(0)) set.adopt(e);
    set.update([leaf], 3);
    expect(set.evictable(0, 3).map((e) => e.key)).toEqual(['10/518/352']);
    // Its height range stays known after it is given back: the LOD's choice of tiles must not change
    // because a coarse tile left the budget (probe 2026-12-21: on High, tilted over a city, the view
    // swapped between sharp and coarse for ever and never finished loading).
    expect(set.heightRange(10, 518, 352)).toEqual([0, 120]);
    expect(set.heightRange(12, 2075, 1409)).toEqual([0, 120]);
    expect(set.heightRange(11, 1037, 704)).toBeNull();
    // A new look (flat instead of terrain) has other heights: they are learnt again.
    set.setOptions({ flat: true, buildings: true, imagery: false });
    expect(set.heightRange(12, 2075, 1409)).toBeNull();
    // A tile that came in the old look, not taken up yet when the look changed, is no tile of the new one.
    set.update([leaf], 4);
    done!({ id: ids.at(-1)!.id, kind: 'done', tile: empty() });
    expect(set.arrived.length).toBe(1);
    set.setOptions({ flat: false, buildings: true, imagery: true });
    for (const e of set.arrived.splice(0)) set.adopt(e);
    const before = ids.length;
    set.update([leaf], 5);
    expect(ids.slice(before).map((r) => r.z)).toContain(12);
  });
});

describe('a globe tile', () => {
  /** A synthetic world: ground 100 m high everywhere; each vector tile a sea, a building, a border and a country name. */
  const io = (): TileIo => {
    const vector = new Uint8Array([
      ...bytes(3, layer('water', [feature(1, GEOM_POLYGON, [0, 0], commands([[0, 0, 1000, 0, 1000, 4096, 0, 4096]], true))], ['class'], [str(1, 'ocean')])),
      ...bytes(3, layer('building', [feature(2, GEOM_POLYGON, [0, 0], commands([[1900, 1900, 2200, 1900, 2200, 2200, 1900, 2200]], true))], ['render_height'], [double(3, 30)])),
      ...bytes(3, layer('boundary', [feature(3, GEOM_LINE, [0, 0], commands([[2048, 0, 2048, 4096]], false))], ['admin_level'], [double(3, 2)])),
      ...bytes(3, layer('place', [feature(4, GEOM_POINT, [0, 0, 1, 1], commands([[3000, 3000]], false))], ['class', 'name:en'], [str(1, 'country'), str(1, 'Testland')])),
    ]);
    return {
      async fetch(url) {
        if (url === OPENFREEMAP_TILEJSON) return { bytes: new TextEncoder().encode(JSON.stringify({ tiles: ['https://tiles.example/{z}/{x}/{y}.pbf'] })).buffer as ArrayBuffer, cached: true };
        if (url.endsWith('.pbf')) return { bytes: vector.slice().buffer, cached: true };
        return { bytes: new ArrayBuffer(8), cached: true };
      },
      async decodeImage() {
        const rgba = new Uint8ClampedArray(512 * 512 * 4);
        const v = 100 + 32768;
        for (let i = 0; i < 512 * 512; i++) rgba.set([Math.floor(v / 256), v % 256, 0, 255], i * 4);
        return { width: 512, height: 512, rgba };
      },
      bitmap: async () => null,
      mosaic: async () => null,
    };
  };
  const req = (z: number, x: number, y: number, flat = false, buildings = true) => ({
    z,
    x,
    y,
    geo: { lat0: 0, lon0: 0, projection: 'tangent-plane' as const },
    axes: null,
    imagery: false,
    runways: false,
    globe: { flat, buildings },
  });

  it('is in earth-centred metres round its own centre, on the ellipsoid at the ground height', async () => {
    const t = tileAt(48.8566, 2.3522, 14);
    const b = await buildTile(req(14, t.x, t.y), io());
    const c = b.centre!;
    expect(Math.hypot(...c)).toBeGreaterThan(6.3e6);
    const v = b.mesh.vertices;
    let maxOff = 0;
    // The terrain grid (the first 65 x 65 vertices): 100 m up, or under the sea where the map says sea.
    for (let i = 0; i < 65 * 65; i++) {
      const x = v[i * 6] + c[0];
      const y = v[i * 6 + 1] + c[1];
      const z = v[i * 6 + 2] + c[2];
      maxOff = Math.max(maxOff, Math.hypot(v[i * 6], v[i * 6 + 1], v[i * 6 + 2]));
      const h = ecefToGeodetic(WGS84, x, y, z)[2];
      expect(h === undefined || (h > 99.9 && h < 100.1) || h < 0).toBe(true);
      // Normals face out.
      const up = enuBasis(...(ecefToGeodetic(WGS84, x, y, z).slice(0, 2) as [number, number])).up;
      expect(v[i * 6 + 3] * up[0] + v[i * 6 + 4] * up[1] + v[i * 6 + 5] * up[2]).toBeGreaterThan(0.9);
    }
    // Small numbers: a zoom-14 tile is about 1.6 km across here.
    expect(maxOff).toBeLessThan(2000);
    expect(b.heights!.length).toBe(65 * 65);
    expect(b.heightRange![1]).toBeCloseTo(100, 1);
    // The building stands 30 m over the ground; the sea is its own surface at sea level.
    expect(b.mesh.structureIndices.length).toBeGreaterThan(0);
    let top = -Infinity;
    for (const i of b.mesh.structureIndices) top = Math.max(top, ecefToGeodetic(WGS84, v[i * 6] + c[0], v[i * 6 + 1] + c[1], v[i * 6 + 2] + c[2])[2]);
    expect(top).toBeCloseTo(130, 0);
    expect(b.mesh.waterIndices.length).toBeGreaterThan(0);
    for (const i of b.mesh.waterIndices) expect(Math.abs(ecefToGeodetic(WGS84, v[i * 6] + c[0], v[i * 6 + 1] + c[1], v[i * 6 + 2] + c[2])[2])).toBeLessThan(0.01);
    expect(b.mesh.partNames).toContain('boundary');
    // The country name is earth-centred, where the vector tile put it.
    const name = b.labels.find((l) => l.kind === 'country')!;
    expect(name.text).toBe('Testland');
    expect(Math.hypot(name.x, name.y, name.z)).toBeGreaterThan(6.3e6);
  });

  it('is flat and without buildings in the map view, with no elevation downloaded', async () => {
    const urls: string[] = [];
    const base = io();
    const t = tileAt(48.8566, 2.3522, 12);
    const b = await buildTile(req(12, t.x, t.y, true, false), { ...base, fetch: (u, m) => (urls.push(u), base.fetch(u, m)) });
    expect(b.mesh.structureIndices.length).toBe(0);
    expect(b.heightRange![1]).toBeLessThanOrEqual(0);
    expect(urls.some((u) => u.includes('mapterhorn') || u.includes('terrarium'))).toBe(false);
  });

  it('follows the curve of the earth at the country zooms', async () => {
    const b = await buildTile(req(3, 4, 2, true, false), io());
    const c = b.centre!;
    const v = b.mesh.vertices;
    // Every ground vertex on the ellipsoid (or just under it at sea): a zoom-3 tile spans 45 degrees.
    for (let i = 0; i < 65 * 65; i += 7) {
      const h = ecefToGeodetic(WGS84, v[i * 6] + c[0], v[i * 6 + 1] + c[1], v[i * 6 + 2] + c[2])[2];
      expect(Math.abs(h)).toBeLessThan(15_000);
    }
  });
});

describe('orthophoto pictures', () => {
  // Regression: 8 tiles x 16 IGN pictures at once left the server answering nothing for 40 s and the tiles stuck loading.
  const server = (answer: (url: string) => Promise<ArrayBuffer>) => {
    const log = { asked: 0, most: 0, open: 0, modes: [] as string[] };
    const io: TileIo = {
      async fetch(url, mode) {
        log.modes.push(mode ?? 'cache-first');
        if (mode === 'cache-only') return { bytes: null, cached: false, missing: true };
        log.asked++;
        log.open++;
        log.most = Math.max(log.most, log.open);
        try {
          return { bytes: await answer(url), cached: false };
        } finally {
          log.open--;
        }
      },
      decodeImage: async () => ({ width: 1, height: 1, rgba: new Uint8ClampedArray(4) }),
      bitmap: async () => null,
      mosaic: async () => null,
    };
    return { io, log };
  };

  it('asks a few at a time, never a burst', async () => {
    const { io, log } = server(() => new Promise((ok) => setTimeout(() => ok(new ArrayBuffer(10)), 5)));
    const parts = await Promise.all(Array.from({ length: 64 }, (_, i) => orthoPart(io, 'polite-test', `https://ortho.example/${i}`)));
    expect(parts.every((p) => p?.bytes?.byteLength === 10)).toBe(true);
    expect(log.asked).toBe(64);
    expect(log.most).toBeLessThanOrEqual(6);
  });

  it('after a failure rests the server and gives the tile the satellite mosaic instead', async () => {
    let t = 1000;
    const now = () => t;
    const { io, log } = server(() => Promise.reject(new Error('timed out')));
    expect(await orthoPart(io, 'resting-test', 'https://ortho.example/a', now)).toBeNull();
    const asked = log.asked;
    // While resting: not asked at all.
    expect(await orthoPart(io, 'resting-test', 'https://ortho.example/b', now)).toBeNull();
    expect(log.asked).toBe(asked);
    // A minute later it is asked again.
    t += 61_000;
    await orthoPart(io, 'resting-test', 'https://ortho.example/c', now);
    expect(log.asked).toBe(asked + 1);
  });

  it('uses a kept picture even while the server rests', async () => {
    const io: TileIo = {
      fetch: async (_url, mode) => (mode === 'cache-only' ? { bytes: new ArrayBuffer(3), cached: true } : Promise.reject(new Error('no network'))),
      decodeImage: async () => ({ width: 1, height: 1, rgba: new Uint8ClampedArray(4) }),
      bitmap: async () => null,
      mosaic: async () => null,
    };
    expect((await orthoPart(io, 'kept-test', 'https://ortho.example/k'))?.bytes?.byteLength).toBe(3);
  });
});

/**
 * User 2026-12-20: "in Globe mode my camera is stuck top-down, so I barely see
 * any 3D". Tilting must work at every height where 3D shows, fade in smoothly
 * with height, and survive zooming out and back in.
 */
describe('tilt', () => {
  const deg = (r: number) => (r * 180) / Math.PI;
  const STREET = 800;
  const CITY = 15_000;
  const REGION = 120_000;
  const COUNTRY = 1_500_000;

  it('can be reached at street, city and region heights, fully, and a good way at a country height', () => {
    for (const range of [STREET, CITY, REGION]) {
      expect(deg(maxTilt(range))).toBeCloseTo(80, 6);
      // A right-drag upwards of 200 pixels (GlobeView: 0.006 radians a pixel) tips the view well over.
      const c = orbitBy(viewOf(48.85, 2.35, range), 0, 200 * 0.006);
      expect(deg(effectiveTilt(c))).toBeGreaterThan(60);
      // And the drawn frame really looks sideways: its forward ray is far from straight down.
      const f = cameraFrame(WGS84, c, 1600, 900);
      const up = enuBasis(48.85, 2.35).up;
      const down = -(f.forward[0] * up[0] + f.forward[1] * up[1] + f.forward[2] * up[2]);
      expect(deg(Math.acos(down))).toBeGreaterThan(60);
    }
    expect(deg(maxTilt(COUNTRY))).toBeGreaterThan(55);
  });

  it('fades in smoothly with height: no step, no height where it stops dead', () => {
    expect(maxTilt(NO_TILT_RANGE)).toBe(0);
    expect(maxTilt(18_000_000)).toBe(0);
    expect(deg(maxTilt(FULL_TILT_RANGE))).toBeCloseTo(80, 9);
    let prev = maxTilt(NO_TILT_RANGE * 1.5);
    for (let r = NO_TILT_RANGE * 1.5; r > 20; r *= 0.99) {
      const m = maxTilt(r);
      // Never less tilt lower down, and never more than a degree's jump for a 1 % step in height.
      expect(m).toBeGreaterThanOrEqual(prev);
      expect(deg(m - prev)).toBeLessThan(1);
      prev = m;
    }
  });

  it('is never left stuck top-down after zooming out and back in', () => {
    let c = orbitBy(viewOf(48.85, 2.35, CITY), 0.3, 0.9);
    const asked = c.tilt;
    // Wheel all the way out to space...
    for (let i = 0; i < 40; i++) c = zoomBy(WGS84, c, 1.4);
    expect(effectiveTilt(c)).toBe(0);
    // ...and back down to the city: the tilt comes back by itself.
    for (let i = 0; i < 40 && c.range > CITY; i++) c = zoomBy(WGS84, c, 1 / 1.4, { lat: 48.85, lon: 2.35 });
    expect(effectiveTilt(c)).toBeCloseTo(asked, 9);
    // Held Q (down) and E (up) do the same.
    let k = c;
    const q = new Set(['KeyE']);
    for (let i = 0; i < 400; i++) k = heldStep(WGS84, k, q, false, 1 / 30, 900, 1000);
    expect(effectiveTilt(k)).toBe(0);
    const d = new Set(['KeyQ']);
    for (let i = 0; i < 400 && k.range > CITY; i++) k = heldStep(WGS84, k, d, false, 1 / 30, 900, 1000);
    expect(effectiveTilt(k)).toBeCloseTo(asked, 9);
  });

  it('starts from the shown tilt when tipped at a height that limits it, and flights keep the tilt', () => {
    // Asked 80 degrees, shown less from high up: tipping back starts from what is shown, at once.
    const high = { ...viewOf(0, 0, 3_000_000), tilt: (80 * Math.PI) / 180 };
    const shown = effectiveTilt(high);
    expect(shown).toBeLessThan(high.tilt);
    expect(orbitBy(high, 0, -0.1).tilt).toBeCloseTo(shown - 0.1, 9);
    // A flight between two tilted views stays tilted all the way (from high up only as much as the height allows).
    const a = { ...viewOf(48.85, 2.35, CITY), tilt: 1 };
    const b = { ...viewOf(40.7, -74, CITY), tilt: 1 };
    for (const t of [0, 0.25, 0.5, 0.75, 1]) expect(flight(WGS84, a, b, t).tilt).toBeCloseTo(1, 9);
    expect(effectiveTilt(flight(WGS84, a, b, 1))).toBeCloseTo(1, 9);
  });

  it('has the same keys as the other tabs: Shift+W tilts, O looks down, I tilts into 3D, R resets', () => {
    const c = viewOf(48.85, 2.35, CITY);
    const tilted = heldStep(WGS84, c, new Set(['KeyW']), true, 0.5, 900, 1000);
    expect(deg(tilted.tilt)).toBeCloseTo(22.5, 6);
    expect(tilted.lat).toBe(c.lat);
    // W alone moves the map forward (north at heading 0), never tilts.
    const moved = heldStep(WGS84, c, new Set(['KeyW']), false, 0.5, 900, 1000);
    expect(moved.lat).toBeGreaterThan(c.lat);
    expect(moved.tilt).toBe(0);
    expect(keyAction({ code: 'KeyO', key: 'o', shiftKey: false })).toBe('top');
    expect(keyAction({ code: 'KeyI', key: 'i', shiftKey: false })).toBe('oblique');
    expect(keyAction({ code: 'KeyR', key: 'r', shiftKey: false })).toBe('reset');
    expect(keyAction({ code: 'KeyF', key: 'F', shiftKey: true })).toBe('earth');
    expect(keyAction({ code: 'KeyN', key: 'n', shiftKey: false })).toBe(null);
    expect(viewKey({ ...c, tilt: 1, heading: 2 }, 'top', 'terrain')).toMatchObject({ tilt: 0, heading: 0 });
    expect(viewKey(c, 'oblique', 'map').tilt).toBe(OBLIQUE_TILT);
    expect(viewKey({ ...c, heading: 2 }, 'reset', 'buildings')).toMatchObject({ tilt: OBLIQUE_TILT, heading: 0 });
    expect(viewKey({ ...c, tilt: 1 }, 'reset', 'map').tilt).toBe(0);
  });
});
