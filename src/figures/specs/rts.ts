/**
 * Strategy games' units and buildings (`../rts.ts`): one figure per kind of
 * thing, named by a table's `figure` column (`rts-tank`). They have no
 * aliases: strategy games name their units after real things ("Viking",
 * "Raven", "Tempest") and after each other's, so a name alone would pick a
 * real aircraft here or another game's unit there.
 */

import type { FigureEntry } from '../catalog';
import type { SpecSet } from './index';
import { buildRts } from '../rts';
import { RTS_KINDS, rtsKindDomain, type RtsKind } from '../rtsKinds';

/** The class each stands for far off, where a symbol is drawn (`../symbolClass.ts`). */
const CLS: Record<RtsKind, string> = {
  worker: 'truck', trooper: 'soldier', caster: 'soldier', orb: 'light-tank', buggy: 'scout-car', tank: 'mbt', walker: 'walker', 'walker-small': 'walker',
  mine: 'mortar', 'beast-small': 'scout-car', beast: 'light-tank', 'beast-large': 'heavy-tank',
  'flyer-small': 'fighter', flyer: 'transport', 'ship-small': 'fighter', ship: 'transport', 'ship-large': 'bomber', boat: 'destroyer', eye: 'recon', larva: 'platform', egg: 'platform',
  turret: 'emplacement-mg', supply: 'building', refinery: 'building', hall: 'building', tech: 'building', addon: 'building', base: 'building', tower: 'building',
  minerals: 'platform', geyser: 'platform', rocks: 'platform', view: 'platform',
};
/** The map's own: a hundred and more of them stand on one, and their labels hid the units'. */
const SCENERY = new Set<RtsKind>(['minerals', 'geyser', 'rocks']);

export const RTS: SpecSet = {
  figures: Object.fromEntries(
    RTS_KINDS.map((kind): [string, FigureEntry] => [`rts-${kind}`, { domain: rtsKindDomain(kind), cls: CLS[kind], ...(SCENERY.has(kind) ? { scenery: true } : {}), build: () => buildRts(kind) }]),
  ),
};
