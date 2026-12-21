/**
 * Writes a story to a video, a frame at a time: each is drawn only once its
 * tiles, columns and totals are there, however long that takes, so the film
 * is smooth whatever the connection. The files are the ones a camera path is
 * written to (`src/render/record.ts`).
 */

import { t, list } from '../i18n';
import { muxMp4 } from '../render/mp4';
import { codecsFor, type VideoContainer } from '../render/record';
import { muxWebM, type EncodedFrame } from '../render/webm';
import { storySeconds } from './story';
import { useStory } from './storyStore';

export interface StoryVideo {
  blob: Blob;
  ext: VideoContainer;
  frames: number;
  /** Frames for which not everything was loaded in time. */
  late: number;
}

export async function recordStory(o: { container: VideoContainer; width: number; height: number; fps: number; signal: AbortSignal }): Promise<StoryVideo> {
  if (typeof VideoEncoder === 'undefined') throw new Error(t('render.record.noEncoder', { encoder: 'VideoEncoder', api: 'WebCodecs' }));
  const { stage, story } = useStory.getState();
  if (!stage || !story.steps.length) throw new Error(t('globe.story.none'));
  const { width, height, fps } = o;
  const seconds = storySeconds(story);
  const total = Math.max(1, Math.round(seconds * fps));
  // Moving pictures of a whole earth are full of fine detail: a generous rate.
  const bitrate = Math.round(width * height * fps * 0.16);
  let chosen: { codec: string; container: string; avc: boolean } | null = null;
  for (const c of codecsFor(o.container, width, height, fps)) {
    if ((await VideoEncoder.isConfigSupported({ codec: c.codec, width, height, bitrate, framerate: fps }).catch(() => null))?.supported) {
      chosen = c;
      break;
    }
  }
  if (!chosen) throw new Error(t('render.record.noCodec', { codecs: list(o.container === 'mp4' ? ['H.264'] : ['VP9', 'VP8']) }));
  const encoded: EncodedFrame[] = [];
  let avcC: Uint8Array | null = null;
  let failed: Error | null = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      const d = meta?.decoderConfig?.description;
      if (d && !avcC) avcC = d instanceof ArrayBuffer ? new Uint8Array(d.slice(0)) : new Uint8Array((d as ArrayBufferView).buffer as ArrayBuffer, (d as ArrayBufferView).byteOffset, (d as ArrayBufferView).byteLength).slice();
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      encoded.push({ data, timeMs: chunk.timestamp / 1000, keyframe: chunk.type === 'key' });
    },
    error: (e) => (failed = e instanceof Error ? e : new Error(String(e))),
  });
  let late = 0;
  try {
    encoder.configure({ codec: chosen.codec, width, height, bitrate, framerate: fps, latencyMode: 'quality', ...(chosen.avc ? { avc: { format: 'avc' as const } } : {}) });
    for (let i = 0; i < total; i++) {
      if (o.signal.aborted) throw new DOMException(t('render.record.cancelled'), 'AbortError');
      if (failed) throw failed;
      const p = await stage.picture(Math.min(seconds - 1e-3, i / fps), width, height);
      if (p.late) late++;
      const frame = new VideoFrame(p.canvas, { timestamp: Math.round((i / fps) * 1e6), duration: Math.round(1e6 / fps) });
      encoder.encode(frame, { keyFrame: i % (fps * 2) === 0 });
      frame.close();
      useStory.getState().set({ recording: { frame: i + 1, total, late } });
      // Not more in hand than the encoder keeps up with.
      while (encoder.encodeQueueSize > 8) await new Promise((r) => setTimeout(r, 4));
    }
    await encoder.flush();
    if (failed) throw failed;
    let blob: Blob;
    if (o.container === 'mp4') {
      if (!avcC) throw new Error(t('analysis.video.noAvcConfig'));
      blob = muxMp4({ frames: encoded, width, height, fps, avcC });
    } else blob = muxWebM({ frames: encoded, width, height, frameMs: 1000 / fps, codec: chosen.container, docType: 'webm', codecPrivate: null });
    return { blob, ext: o.container, frames: total, late };
  } finally {
    stage.done();
    if (encoder.state !== 'closed') encoder.close();
    useStory.getState().set({ recording: null });
  }
}
