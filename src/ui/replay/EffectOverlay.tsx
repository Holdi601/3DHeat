import { useEffect, useRef } from 'react';
import type { Does, EffectDevice, EffectKind } from '../../data/effectDevices';
import { GROUP_OF, groupsOff } from '../../data/effectDevices';
import { effectZonesSoon, firstZone, hasEffectZones, pulseAt, type Zone } from '../../data/effectZones';
import { t } from '../../i18n';
import { SCOPE_NONE } from '../../match/together';
import { EFFECT_COLOUR } from '../../render/abilityFx';
import { nativeLabels } from '../../render/native/labels/layer';
import { labelsFrom, labelsWanted, type WorldLabel } from '../../session/videoLabels';
import { lengthText } from '../../state/unitsStore';
import { useStore } from '../../state/store';
import { useAnimationFrame, useEngine } from '../EngineContext';
import { watchSize } from '../watchSize';
import type { Written } from './abilityDraw';
import { fill } from './AbilityOverlay';
import { labelRoom, TIER } from './labelRoom';
import './abilityOverlay.css';

type Vec3 = readonly [number, number, number];

/** A ring smaller than this on the picture is named only where it caught somebody, CSS pixels. */
const NAMED_PX = 24;
/** Whom one caught has the word under them at least this long, seconds. */
const SAID_S = 2;
const LETTER = 6.4;
const OVER = 'translate(-50%, -130%)';
const UNDER = 'translate(-50%, 60%)';

/**
 * The words of what goes off with a reach (`data/effectZones.ts`): at the ring what it is, how many, whose and how far
 * it reaches, and under everybody it caught what it did to them. The rings, domes and ways are drawn in the world by the
 * engine (`render/abilityFx.ts`).
 */
export function EffectOverlay() {
  const engine = useEngine();
  const d = useStore((s) => s.dataset);
  const on = useStore((s) => s.mode === 'team' && s.team.effectRadius !== false && s.timeline.mode === 'play') && !!engine && !!d && hasEffectZones(d);
  const root = useRef<HTMLDivElement>(null);
  const names = useRef<HTMLDivElement>(null);
  const signs = useRef<HTMLDivElement>(null);
  const size = useRef<{ w: number; h: number } | null>(null);
  useEffect(() => (root.current ? watchSize(root.current, size) : undefined), [on]);

  useAnimationFrame(() => {
    if (!engine || !d || !size.current || !names.current || !signs.current) return;
    const { w: width, h: height } = size.current;
    const { team } = useStore.getState();
    const now = engine.live.playhead;
    const scope = engine.effectsShown.scope;
    const zones = scope === SCOPE_NONE ? null : effectZonesSoon(d, scope);
    const off = groupsOff(team.effectRadiusOff);
    const eye = engine.cameraPose().position;
    const farOf = (w: Vec3) => Math.hypot(w[0] - eye.x, w[1] - eye.y, w[2] - eye.z);
    const wanted = labelsWanted();
    const said: WorldLabel[] = [];
    const named: (Written & { at: Vec3; words: string; colour: string })[] = [];
    const caught = new Map<number, Written & { at: Vec3; does: Set<Does>; words: string }>();
    let where: Map<number, Vec3> | null = null;
    for (let i = zones ? firstZone(zones, now) : 0; zones && i < zones.list.length && zones.list[i].t <= now; i++) {
      const z = zones.list[i];
      if (now >= Math.max(z.until, z.t + SAID_S) || off.has(GROUP_OF[z.device.kind])) continue;
      if (team.session >= 0 && d.sessionId && d.sessionId[z.row] !== team.session) continue;
      const p = pulseAt(z, now);
      const at: Vec3 = [p.x, p.y, p.z];
      const s = engine.project(...at);
      const far = farOf(at);
      const [r, g, b] = EFFECT_COLOUR[z.device.kind];
      const colour = `rgb(${Math.round(255 * r)} ${Math.round(255 * g)} ${Math.round(255 * b)})`;
      if (now < z.until) {
        const words = zoneWords(z, z.person >= 0 ? (d.personLabels[z.person] ?? '') : '');
        // About as many pixels as a length across the way it is seen takes there.
        const up = s && z.radius > 0 ? engine.project(p.x, p.y + z.radius, p.z) : null;
        const side = s && z.radius > 0 ? engine.project(p.x + z.radius, p.y, p.z) : null;
        const px = s ? Math.max(up ? Math.hypot(up.x - s.x, up.y - s.y) : 0, side ? Math.hypot(side.x - s.x, side.y - s.y) : 0) : 0;
        if (s && (px >= NAMED_PX || z.caught.length)) named.push({ key: z.row, x: s.x, y: s.y - 14, w: words.length * LETTER + 16, h: 18, far, at, words, colour });
        if (wanted) said.push({ p: [...at], t: words, g: 'ability-overlay', k: 'ability-name', tf: OVER, st: { 'border-color': colour } });
      }
      for (const c of z.caught) {
        if (now < c.t || now >= Math.max(c.t + SAID_S, z.until)) continue;
        let k = caught.get(c.person);
        if (!k) {
          const w = (where ??= new Map(engine.liveTracks.map((x) => [x.person, [x.x, x.y, x.z] as Vec3]))).get(c.person);
          const q = w && engine.project(...w);
          if (!w || !q) continue;
          caught.set(c.person, (k = { key: c.person, x: q.x, y: q.y + 16, w: 0, h: 16, far: farOf(w), at: w, does: new Set(), words: '' }));
        }
        for (const x of c.does) k.does.add(x);
      }
    }
    for (const k of caught.values()) {
      k.words = [...k.does].map(doesWord).join(' · ');
      k.w = k.words.length * 5.6 + 12;
      if (wanted) said.push({ p: [...k.at], t: k.words, g: 'ability-overlay', k: 'ability-sign', tf: UNDER });
    }
    const [signHost, nameHost] = [signs.current, names.current];
    labelRoom.ask('reach-caught', TIER.status, [...caught.values()], width, height, (written) => {
      fill(signHost, written, () => document.createElement('div'), (el, { item: p, more }) => {
        const words = p.words + (more ? ` (+${more})` : '');
        el.className = 'ability-sign';
        if (el.textContent !== words) el.textContent = words;
        el.style.transform = `translate(${p.x.toFixed(1)}px, ${(p.y - 16).toFixed(1)}px) ${UNDER}`;
        nativeLabels.anchor(el, ...p.at);
      });
    });
    labelRoom.ask('reach', TIER.ability, named, width, height, (written) => {
      fill(nameHost, written, () => document.createElement('div'), (el, { item: p, more }) => {
        const words = p.words + (more ? ` (+${more})` : '');
        el.className = 'ability-name';
        if (el.textContent !== words) el.textContent = words;
        el.style.transform = `translate(${p.x.toFixed(1)}px, ${(p.y + 14).toFixed(1)}px) ${OVER}`;
        el.style.borderColor = p.colour;
        nativeLabels.anchor(el, ...p.at);
      });
    });
    if (wanted) labelsFrom('reach', said);
  }, on);

  if (!on) return null;
  return (
    <div ref={root} className="ability-overlay" data-testid="effect-overlay" aria-hidden="true">
      <div ref={names} />
      <div ref={signs} />
    </div>
  );
}

