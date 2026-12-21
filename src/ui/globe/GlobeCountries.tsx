import { useEffect, useMemo, useState } from 'react';
import { int, t, useLang } from '../../i18n';
import type { SetId } from '../../globe/data';
import type { RegionInfo } from '../../globe/dataHost';
import { findRegions } from '../../globe/findRegions';
import { needRegions } from '../../globe/layerActions';
import { pickColour, useGlobeLayers, type BaseLook } from '../../globe/layerStore';
import { useGlobeStore } from '../../globe/store';
import { Check, Segmented, Slider } from '../controls';

/** Countries, states and provinces on the World map: shown, found by name, picked; and the earth's own colours. */

const cssOf = (c: readonly number[]) => `rgb(${c.map((v) => Math.round(v * 255)).join(' ')})`;
const LIST_MAX = 120;

/** Flies to a region, from about high enough to see it whole. */
export function flyToRegion(r: RegionInfo): void {
  useGlobeStore.getState().flyTo(r.at[1], r.at[0], Math.max(3000, Math.min(16_000_000, Math.sqrt(r.area) * 2.4)));
}

/** A set's regions in the current language, asked for when first shown. */
export function useRegions(set: SetId, want: boolean): RegionInfo[] | undefined {
  const lang = useLang();
  const list = useGlobeLayers((s) => s.regions[set]);
  useEffect(() => {
    if (want) void needRegions(set);
  }, [set, lang, want]);
  return list;
}

export function GlobeCountryControls() {
  useLang();
  const c = useGlobeLayers((s) => s.countries);
  const picked = useGlobeLayers((s) => s.picked);
  const only = useGlobeLayers((s) => s.onlyPicked);
  const file = useGlobeLayers((s) => s.shapes);
  const { patchCountries, set } = useGlobeLayers.getState();
  const sets: Array<{ value: SetId; label: string }> = [
    { value: 'countries', label: t('globe.countries.set.countries') },
    { value: 'provinces', label: t('globe.countries.set.provinces') },
  ];
  if (file) sets.push({ value: 'file', label: t('globe.countries.set.file') });
  return (
    <>
      <Check label={t('globe.countries.show')} checked={c.show} onChange={(show) => patchCountries({ show })} />
      <Segmented value={c.set} options={sets} onChange={(v) => patchCountries({ set: v, show: true })} />
      <RegionList set={c.set} />
      {picked.length > 0 && (
        <>
          <Check label={t('globe.countries.only')} checked={only} onChange={(onlyPicked) => set({ onlyPicked })} />
          <button type="button" data-usage="globe:unpick" onClick={() => set({ picked: [] })}>
            {t('globe.countries.clear')}
          </button>
        </>
      )}
      <Slider label={t('globe.countries.fill')} value={c.fill} min={0} max={1} format={(v) => `${Math.round(v * 100)} %`} onChange={(v) => patchCountries({ fill: Math.max(0, Math.min(1, v)) })} />
      <Slider label={t('globe.countries.line')} value={c.lineWidth} min={0.5} max={6} step={0.1} onChange={(v) => patchCountries({ lineWidth: Math.max(0.25, Math.min(20, v)) })} />
      <p className="hint">{t('globe.countries.note')}</p>
    </>
  );
}

function RegionList({ set }: { set: SetId }) {
  const lang = useLang();
  const list = useRegions(set, true);
  const picked = useGlobeLayers((s) => s.picked);
  const [text, setText] = useState('');
  const sorted = useMemo(() => {
    const by = new Intl.Collator(lang);
    return [...(list ?? [])].sort((a, b) => by.compare(a.name, b.name));
  }, [list, lang]);
  const found = useMemo(() => findRegions(sorted, text), [sorted, text]);
  // The picked ones stay on top, in the order they were picked.
  const byId = useMemo(() => new Map(sorted.map((r) => [r.id, r])), [sorted]);
  const top = text ? [] : picked.map((id) => byId.get(id)).filter((r): r is RegionInfo => !!r);
  const rest = text ? found : found.filter((r) => !picked.includes(r.id));
  const all = [...top, ...rest];
  const label = set === 'countries' ? t('globe.countries.search') : t('globe.countries.searchProvince');
  const pick = (r: RegionInfo) => {
    const s = useGlobeLayers.getState();
    if (!s.countries.show) s.patchCountries({ show: true });
    s.togglePick(r.id);
  };
  return (
    <div className="globe-regions">
      <input
        type="search"
        value={text}
        placeholder={label}
        aria-label={label}
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || !found.length || !text) return;
          e.preventDefault();
          if (!picked.includes(found[0].id)) pick(found[0]);
          flyToRegion(found[0]);
          setText('');
        }}
      />
      <ul>
        {all.slice(0, LIST_MAX).map((r) => {
          const at = picked.indexOf(r.id);
          return (
            <li key={r.id}>
              <button type="button" className={`globe-region${at >= 0 ? ' on' : ''}`} aria-pressed={at >= 0} onClick={() => pick(r)}>
                <i style={{ background: at >= 0 ? cssOf(pickColour(at)) : undefined }} />
                <span>{r.name}</span>
              </button>
              <button type="button" className="globe-region-fly" title={t('globe.countries.fly', { name: r.name })} aria-label={t('globe.countries.fly', { name: r.name })} onClick={() => flyToRegion(r)}>
                ⌖
              </button>
            </li>
          );
        })}
      </ul>
      {list && !found.length && <p className="hint">{t('globe.countries.none')}</p>}
      {all.length > LIST_MAX && <p className="hint">{t('globe.countries.more', { n: int(all.length - LIST_MAX) })}</p>}
    </div>
  );
}

/** The picked regions as small tags with their colour; a click lets one go. */
export function PickedTags() {
  const set = useGlobeLayers((s) => s.countries.set);
  const picked = useGlobeLayers((s) => s.picked);
  const list = useRegions(set, picked.length > 0);
  if (!picked.length) return null;
  return (
    <div className="globe-tags">
      {picked.map((id, i) => (
        <button key={id} type="button" title={t('globe.hover.unpick')} onClick={() => useGlobeLayers.getState().togglePick(id)}>
          <i style={{ background: cssOf(pickColour(i)) }} />
          {list?.find((r) => r.id === id)?.name ?? id}
          <span aria-hidden="true"> ×</span>
        </button>
      ))}
    </div>
  );
}

/** Natural, dark or quiet: also over the view itself. */
export function GlobeBasePicker() {
  useLang();
  const base = useGlobeLayers((s) => s.base);
  const looks: Array<{ value: BaseLook; label: string; title: string }> = [
    { value: 'normal', label: t('globe.base.normal'), title: t('globe.base.normalTitle') },
    { value: 'dark', label: t('globe.base.dark'), title: t('globe.base.darkTitle') },
    { value: 'quiet', label: t('globe.base.quiet'), title: t('globe.base.quietTitle') },
  ];
  return <Segmented value={base} options={looks} onChange={(v) => useGlobeLayers.getState().set({ base: v })} />;
}

export function GlobeBaseControls() {
  useLang();
  const air = useGlobeLayers((s) => s.atmosphere);
  const names = useGlobeLayers((s) => s.names);
  const { set } = useGlobeLayers.getState();
  return (
    <>
      <div className="field">
        <div className="label">
          <span>{t('globe.base.title')}</span>
        </div>
        <GlobeBasePicker />
      </div>
      <Check label={t('globe.base.names')} checked={names} onChange={(v) => set({ names: v })} />
      <Check label={t('globe.base.air')} title={t('globe.base.airTitle')} checked={air} onChange={(v) => set({ atmosphere: v })} />
    </>
  );
}
