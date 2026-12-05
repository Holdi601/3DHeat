/**
 * Where a side's players are told to expect the enemy, read from what they
 * can read: their briefing (every language the mission has) and the markers
 * on their map. Never from the units themselves: a mission's hidden enemy is
 * not something the player knows.
 *
 * A sentence of the briefing that names a threat (an SA-6, AAA, fighters,
 * armour, the enemy) and a place the side can find on its map - an airfield
 * or FARP by name, a zone or marker by name, one of its own flight's
 * waypoints ("WP 3", "steerpoint 4"), a bearing and range from its bullseye
 * ("bullseye 090/25") - gives an area of expected contact there, its size by
 * the threat (an SA-10 reaches far, AAA does not), with the sentence as its
 * source; so does a map reference (MGRS or latitude/longitude in DCS, a
 * grid reference in Arma: `gridRefs.ts`). A marker whose text names a
 * threat is one too.
 */

import type { MissionPlace, MissionState } from './index';
import type { Vec3 } from '../plan';
import { gridPlaceIn } from './gridRefs';

interface Threat {
  re: RegExp;
  /** How far it reaches, metres: the size of the area. */
  reach: number;
}

/** Threat words, longest reach first where words overlap; the codes are the same in every language. */
const THREATS: Threat[] = [
  { re: /\b(SA-?(10|12|20|21|23)|S-?300|S-?400|Patriot)\b/i, reach: 45000 },
  { re: /\b(SA-?(2|3|5|6|11|17)|Buk|Kub|Hawk|NASAMS)\b/i, reach: 20000 },
  { re: /\b(SA-?(8|9|13|15|19|22)|Osa|Tor|Strela|Tunguska|Pantsir|Roland|Rapier|Avenger|Linebacker|Chaparral|HQ-?7)\b/i, reach: 8000 },
  { re: /\b(MANPADS?|Stinger|Igla|SA-?(7|14|16|18|24))\b/i, reach: 4000 },
  { re: /\b(AAA|flak|ZSU-?23(-?4)?|Shilka|Gepard|Vulcan|ZU-?23)\b/i, reach: 3000 },
  { re: /\b(SAMs?|air defen[cs]es?|surface-to-air|Flugabwehr|Luftabwehr|défense anti-?aérienne|defensa antiaérea|ПВО|ЗРК)\b/i, reach: 15000 },
  { re: /\b((?:MiG|Su)-?\d+[A-Z]?s?|fighters?|interceptors?|CAP|bandits?|Jäger|chasseurs?|cazas?|истребител\S*)\b/i, reach: 30000 },
  { re: /\b(armou?r|tanks?|T-?(55|62|64|72|80|90)|BMP-?\d|BTR-?\d+|APCs?|IFVs?|Panzer\S*|blindés?|tanques?|танк\S*)\b/i, reach: 3000 },
  { re: /\b(artillery|mortars?|MLRS|rocket artillery|Artillerie|artillerie|artillería|артиллери\S*)\b/i, reach: 10000 },
  { re: /\b(infantry|troops|insurgents?|militia|Infanterie|infanterie|infantería|пехот\S*)\b/i, reach: 1500 },
  { re: /\b(ships?|frigates?|destroyers?|patrol boats?|corvettes?|Schiffe?|navires?|buques?)\b/i, reach: 20000 },
  { re: /\b(enemy|hostiles?|threats?|ambush|opposition|Feind\S*|ennemi\S*|enemig\S*|противник\S*)\b/i, reach: 5000 },
];

/** The threat a text names, and its reach; null for none. */
export function threatIn(text: string): { word: string; reach: number } | null {
  for (const th of THREATS) {
    const m = th.re.exec(text);
    if (m) return { word: m[0], reach: th.reach };
  }
  return null;
}

