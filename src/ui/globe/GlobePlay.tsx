import { num, t, useLang } from '../../i18n';
import { playPaths } from '../../globe/layerActions';
import { REPLAY_SPEEDS, useGlobeLayers } from '../../globe/layerStore';

/** The replay of the paths on the World map: play, where the clock is, how fast, and how much path stays behind. */

/** A moment of the data: the time of day (UTC) when it has one, else the time since its start. */
export function momentText(s: number, from: number, to: number): string {
  if (from > 1e8) {
    const d = new Date(s * 1000).toISOString();
    return to - from > 90_000 ? `${d.slice(0, 10)} ${d.slice(11, 16)}` : d.slice(11, 19);
  }
  const x = Math.max(0, Math.floor(s - from));
  const two = (n: number) => String(n).padStart(2, '0');
  return x >= 3600 ? `${Math.floor(x / 3600)}:${two(Math.floor(x / 60) % 60)}:${two(x % 60)}` : `${Math.floor(x / 60)}:${two(x % 60)}`;
}

export function GlobePlay() {
  useLang();
  const tracks = useGlobeLayers((s) => s.tracks);
  const mode = useGlobeLayers((s) => s.mode);
  const r = useGlobeLayers((s) => s.replay);
  if (!tracks || mode !== 'paths') return null;
  const { from, to, base } = tracks.info;
  const patch = (p: Partial<NonNullable<typeof r>>) => r && useGlobeLayers.getState().set({ replay: { ...r, ...p } });
  const playing = !!r?.playing;
  const trails = [...new Set([30, 60, 300, 900, 3600, ...(r && r.trail > 0 ? [r.trail] : [])])].sort((a, b) => a - b);
  const ago = (s: number) => (s < 60 ? t('globe.play.seconds', { n: num(s) }) : t('globe.paths.minutes', { n: num(s / 60) }));
  return (
    <div className="globe-play" role="group" aria-label={t('globe.play.title')}>
      <button type="button" className="globe-play-go" aria-pressed={playing} title={t(playing ? 'globe.play.pause' : 'globe.play.go')} aria-label={t(playing ? 'globe.play.pause' : 'globe.play.go')} data-usage="globe:play" onClick={() => playPaths()}>
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
          <path d={playing ? 'M3 2h3v10H3zM8 2h3v10H8z' : 'M3 1.5v11l9-5.5z'} fill="currentColor" />
        </svg>
      </button>
      {!r ? (
        <span>{t('globe.play.title')}</span>
      ) : (
        <>
          <output>{momentText(r.at, Math.max(from, base), to)}</output>
          <input type="range" min={from} max={to} step={Math.max(0.1, (to - from) / 5000)} value={r.at} aria-label={t('globe.play.when')} aria-valuetext={momentText(r.at, Math.max(from, base), to)} onChange={(e) => patch({ at: Number(e.target.value) })} />
          <select value={r.speed} title={t('globe.play.speed')} aria-label={t('globe.play.speed')} onChange={(e) => patch({ speed: Number(e.target.value) })}>
            {REPLAY_SPEEDS.map((x) => (
              <option key={x} value={x}>
                {num(x)}×
              </option>
            ))}
          </select>
          <select value={r.trail} title={t('globe.play.trail')} aria-label={t('globe.play.trail')} onChange={(e) => patch({ trail: Number(e.target.value) })}>
            {trails.map((x) => (
              <option key={x} value={x}>
                {ago(x)}
              </option>
            ))}
            <option value={0}>{t('globe.play.trailAll')}</option>
          </select>
          <button type="button" title={t('globe.play.stop')} aria-label={t('globe.play.stop')} data-usage="globe:playStop" onClick={() => useGlobeLayers.getState().set({ replay: null, hover: null })}>
            ×
          </button>
        </>
      )}
    </div>
  );
}
