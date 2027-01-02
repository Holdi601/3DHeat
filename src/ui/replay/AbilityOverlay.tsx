import { useEffect, useRef } from 'react';
import { abilityIcon, toggleIds } from '../../figures/clips';
import { abilitiesNow, factsById } from '../../match/abilitiesNow';
import { abilityName } from '../../match/abilityShown';
import { placeOf } from '../../match/abilityUses';
import { matchOfRow } from '../../data/matchRows';
import { statusAt, statusSpansSoon, type Status } from '../../match/statusSigns';
import { modifierNames, modifierSpansSoon, togglesAt, togglesOfNames } from '../../match/toggles';
import { SCOPE_ALL, togetherKnown } from '../../match/together';
import { t } from '../../i18n';
import { useStore } from '../../state/store';
import { unitColor } from '../../render/colors';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { watchSize } from '../watchSize';
import { labelsFrom, labelsWanted, type WorldLabel } from '../../session/videoLabels';
import { nativeLabels } from '../../render/native/labels/layer';
import type { Written } from './abilityDraw';
import { labelRoom, TIER } from './labelRoom';
import './abilityOverlay.css';

type Vec3 = readonly [number, number, number];

/** Signs of one hero at once; more are counted. */
const SIGNS_EACH = 3;
/** About as wide as a letter of a name and of a sign, and what is round them, px. */
const NAME_W = [6.4, 16, 23];
const SIGN_W = [5.6, 12];
const ROW = 16;
/** Where a name and a sign stand to their hero's point. */
const OVER = 'translate(-50%, -260%)';
const UNDER = 'translate(-50%, 60%)';
/** Each modifier name's toggle ('' none), kept while the names and the packs' toggles stay. */
const toggleMemo = new WeakMap<readonly string[], { key: string; of: string[] }>();
function togglesOf(d: Parameters<typeof modifierNames>[0], toggles: readonly string[]): string[] {
  const names = modifierNames(d);
  const key = toggles.join('|');
  const hit = toggleMemo.get(names);
  if (hit?.key === key) return hit.of;
  const of = togglesOfNames(names, toggles);
  toggleMemo.set(names, { key, of });
  return of;
}

/**
 * What the heroes do, over the view: the ability's name above its hero while it lasts, its state's signs below, a mark
 * where only the place of an ability is known. The ground it covers, how far it reaches and its effect are drawn in
 * the world by the engine (`render/abilityFx.ts`). Of many matches at once only the picked one's
 * (`match/together.ts`), as explosions are.
 */
