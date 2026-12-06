/**
 * Works out tracks' flight data off the main thread (`flight.ts`,
 * `requestFlightSeries`): the main thread gathers a track's samples, this
 * derives speeds, loads and angles from them and sends the series back.
 */
import { deriveSeries, type FlightSeries, type TrackInput } from './flight';

self.onmessage = (e: MessageEvent<{ id: number; input: TrackInput }>) => {
  const { id, input } = e.data;
  let series: FlightSeries | null = null;
  try {
    series = deriveSeries(input);
  } catch (err) {
    console.error(err);
  }
  // Each buffer once: a series' values can share one array (heading and course without a heading column).
  const buffers = new Set<ArrayBuffer>();
  if (series) {
    for (const a of [series.rows, series.time, series.x, series.y, series.z, ...Object.values(series.values)]) buffers.add(a.buffer as ArrayBuffer);
  }
  (self as unknown as Worker).postMessage({ id, series }, [...buffers]);
};