/** "Flashbang x2 · SWAT 1 · 10 m"; a reach worked out from the calibre says "about". */
export function zoneWords(z: Pick<Zone, 'device' | 'count' | 'caught'>, who: string): string {
  const e = z.device;
  const name = deviceName(e) + (z.count > 1 ? ` ×${z.count}` : '');
  const size = e.radius > 0 ? lengthText(e.radius, (v) => (v < 10 ? 1 : 0)) : '';
  return [name, who, size && e.source === 'estimate' ? t('effects.reach.about', { radius: size }) : size].filter(Boolean).join(' · ');
}

function deviceName(e: EffectDevice): string {
  return e.name || kindWord(e.kind) + (e.mm > 0 ? ` ${Math.round(e.mm)} mm` : '');
}

function kindWord(k: EffectKind): string {
  switch (k) {
    case 'he': return t('effects.reach.he');
    case 'flash': return t('effects.reach.flash');
    case 'stinger': return t('effects.reach.stinger');
    case 'gas': return t('effects.reach.gas');
    case 'pepper': return t('effects.reach.pepper');
    case 'smoke': return t('effects.reach.smoke');
    case 'fire': return t('effects.reach.fire');
    case 'breach': return t('effects.reach.breach');
    case 'emp': return t('effects.reach.emp');
    case 'shell': return t('effects.reach.shell');
    case 'bomb': return t('effects.reach.bomb');
    case 'rocket': return t('effects.reach.rocket');
    case 'depth': return t('effects.reach.depth');
  }
}

function doesWord(x: Does): string {
  switch (x) {
    case 'damage': return t('effects.reach.hurt');
    case 'blind': return t('effects.status.blind');
    case 'stun': return t('effects.status.stunned');
    case 'gas': return t('effects.reach.gassed');
    case 'burn': return t('effects.reach.burned');
    case 'hide': return t('effects.reach.smoke');
    case 'disable': return t('effects.reach.jammed');
    case 'kill': return t('effects.reach.killed');
  }
}