export function AbilityOverlay() {
  const engine = useEngine();
  const dataset = useStore((s) => s.dataset);
  const on = useStore((s) => s.mode === 'team' && s.team.abilities !== false && s.timeline.mode === 'play') && !!engine && !!dataset;
  const names = useRef<HTMLDivElement>(null);
  const signs = useRef<HTMLDivElement>(null);
  const places = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const size = useRef<{ w: number; h: number } | null>(null);
  useEffect(() => (root.current ? watchSize(root.current, size) : undefined), [on]);

  useAnimationFrame(() => {
    if (!engine || !dataset || !size.current || !names.current || !signs.current || !places.current) return;
    // Which parts are shown (`team.abilityNames` and the rest): each unless false.
    const team = useStore.getState().team;
    const showNames = team.abilityNames !== false;
    const showRings = team.abilityRings !== false;
    const showSigns = team.abilitySigns !== false;
    const now = engine.live.playhead;
    const scope = engine.effectsShown.scope;
    const of = togetherKnown(dataset)?.ofPerson;
    const session = useStore.getState().team.session;
    const shown = abilitiesNow(dataset, now, scope, session);
    // Made when an ability first asks: most frames of most games have none.
    let tracks: Map<number, (typeof engine.liveTracks)[number]> | null = null;
    const trackOf = (person: number) => (tracks ??= new Map(engine.liveTracks.map((k) => [k.person, k]))).get(person);
    const project = (x: number, y: number, z: number) => engine.project(x, y, z);
    const { w: width, h: height } = size.current;
    const eye = engine.cameraPose().position;
    const farOf = (w: Vec3) => Math.hypot(w[0] - eye.x, w[1] - eye.y, w[2] - eye.z);
    // Every line and word by its place in the world: the page projects it, the native viewport and the members
    // watching as video (`videoLabels.ts`) place it with the camera of their own picture.
    const wanted = labelsWanted();
    const said: WorldLabel[] = [];
    const marks: { x: number; y: number; w: Vec3; colour: string }[] = [];
    const texts = new Map<number, { x: number; y: number; at: Vec3; words: string[]; colour: string; icon?: string; off?: boolean }>();
    const teamColour = (person: number) => `rgb(${unitColor(dataset, person).map((c) => Math.round(255 * c)).join(' ')})`;
    for (const s of shown) {
      const u = s.use;
      const colour = teamColour(u.person);
      const caster = trackOf(u.person);
      // An area is drawn in the world; where only its place is known, a mark.
      const aimed = showRings && !s.area ? placeOf(dataset, u) : null;
      const at = aimed && project(...aimed);
      if (aimed && at) marks.push({ x: at.x, y: at.y, w: aimed, colour });
      if (aimed && wanted) said.push({ p: [...aimed], t: '+', g: 'ability-overlay', k: 'ability-place', tf: 'translate(-50%, -50%)', st: { color: colour } });
      if (!caster) continue;
      const from = project(caster.x, caster.y, caster.z);
      if (!from) continue;
      const w: Vec3 = [caster.x, caster.y, caster.z];
      const over = texts.get(u.person) ?? { x: from.x, y: from.y, at: w, words: [], colour };
      if (!over.words.includes(s.name)) over.words.push(s.name);
      // The latest ability's.
      over.icon = abilityIcon(u.ability);
      over.off = false;
      texts.set(u.person, over);
    }
    // Toggles and lasting states (a pack's `iconKinds`): their name and icon while on, greyed a moment after off.
    const mods = modifierSpansSoon(dataset);
    const toggles = toggleIds();
    if (mods?.size && toggles.length && showNames) {
      const toggleOf = togglesOf(dataset, toggles);
      for (const k of engine.liveTracks) {
        if (scope !== SCOPE_ALL && of?.[k.person] !== scope) continue;
        const now1 = togglesAt(mods.get(k.person), toggleOf, now, matchOfRow(dataset, k.row));
        if (!now1.length) continue;
        const over = texts.get(k.person) ?? { x: 0, y: 0, at: [k.x, k.y, k.z] as Vec3, words: [], colour: `rgb(${unitColor(dataset, k.person).map((c) => Math.round(255 * c)).join(' ')})`, off: true };
        for (const { ability, on } of now1) {
          const name = abilityName(ability, factsById);
          if (!over.words.includes(name)) over.words.push(name);
          if (on) over.off = false;
          over.icon = abilityIcon(ability) ?? over.icon;
        }
        texts.set(k.person, over);
      }
    }
    // Per hero its signs below and its ability's name above, placed with every other kind of word (`labelRoom.ts`):
    // the signs with the units' names first, the ability names after them, the nearest first; whatever would lie over
    // one written is counted at it.
    const has = new Map<number, Status[]>();
    const spans = statusSpansSoon(dataset);
    if (spans?.size && showSigns)
      for (const k of engine.liveTracks) {
        if (scope !== SCOPE_ALL && of?.[k.person] !== scope) continue;
        const now1 = statusAt(spans.get(k.person), now, matchOfRow(dataset, k.row));
        if (now1.length) has.set(k.person, now1);
      }
    const signBlocks: (Written & { foot: number; at: Vec3; signs: Status[] })[] = [];
    const nameBlocks: (Written & { foot: number; at: Vec3; words: string; icon?: string; colour: string; off: boolean })[] = [];
    for (const key of new Set([...texts.keys(), ...has.keys()])) {
      const name = texts.get(key);
      const k = trackOf(key);
      const at: Vec3 | null = name?.at ?? (k ? [k.x, k.y, k.z] : null);
      const p = at && project(...at);
      if (!p) continue;
      const far = farOf(at);
      const signs = has.get(key) ?? [];
      if (signs.length) {
        const top = 0.5 * ROW;
        const bottom = (0.6 + Math.min(SIGNS_EACH, signs.length)) * ROW;
        const w = Math.max(...signs.map((s) => statusWord(s).length * SIGN_W[0] + SIGN_W[1]));
        signBlocks.push({ key, x: p.x, y: p.y + (top + bottom) / 2, w, h: bottom - top, far, foot: p.y, at, signs });
      }
      if (name && showNames) {
        const words = name.words.slice(-2).join(' · ') + (name.words.length > 2 ? ` +${name.words.length - 2}` : '');
        const top = -3.3 * ROW;
        const bottom = -1.2 * ROW;
        const w = words.length * NAME_W[0] + NAME_W[1] + (name.icon ? NAME_W[2] : 0);
        nameBlocks.push({ key, x: p.x, y: p.y + (top + bottom) / 2, w, h: bottom - top, far, foot: p.y, at, words, icon: name.icon, colour: name.colour, off: !!name.off });
      }
    }
    const signHost = signs.current;
    const nameHost = names.current;
    labelRoom.ask('status', TIER.status, signBlocks, width, height, (written) => {
      const states: { x: number; y: number; w: Vec3; dy: number; word: string; helps: boolean }[] = [];
      for (const { item: p, more } of written) {
        const rest = Math.max(0, p.signs.length - SIGNS_EACH) + more;
        const shown = p.signs.slice(0, SIGNS_EACH);
        for (const [i, s] of shown.entries()) states.push({ x: p.x, y: p.foot + ROW * i, w: p.at, dy: ROW * i, word: statusWord(s) + (rest && i === shown.length - 1 ? ` +${rest}` : ''), helps: HELPS.has(s) });
      }
      fill(signHost, states, () => document.createElement('div'), (el, p) => {
        el.className = p.helps ? 'ability-sign ability-helps' : 'ability-sign';
        if (el.textContent !== p.word) el.textContent = p.word;
        el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) ${UNDER}`;
        nativeLabels.anchor(el, ...p.w);
      });
    });
    labelRoom.ask('abilities', TIER.ability, nameBlocks, width, height, (named) => {
      fill(nameHost, named, () => document.createElement('div'), (el, { item: p, more }) => {
        el.className = p.off ? 'ability-name ability-off' : 'ability-name';
        const words = p.words + (more ? ` (+${more})` : '');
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
        el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.foot.toFixed(1)}px) ${OVER}`;
        el.style.borderColor = p.colour;
        nativeLabels.anchor(el, ...p.at);
      });
    });
    fill(places.current, marks, () => document.createElement('div'), (el, p) => {
      el.className = 'ability-place';
      if (!el.textContent) el.textContent = '+';
      el.style.color = p.colour;
      el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -50%)`;
      nativeLabels.anchor(el, ...p.w);
    });
    if (wanted) {
      // A member's camera is their own: every hero's, the nearest to ours first where a message is full.
      for (const p of [...texts.values()].sort((a, b) => farOf(a.at) - farOf(b.at))) said.push({ p: [...p.at], t: p.words.slice(-2).join(' · '), g: 'ability-overlay', k: 'ability-name', tf: OVER, st: { 'border-color': p.colour } });
      for (const p of signBlocks) for (const [i, s] of p.signs.slice(0, SIGNS_EACH).entries()) said.push({ p: [...p.at], dy: ROW * i, t: statusWord(s), g: 'ability-overlay', k: HELPS.has(s) ? 'ability-sign ability-helps' : 'ability-sign', tf: UNDER });
      labelsFrom('abilities', said);
    }
  }, on);

  if (!on) return null;
  return (
    <div ref={root} className="ability-overlay" data-testid="ability-overlay" aria-hidden="true">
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
    case 'muted': return t('effects.status.muted');
    case 'hexed': return t('effects.status.hexed');
    case 'feared': return t('effects.status.feared');
    case 'taunted': return t('effects.status.taunted');
    case 'asleep': return t('effects.status.asleep');
    case 'blind': return t('effects.status.blind');
    case 'invulnerable': return t('effects.status.invulnerable');
    case 'unstoppable': return t('effects.status.unstoppable');
    case 'transformed': return t('effects.status.transformed');
  }
}
const HELPS: ReadonlySet<Status> = new Set(['shielded', 'immune', 'invisible', 'invulnerable', 'unstoppable', 'transformed']);

/** One child an item, kept from frame to frame; what is left over is hidden, not thrown away. */
export function fill<T, E extends HTMLElement | SVGElement>(host: Element, items: readonly T[], make: () => E, set: (el: E, item: T) => void): void {
  while (host.children.length < items.length) host.appendChild(make());
  for (let i = 0; i < host.children.length; i++) {
    const el = host.children[i] as E;
    const show = i < items.length;
    if (show) set(el, items[i]);
    el.style.display = show ? '' : 'none';
  }
}
