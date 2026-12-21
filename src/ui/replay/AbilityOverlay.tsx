import { useRef } from 'react';
import { catalogItem, catalogName } from '../../figures/unitcatalog';
import { abilityIcon } from '../../figures/clips';
import { shownAt } from '../../match/abilityShown';
import { abilityUsesSoon } from '../../match/abilityUses';
import { statusAt, statusSpansSoon, type Status } from '../../match/statusSigns';
import { SCOPE_ALL, togetherKnown } from '../../match/together';
import { t } from '../../i18n';
import { useStore } from '../../state/store';
import { unitColor } from '../../render/colors';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { labelsFrom, labelsWanted, type WorldLabel } from '../../session/videoLabels';
import { nativeLabels } from '../../render/native/labels/layer';
import { circlePoints, factsOf, lineEnds, linePath, targetPerson, videoLine } from './abilityDraw';
import './abilityOverlay.css';

type Vec3 = readonly [number, number, number];

/** Most abilities drawn at once, the latest first: more cannot be read. */
const MOST = 40;
/** Signs drawn at once, and the most of one hero. */
const MOST_SIGNS = 40;
const SIGNS_EACH = 3;
/** A ring's corners for the members watching as video: each is a line of the 500 a message may hold. */
const VIDEO_CORNERS = 16;
/** Where a name and a sign stand to their hero's point. */
const OVER = 'translate(-50%, -260%)';
const UNDER = 'translate(-50%, 60%)';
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
  const places = useRef<HTMLDivElement>(null);

  useAnimationFrame(() => {
    if (!engine || !dataset || !svg.current || !names.current || !signs.current || !places.current) return;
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
    // Every line and word by its place in the world: the page projects it, the native viewport and the members
    // watching as video (`videoLabels.ts`) place it with the camera of their own picture.
    const wanted = labelsWanted();
    const said: WorldLabel[] = [];
    // After the words: a message holds 500 labels, and what is cut then is a ring, not a name.
    const lines: WorldLabel[] = [];
    const paths: { d: string; cls: string; colour: string; ends: number[] }[] = [];
    const line = (points: readonly Vec3[], cls: string, colour: string) => {
      const d = linePath(project, points);
      if (d) paths.push({ d, cls, colour, ends: lineEnds(points) });
    };
    const sayLine = (points: readonly Vec3[], colour: string, dash = '') => {
      if (wanted) lines.push(...videoLine(points, colour, dash));
    };
    const marks: { x: number; y: number; w: Vec3; colour: string }[] = [];
    const texts = new Map<number, { x: number; y: number; w: Vec3; words: string[]; colour: string; icon?: string }>();
    for (const s of shown) {
      const u = s.use;
      const colour = `rgb(${unitColor(dataset, u.person).map((c) => Math.round(255 * c)).join(' ')})`;
      if (u.placeRow >= 0) {
        const at = [dataset.px[u.placeRow], dataset.py[u.placeRow], dataset.pz[u.placeRow]] as const;
        if (s.radius !== null) {
          const part = s.phase === 'start' ? s.progress : 1;
          line(circlePoints(at, s.radius, part), `ability-area ability-${s.phase}`, colour);
          sayLine(circlePoints(at, s.radius, part, VIDEO_CORNERS), colour);
        } else {
          const p = project(...at);
          if (p) marks.push({ x: p.x, y: p.y, w: at, colour });
          if (wanted) said.push({ p: [...at], t: '+', g: 'ability-overlay', k: 'ability-place', tf: 'translate(-50%, -50%)', st: { color: colour } });
        }
      }
      const hero = tracks.get(u.person);
      if (!hero) continue;
      const from = project(hero.x, hero.y, hero.z);
      if (!from) continue;
      const target = tracks.get(targetPerson(dataset, u.target, catalogName));
      const w: Vec3 = [hero.x, hero.y, hero.z];
      if (target && s.phase !== 'start') {
        const both: Vec3[] = [w, [target.x, target.y, target.z]];
        line(both, 'ability-target', colour);
        sayLine(both, colour, '3 4');
      }
      const over = texts.get(u.person) ?? { x: from.x, y: from.y, w, words: [], colour };
      if (!over.words.includes(s.name)) over.words.push(s.name);
      // The latest ability's.
      over.icon = abilityIcon(u.ability);
      texts.set(u.person, over);
    }
    const states: { x: number; y: number; w: Vec3; dy: number; word: string; helps: boolean }[] = [];
    const spans = statusSpansSoon(dataset);
    if (spans?.size)
      for (const k of engine.liveTracks) {
        if (states.length >= MOST_SIGNS) break;
        if (scope !== SCOPE_ALL && of?.[k.person] !== scope) continue;
        const has = statusAt(spans.get(k.person), now).slice(0, SIGNS_EACH);
        const p = has.length ? project(k.x, k.y, k.z) : null;
        if (p) for (const [i, s] of has.entries()) states.push({ x: p.x, y: p.y + 16 * i, w: [k.x, k.y, k.z], dy: 16 * i, word: statusWord(s), helps: HELPS.has(s) });
      }
    fill(signs.current, states, () => document.createElement('div'), (el, p) => {
      el.className = p.helps ? 'ability-sign ability-helps' : 'ability-sign';
      if (el.textContent !== p.word) el.textContent = p.word;
      el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) ${UNDER}`;
      nativeLabels.anchor(el, ...p.w);
    });
    fill(svg.current, paths.filter((p) => p.d), () => document.createElementNS('http://www.w3.org/2000/svg', 'path'), (el, p) => {
      el.setAttribute('d', p.d);
      el.setAttribute('class', p.cls);
      el.style.color = p.colour;
      nativeLabels.segments(el, p.ends);
    });
    fill(places.current, marks, () => document.createElement('div'), (el, p) => {
      el.className = 'ability-place';
      if (!el.textContent) el.textContent = '+';
      el.style.color = p.colour;
      el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -50%)`;
      nativeLabels.anchor(el, ...p.w);
    });
    fill(names.current, [...texts.values()], () => document.createElement('div'), (el, p) => {
      el.className = 'ability-name';
      const words = p.words.slice(-2).join(' · ');
      const look = `${p.icon ?? ''}|${words}`;
      if (el.dataset.look !== look) {
        el.dataset.look = look;
        el.textContent = words;
        if (p.icon) {
          const img = document.createElement('img');
          img.src = p.icon;
          img.alt = '';
          // A pack whose file is gone: the name alone.
          img.onerror = () => img.remove();
          el.prepend(img);
        }
      }
      el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) ${OVER}`;
      el.style.borderColor = p.colour;
      nativeLabels.anchor(el, ...p.w);
    });
    if (wanted) {
      for (const p of texts.values()) said.push({ p: [...p.w], t: p.words.slice(-2).join(' · '), g: 'ability-overlay', k: 'ability-name', tf: OVER, st: { 'border-color': p.colour } });
      for (const p of states) said.push({ p: [...p.w], dy: p.dy, t: p.word, g: 'ability-overlay', k: p.helps ? 'ability-sign ability-helps' : 'ability-sign', tf: UNDER });
      labelsFrom('abilities', [...said, ...lines]);
    }
  }, on);

  if (!on) return null;
  return (
    <div className="ability-overlay" data-testid="ability-overlay" aria-hidden="true">
      <svg ref={svg} />
      <div ref={names} />
      <div ref={signs} />
      <div ref={places} />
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
