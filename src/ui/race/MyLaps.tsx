import { useEffect, useMemo, useState } from 'react';
import { fetchMyLaps, lapsToLoad, lookForMyLaps, useMyLaps, type MyCar, type MyCourse } from '../../race/myLaps';
import { formatLapTime } from '../../race/lap';
import type { Engine } from '../../render/engine';
import { useRaceStore } from '../../state/raceStore';
import { shortWhen, t } from '../../i18n';
import { loadLapFiles } from './actions';

/** So many courses at once; the rest by the search or one click. */
const FIRST = 12;

const words = (s: string) => s.toLocaleLowerCase().split(/\s+/).filter(Boolean);
const hits = (text: string, wanted: string[]) => wanted.every((w) => text.toLocaleLowerCase().includes(w));

/** The courses and cars that fit what was typed; a course found by its own name keeps all its cars. */
export function findLaps(courses: readonly MyCourse[], typed: string): MyCourse[] {
  const wanted = words(typed);
  if (!wanted.length) return [...courses];
  return courses.flatMap((c) => {
    if (hits(c.name, wanted)) return [c];
    const cars = c.cars.filter((x) => hits(`${c.name} ${x.name} ${x.cls}`, wanted));
    return cars.length ? [{ ...c, cars }] : [];
  });
}

/** The laps recorded on this computer, by course and car: one click loads a car's last lap and its quickest ones. */
export function MyLaps({ engine }: { engine: Engine | null }) {
  const { courses } = useMyLaps();
  const loaded = useRaceStore((s) => s.laps.length);
  const [typed, setTyped] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<{ done: number; count: number } | null>(null);
  // Folded away by itself once laps are loaded, until asked for again.
  const [shown, setShown] = useState<boolean | null>(null);
  useEffect(() => {
    void lookForMyLaps();
    const again = () => void lookForMyLaps();
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, []);
  const found = useMemo(() => findLaps(courses, typed), [courses, typed]);
  if (!courses.length) return null;
  const load = async (car: MyCar) => {
    const laps = lapsToLoad(car);
    setBusy({ done: 0, count: laps.length });
    try {
      const files = await fetchMyLaps(laps, (done) => setBusy({ done, count: laps.length }));
      const store = useRaceStore.getState();
      store.clearLaps();
      await loadLapFiles(files, () => engine?.frameDataset(true));
      // All of them count; drawn are the one driven last and the quickest, or eight cards would lie over the track.
      const got = useRaceStore.getState().laps;
      if (got.length > 2) store.showLaps([got[0].id, got.reduce((x, y) => (y.seconds < x.seconds ? y : x)).id]);
      if (got.length) store.setFocus(got[0].id);
      setShown(false);
    } catch (e) {
      useRaceStore.getState().setError(t('race.ui.mine.failed', { file: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(null);
    }
  };
  const searching = typed.trim() !== '';
  const list = all || searching ? found.slice(0, 200) : found.slice(0, FIRST);
  return (
    <details className="my-laps" open={shown ?? loaded === 0} onToggle={(e) => setShown(e.currentTarget.open)}>
      <summary>{t('race.ui.mine.title')}</summary>
      <div className="hint">{t('race.ui.mine.hint')}</div>
      <input type="search" value={typed} placeholder={t('race.ui.mine.search')} aria-label={t('race.ui.mine.search')} onChange={(e) => setTyped(e.target.value)} />
      {busy && (
        <div className="row" role="status">
          <progress max={busy.count} value={busy.done} aria-label={t('race.ui.mine.title')} style={{ flex: 1 }} />
          <span>{t('race.ui.mine.loading', busy)}</span>
        </div>
      )}
      <div className="my-courses">
        {list.map((c) => {
          const isOpen = open === c.key || (searching && found.length <= 3);
          return (
            <div key={c.key}>
              <button className="my-course" aria-expanded={isOpen} onClick={() => setOpen(open === c.key ? null : c.key)}>
                <span>{c.name || t('race.ui.mine.unnamed')}</span>
                <span className="hint">
                  {t('race.ui.laps.courseLaps', { count: c.cars.reduce((a, x) => a + x.laps.length, 0) })} · {shortWhen(c.when)}
                </span>
              </button>
              {isOpen &&
                c.cars.map((x) => (
                  <button key={x.key} className="my-car" disabled={busy !== null} onClick={() => void load(x)}>
                    <span>
                      {x.cls && <span className="class-tag">{x.cls}</span>} {x.name || t('race.ui.mine.unnamedCar')}
                    </span>
                    <span className="hint">
                      {t('race.ui.laps.courseLaps', { count: x.laps.length })}
                      {x.best !== undefined && <> · {t('race.ui.mine.best', { time: formatLapTime(x.best) })}</>} · {shortWhen(x.when)}
                    </span>
                  </button>
                ))}
            </div>
          );
        })}
        {!list.length && <div className="hint">{t('race.ui.mine.none')}</div>}
      </div>
      {!all && !searching && found.length > FIRST && (
        <button className="link" onClick={() => setAll(true)}>
          {t('race.ui.mine.all', { count: found.length })}
        </button>
      )}
    </details>
  );
}
