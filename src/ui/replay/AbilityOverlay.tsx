import { useRef } from 'react';
import { catalogItem, catalogName } from '../../figures/unitcatalog';
import { shownAt } from '../../match/abilityShown';
import { abilityUsesSoon } from '../../match/abilityUses';
import { statusAt, statusSpansSoon, type Status } from '../../match/statusSigns';
import { SCOPE_ALL, togetherKnown } from '../../match/together';
import { t } from '../../i18n';
import { useStore } from '../../state/store';
import { unitColor } from '../../render/colors';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { factsOf, groundCircle, targetPerson } from './abilityDraw';
import './abilityOverlay.css';

/** Most abilities drawn at once, the latest first: more cannot be read. */
const MOST = 40;
/** Signs drawn at once, and the most of one hero. */
const MOST_SIGNS = 40;
const SIGNS_EACH = 3;
const facts = (id: string) => factsOf(catalogItem(id));

/**
 * What the heroes do, over the view: the ability's name above its hero while it lasts, its area on the ground at the
 * game's own radius (a small mark where only the place is known), a dashed line to the unit it hit. Our own plain
 * shapes in the side's colour. Of many matches at once only the picked one's (`match/together.ts`), as explosions are.
 */
export function AbilityOverlay() {
  const engine = useEngine();
  const dataset = useStore((s) => s.dataset);
  const on = useStore((s) => s.mode === 'team' && s.team.weapons && s.team.abilities !== false && s.timeline.mode === 'play') && !!engine && !!dataset;
  const svg = useRef<SVGSVGElement>(null);
  const names = useRef<HTMLDivElement>(null);
  const signs = useRef<HTMLDivElement>(null);

  useAnimationFrame(() => {
    if (!engine || !dataset || !svg.current || !names.current || !signs.current) return;
    const uses = abilityUsesSoon(dataset);
    const now = engine.live.playhead;
    const scope = engine.effectsShown.scope;
    const of = togetherKnown(dataset)?.ofPerson;
    const session = useStore.getState().team.session;
    const shown = uses?.length
      ? shownAt(uses, now, facts)
          .filter(({ use: u }) => (scope === SCOPE_ALL || of?.[u.person] === scope) && (session < 0 || !dataset.sessionId || dataset.sessionId[u.row] === session))
          .slice(-MOST)
      : [];
    const tracks = new Map(engine.liveTracks.map((k) => [k.person, k]));
    const project = (x: number, y: number, z: number) => engine.project(x, y, z);
    const paths: { d: string; cls: string; colour: string }[] = [];
    const texts = new Map<number, { x: number; y: number; words: string[]; colour: string }>();
    for (const s of shown) {
      const u = s.use;
      const colour = `rgb(${unitColor(dataset, u.person).map((c) => Math.round(255 * c)).join(' ')})`;
      if (u.placeRow >= 0) {
        const at = [dataset.px[u.placeRow], dataset.py[u.placeRow], dataset.pz[u.placeRow]] as const;
        if (s.radius !== null) paths.push({ d: groundCircle(project, at, s.radius, s.phase === 'start' ? s.progress : 1), cls: `ability-area ability-${s.phase}`, colour });
        else {
          const p = project(...at);
          if (p) paths.push({ d: `M${p.x - 6} ${p.y}h12M${p.x} ${p.y - 6}v12`, cls: 'ability-place', colour });
        }
      }
      const hero = tracks.get(u.person);
      if (!hero) continue;
      const from = project(hero.x, hero.y, hero.z);
      if (!from) continue;
      const target = tracks.get(targetPerson(dataset, u.target, catalogName));
      const to = target && s.phase !== 'start' ? project(target.x, target.y, target.z) : null;
      if (to) paths.push({ d: `M${from.x} ${from.y}L${to.x} ${to.y}`, cls: 'ability-target', colour });
      const said = texts.get(u.person) ?? { x: from.x, y: from.y, words: [], colour };
      if (!said.words.includes(s.name)) said.words.push(s.name);
      texts.set(u.person, said);
    }
    const states: { x: number; y: number; word: string; helps: boolean }[] = [];
    const spans = statusSpansSoon(dataset);
    if (spans?.size)
      for (const k of engine.liveTracks) {
        if (states.length >= MOST_SIGNS) break;
        if (scope !== SCOPE_ALL && of?.[k.person] !== scope) continue;
        const has = statusAt(spans.get(k.person), now).slice(0, SIGNS_EACH);
        const p = has.length ? project(k.x, k.y, k.z) : null;
        if (p) for (const [i, s] of has.entries()) states.push({ x: p.x, y: p.y + 16 * i, word: statusWord(s), helps: HELPS.has(s) });
      }
    fill(signs.current, states, () => document.createElement('div'), (el, p) => {
      el.className = p.helps ? 'ability-sign ability-helps' : 'ability-sign';
      if (el.textContent !== p.word) el.textContent = p.word;
      el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, 60%)`;
    });
    fill(svg.current, paths.filter((p) => p.d), () => document.createElementNS('http://www.w3.org/2000/svg', 'path'), (el, p) => {
      el.setAttribute('d', p.d);
      el.setAttribute('class', p.cls);
      el.style.color = p.colour;
    });
    fill(names.current, [...texts.values()], () => document.createElement('div'), (el, p) => {
      el.className = 'ability-name';
      const words = p.words.slice(-2).join(' · ');
      if (el.textContent !== words) el.textContent = words;
      el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -260%)`;
      el.style.borderColor = p.colour;
    });
  }, on);

  if (!on) return null;
  return (
    <div className="ability-overlay" data-testid="ability-overlay" aria-hidden="true">
      <svg ref={svg} />
      <div ref={names} />
      <div ref={signs} />
    </div>
  );
}

/** A state's word; whether it holds the hero up or helps is the sign's colour. */
function statusWord(s: Status): string {
  switch (s) {
    case 'stunned': return t('effects.status.stunned');
    case 'silenced': return t('effects.status.silenced');
    case 'rooted': return t('effects.status.rooted');
    case 'disarmed': return t('effects.status.disarmed');
    case 'slowed': return t('effects.status.slowed');
    case 'shielded': return t('effects.status.shielded');
    case 'immune': return t('effects.status.immune');
    case 'invisible': return t('effects.status.invisible');
  }
}
const HELPS: ReadonlySet<Status> = new Set(['shielded', 'immune', 'invisible']);

/** One child an item, kept from frame to frame; what is left over is hidden, not thrown away. */
function fill<T, E extends HTMLElement | SVGElement>(host: Element, items: readonly T[], make: () => E, set: (el: E, item: T) => void): void {
  while (host.children.length < items.length) host.appendChild(make());
  for (let i = 0; i < host.children.length; i++) {
    const el = host.children[i] as E;
    const show = i < items.length;
    if (show) set(el, items[i]);
    el.style.display = show ? '' : 'none';
  }
}
