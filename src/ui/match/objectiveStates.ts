import type { ObjectiveLabel } from '../../render/objectives';

/** What a zone or site is now, as words to look up: who holds it, a capture under way, a site being played. */
export interface ObjectiveNow {
  kind: 'zone' | 'site';
  name: string;
  x: number;
  y: number;
  z: number;
  rgb: [number, number, number];
  /** The message key of its state and the capture's share, 0 to 100. */
  state: 'held' | 'neutral' | 'capturing' | 'played' | 'waiting';
  owner: number;
  share: number;
}

/** The zones and sites drawn now, by name, from the objectives' labels at the playhead (`render/objectives.ts`). */
export function objectivesNow(labels: readonly ObjectiveLabel[], siteOwner: number): ObjectiveNow[] {
  const out: ObjectiveNow[] = [];
  for (const l of labels) {
    if (l.kind !== 'zone' && l.kind !== 'site') continue;
    const owner = l.owner ?? 0;
    const share = Math.round((l.progress ?? 0) * 100);
    const state = l.kind === 'site' ? (owner === siteOwner ? 'played' : 'waiting') : share > 0 ? 'capturing' : owner ? 'held' : 'neutral';
    out.push({
      kind: l.kind,
      name: l.text,
      x: l.x,
      y: l.y,
      z: l.z,
      rgb: l.rgb,
      state,
      owner: l.kind === 'site' ? 0 : owner,
      share,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** One string for the list as it stands: the list is drawn again only when it changes. */
export const nowKey = (list: readonly ObjectiveNow[]): string => list.map((o) => `${o.kind}${o.name}:${o.state}${o.owner}:${o.share}:${o.rgb.join(',')}`).join('|');
