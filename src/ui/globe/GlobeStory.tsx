import { useEffect, useRef, useState } from 'react';
import { num, t, useLang } from '../../i18n';
import type { GlobeCamera } from '../../globe/camera';
import { sampleStory } from '../../globe/sampleStory';
import { useGlobeLayers } from '../../globe/layerStore';
import { EMPTY_STORY, lookOf, readStory, startOf, storySeconds, whenIs, writeStory, type StoryStep } from '../../globe/story';
import { playStory, showStep, useStory } from '../../globe/storyStore';
import { recordStory } from '../../globe/storyVideo';
import { downloadBlob } from '../../volumes/export';
import type { VideoContainer } from '../../render/record';
import { Check, Segmented, Slider } from '../controls';

/** The World map's story: saved views with words, played one after another or written to a video. */

const START: GlobeCamera = { lat: 30, lon: 10, height: 0, range: 18_000_000, heading: 0, tilt: 0 };
const SIZES: Array<[number, number]> = [[1280, 720], [1920, 1080], [2560, 1440], [3840, 2160], [1080, 1920]];

export function GlobeStoryControls() {
  useLang();
  const story = useStory((s) => s.story);
  const before = useStory((s) => s.before);
  const at = useStory((s) => s.at);
  const playing = useStory((s) => s.playing);
  const recording = useStory((s) => s.recording);
  const error = useStory((s) => s.error);
  const [size, setSize] = useState(1);
  const [fps, setFps] = useState(30);
  const [container, setContainer] = useState<VideoContainer>('mp4');
  const [open, setOpen] = useState(-1);
  const file = useRef<HTMLInputElement>(null);
  const stop = useRef<AbortController | null>(null);
  const { patch, patchStep, set, replace, goBack } = useStory.getState();
  const { steps } = story;
  const now = at === null ? -1 : whenIs(story, at).step;
  const capture = (): Pick<StoryStep, 'camera' | 'look'> => ({ camera: useStory.getState().stage?.camera() ?? START, look: lookOf(useGlobeLayers.getState()) });
  const add = () => {
    patch({ steps: [...steps, { title: '', text: '', travel: 4, stay: 4, labels: [], ...capture() }] });
    setOpen(steps.length);
  };
  const move = (i: number, by: number) => {
    const n = [...steps];
    const [x] = n.splice(i, 1);
    n.splice(i + by, 0, x);
    patch({ steps: n });
    setOpen(i + by);
  };
  const film = async () => {
    stop.current = new AbortController();
    set({ error: null });
    try {
      const [width, height] = SIZES[size];
      const v = await recordStory({ container, width, height, fps, signal: stop.current.signal });
      downloadBlob(`globe-story.${v.ext}`, v.blob);
      if (v.late) set({ error: t('globe.story.late', { n: v.late, total: v.frames }) });
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      stop.current = null;
    }
  };
  if (recording) {
    return (
      <>
        <p className="hint" role="status">
          {t('globe.story.filming', { frame: recording.frame, total: recording.total })}
        </p>
        <progress value={recording.frame} max={recording.total} />
        <button type="button" onClick={() => stop.current?.abort()}>
          {t('globe.area.cancel')}
        </button>
      </>
    );
  }
  return (
    <>
      <p className="hint">{t('globe.story.hint')}</p>
      <div className="row globe-buttons">
        <button type="button" data-usage="globe:storyAdd" onClick={add}>
          {t('globe.story.add')}
        </button>
        <button type="button" disabled={!steps.length} data-usage="globe:storyPlay" onClick={() => (playing ? set({ playing: false }) : playStory())}>
          {t(playing ? 'globe.play.pause' : 'globe.play.go')}
        </button>
        {at !== null && (
          <button type="button" data-usage="globe:storyStop" onClick={() => set({ at: null, playing: false })}>
            {t('globe.story.leave')}
          </button>
        )}
        {!steps.length && (
          <button type="button" title={t('globe.story.exampleTitle')} data-usage="globe:storyExample" onClick={() => void sampleStory()}>
            {t('globe.story.example')}
          </button>
        )}
      </div>
      <ol className="globe-steps">
        {steps.map((s, i) => (
          <li key={i} className={i === now ? 'on' : ''}>
            <div className="globe-step-head">
              <button type="button" aria-expanded={open === i} onClick={() => setOpen(open === i ? -1 : i)}>
                {num(i + 1)}. {s.title || t('globe.story.untitled')}
              </button>
              <button type="button" className="globe-region-fly" title={t('globe.story.show')} aria-label={t('globe.story.show')} onClick={() => showStep(i)}>
                ⌖
              </button>
            </div>
            {open === i && (
              <div className="globe-step">
                <input type="text" className="globe-wide" value={s.title} placeholder={t('globe.story.title')} aria-label={t('globe.story.title')} onChange={(e) => patchStep(i, { title: e.target.value })} />
                <textarea rows={3} className="globe-wide" value={s.text} placeholder={t('globe.story.text')} aria-label={t('globe.story.text')} onChange={(e) => patchStep(i, { text: e.target.value })} />
                <p className="hint">{t('globe.story.fill', { total: '{total}', share: '{share}' })}</p>
                {i > 0 && <Slider label={t('globe.story.travel')} value={s.travel} min={0.5} max={20} step={0.1} format={(v) => t('globe.play.seconds', { n: num(v, 1) })} onChange={(v) => patchStep(i, { travel: Math.max(0.1, v) })} />}
                <Slider label={t('globe.story.stay')} value={s.stay} min={0.5} max={30} step={0.1} format={(v) => t('globe.play.seconds', { n: num(v, 1) })} onChange={(v) => patchStep(i, { stay: Math.max(0.1, v) })} />
                {s.labels.map((l, k) => (
                  <div className="row" key={k}>
                    <input type="text" value={l.text} placeholder={t('globe.story.label')} aria-label={t('globe.story.label')} onChange={(e) => patchStep(i, { labels: s.labels.map((x, q) => (q === k ? { ...x, text: e.target.value } : x)) })} />
                    <button type="button" title={t('globe.story.drop')} aria-label={t('globe.story.drop')} onClick={() => patchStep(i, { labels: s.labels.filter((_, q) => q !== k) })}>
                      ×
                    </button>
                  </div>
                ))}
                <div className="row globe-buttons">
                  <button type="button" title={t('globe.story.labelTitle')} onClick={() => {
                      const { lat, lon } = useStory.getState().stage?.camera() ?? START;
                      patchStep(i, { labels: [...s.labels, { text: '', lat, lon }] });
                    }}>
                    {t('globe.story.labelAdd')}
                  </button>
                  <button type="button" onClick={() => patchStep(i, capture())}>
                    {t('globe.story.retake')}
                  </button>
                  <button type="button" disabled={i === 0} aria-label={t('globe.story.earlier')} title={t('globe.story.earlier')} onClick={() => move(i, -1)}>
                    ↑
                  </button>
                  <button type="button" disabled={i === steps.length - 1} aria-label={t('globe.story.later')} title={t('globe.story.later')} onClick={() => move(i, 1)}>
                    ↓
                  </button>
                  <button type="button" onClick={() => patch({ steps: steps.filter((_, k) => k !== i) })}>
                    {t('globe.story.drop')}
                  </button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ol>
      {steps.length > 0 && (
        <>
          <Check label={t('globe.story.total')} checked={story.total} onChange={(total) => patch({ total })} />
          <input type="text" className="globe-wide" value={story.source} placeholder={t('globe.story.source')} aria-label={t('globe.story.source')} onChange={(e) => patch({ source: e.target.value })} />
          <div className="field">
            <div className="label">
              <span>{t('globe.story.video')}</span>
              <span className="val">{t('globe.play.seconds', { n: num(storySeconds(story), 1) })}</span>
            </div>
            <div className="row">
              <select value={size} aria-label={t('globe.story.size')} onChange={(e) => setSize(Number(e.target.value))}>
                {SIZES.map(([w, h], i) => (
                  <option key={i} value={i}>
                    {w} × {h}
                  </option>
                ))}
              </select>
              <select value={fps} aria-label={t('globe.story.fps')} onChange={(e) => setFps(Number(e.target.value))}>
                {[24, 30, 60].map((x) => (
                  <option key={x} value={x}>
                    {t('globe.story.perSecond', { n: x })}
                  </option>
                ))}
              </select>
              <Segmented value={container} options={[{ value: 'mp4', label: 'MP4' }, { value: 'webm', label: 'WebM' }]} onChange={setContainer} />
            </div>
          </div>
          <div className="row globe-buttons">
            <button type="button" data-usage="globe:storyVideo" onClick={() => void film()}>
              {t('globe.story.film')}
            </button>
            <button type="button" data-usage="globe:storySave" onClick={() => downloadBlob('globe-story.json', new Blob([writeStory(story)], { type: 'application/json' }))}>
              {t('globe.story.save')}
            </button>
          </div>
        </>
      )}
      <div className="row globe-buttons">
        <button type="button" data-usage="globe:storyOpen" onClick={() => file.current?.click()}>
          {t('globe.story.open')}
        </button>
        {steps.length > 0 && (
          <button type="button" data-usage="globe:storyNew" onClick={() => replace(EMPTY_STORY)}>
            {t('globe.story.new')}
          </button>
        )}
        {before && (
          <button type="button" data-usage="globe:storyBack" onClick={goBack}>
            {t('tactics.undo')}
          </button>
        )}
      </div>
      <input
        ref={file}
        type="file"
        accept=".json,application/json"
        style={{ display: 'none' }}
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          const s = readStory(await f.text(), lookOf(useGlobeLayers.getState()));
          if (s) replace(s);
          else set({ error: t('globe.story.unreadable') });
        }}
      />
      {error && <p className="hint bad">{error}</p>}
    </>
  );
}

/** Over the view while a story shows: only what is needed to go through it. */
export function StoryBar() {
  useLang();
  const { story, at, playing, recording, set } = useStory();
  const step = at === null ? 0 : whenIs(story, at).step;
  // Space goes on or pauses, the arrows go step by step, Esc leaves: as in a slide show.
  useEffect(() => {
    if (recording) return;
    const on = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest('input, textarea, select')) return;
      if (e.key === 'Escape') set({ at: null, playing: false });
      else if (e.key === ' ') playing ? set({ playing: false }) : playStory();
      else if (e.key === 'ArrowRight' && step < story.steps.length - 1) showStep(step + 1);
      else if (e.key === 'ArrowLeft') showStep(Math.max(0, step - 1));
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [playing, recording, step, story, set]);
  if (recording) return null;
  const end = storySeconds(story);
  return (
    <div className="globe-play globe-story" role="group" aria-label={t('globe.story.name')}>
      <button type="button" className="globe-play-go" aria-label={t(playing ? 'globe.play.pause' : 'globe.play.go')} title={t(playing ? 'globe.play.pause' : 'globe.play.go')} onClick={() => (playing ? set({ playing: false }) : playStory())}>
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
          <path d={playing ? 'M3 2h3v10H3zM8 2h3v10H8z' : 'M3 1.5v11l9-5.5z'} fill="currentColor" />
        </svg>
      </button>
      <span className="globe-dots">
        {story.steps.map((s, i) => (
          <button key={i} type="button" className={i === step ? 'on' : ''} title={s.title || String(i + 1)} aria-label={s.title || String(i + 1)} onClick={() => set({ at: Math.min(end, startOf(story, i)), playing: false })} />
        ))}
      </span>
      <button type="button" title={t('globe.story.leave')} aria-label={t('globe.story.leave')} onClick={() => set({ at: null, playing: false })}>
        ×
      </button>
    </div>
  );
}