/** A briefing's sentences (and lines). */
function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 3);
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Names a place can be found by in a text: whole words, at least three letters, not a generic "Airfield 12". */
function nameRe(name: string): RegExp | null {
  const n = name.trim();
  if (n.length < 3 || /^(airfield|zone|marker|icon|area|trigger|objective)\s*\d*$/i.test(n)) return null;
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escape(n)}($|[^\\p{L}\\p{N}])`, 'iu');
}

/** Whether the side may see a place (`fog.ts`). */
const seen = (p: { vis?: string[] }, side: string | null) => !p.vis || (side !== null && p.vis.includes(side));

/** The point a sentence places itself at, for `side`, and what it went by; null when it names none the side can find. */
export function placeIn(sentence: string, m: MissionState, side: string | null): { at: Vec3; by: string } | null {
  // A bearing and range from the side's bullseye: "bullseye 090/25", "BE 090 for 25", "bulls 090, 25" (nautical miles).
  const be = /\b(bullseye|bulls|BE)\s*(\d{3})\s*(?:\/|for|,|\s)\s*(\d{1,3})\b/i.exec(sentence);
  if (be && side) {
    const bull = m.places.find((p) => p.kind === 'bullseye' && p.side === side);
    if (bull) {
      const a = (Number(be[2]) * Math.PI) / 180;
      const r = Number(be[3]) * 1852;
      // DCS: x north, z east.
      return { at: { x: bull.at.x + Math.cos(a) * r, y: 0, z: bull.at.z + Math.sin(a) * r }, by: be[0] };
    }
  }
  // A map reference: MGRS or latitude/longitude in DCS, a grid reference in Arma (`gridRefs.ts`).
  const grid = gridPlaceIn(sentence, m, side);
  if (grid) return grid;
  // One of the side's own flight's waypoints: the group a player flies (else its only group with a route).
  const wp = /\b(?:WP|waypoint|steerpoint|STPT|Wegpunkt|point de passage)\s*#?\s*(\d{1,2})\b/i.exec(sentence);
  if (wp && side) {
    const own = m.groups.filter((g) => g.side === side && g.route.length > 1 && seen(g, side));
    const flight = own.find((g) => g.units.some((u) => u.player)) ?? (own.length === 1 ? own[0] : undefined);
    const w = flight?.route[Number(wp[1])];
    if (w) return { at: { ...w.at }, by: wp[0] };
  }
  // A place of the map by its name: airfields, FARPs, zones, markers the side sees.
  let best: { at: Vec3; by: string } | null = null;
  for (const p of m.places) {
    if (p.expected || p.kind === 'bullseye' || !seen(p, side)) continue;
    const re = nameRe(p.name);
    if (re?.test(sentence) && (!best || p.name.length > best.by.length)) best = { at: { ...p.at }, by: p.name };
  }
  return best;
}

/** Expected contact areas for every side from its briefing and its markers, as places of the mission (`vis` the side that reads them). */
export function briefingContacts(m: MissionState): MissionPlace[] {
  const out: MissionPlace[] = [];
  const key = new Set<string>();
  const add = (p: MissionPlace) => {
    const k = `${p.vis?.join(',') ?? '*'}|${Math.round(p.at.x / 500)}|${Math.round(p.at.z / 500)}|${p.expected?.threat}`;
    if (key.has(k)) return;
    key.add(k);
    out.push(p);
  };
  const sides = m.sides.map((s) => s.id);
  for (const b of m.info?.briefings ?? []) {
    // A side's own text is for that side; the situation everyone reads, each side placing it on its own map.
    for (const side of b.vis ?? sides) {
      for (const s of sentences(b.text)) {
        const th = threatIn(s);
        if (!th) continue;
        const place = placeIn(s, m, side);
        if (!place) continue;
        add({
          name: th.word,
          kind: 'zone',
          at: place.at,
          radius: th.reach,
          side,
          vis: [side],
          expected: { source: 'briefing', quote: s.length > 240 ? `${s.slice(0, 237)}...` : s, threat: th.word },
        });
      }
    }
  }
  // Markers on a side's map that name a threat.
  for (const p of m.places) {
    if (p.expected || (p.kind !== 'marker' && p.kind !== 'zone')) continue;
    const text = `${p.name} ${p.text ?? ''}`;
    const th = threatIn(text);
    if (!th) continue;
    const who = p.vis ?? sides;
    if (!who.length) continue;
    add({ name: th.word, kind: 'zone', at: { ...p.at }, radius: p.radius ?? th.reach, ...(p.side ? { side: p.side } : {}), vis: [...who], expected: { source: 'marker', quote: text.trim(), threat: th.word } });
  }
  return out;
}
