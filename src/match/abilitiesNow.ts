/**
 * The abilities on show at a moment, worked out once a frame for both who draw them: the engine (areas and effects,
 * `render/abilityFx.ts`) and the layer of names and signs over the view (`ui/replay/AbilityOverlay.tsx`).
 */

import { catalogInstalls, catalogItem } from '../figures/unitcatalog';
import type { Dataset } from '../state/types';
import { factsOf, shownAt, type AbilityFacts, type Shown } from './abilityShown';
import { abilityUsesSoon, type Use } from './abilityUses';
import { SCOPE_ALL, togetherKnown } from './together';

const facts = new WeakMap<object, AbilityFacts>();

/** What the game's files say of an ability; null: it is not catalogued. */
export function factsById(id: string): AbilityFacts | null {
  const item = catalogItem(id);
  if (!item) return null;
  let f = facts.get(item);
  if (!f) facts.set(item, (f = factsOf(item)!));
  return f;
}

const NONE: Shown[] = [];
const last = { uses: null as Use[] | null, d: null as Dataset | null, t: NaN, scope: NaN, session: NaN, installs: -1, out: NONE };

/** Those of the match in `scope` and the round `session` (-1: all), oldest first. None while the uses are worked out. */
export function abilitiesNow(d: Dataset, t: number, scope: number, session: number): Shown[] {
  const uses = abilityUsesSoon(d);
  if (!uses?.length) return NONE;
  if (last.uses === uses && last.d === d && last.t === t && last.scope === scope && last.session === session && last.installs === catalogInstalls()) return last.out;
  const of = scope === SCOPE_ALL ? null : togetherKnown(d)?.ofPerson;
  const rounds = session >= 0 ? d.sessionId : null;
  const out = shownAt(uses, t, factsById).filter(({ use }) => (scope === SCOPE_ALL || of?.[use.person] === scope) && (!rounds || rounds[use.row] === session));
  Object.assign(last, { uses, d, t, scope, session, installs: catalogInstalls(), out });
  return out;
}
