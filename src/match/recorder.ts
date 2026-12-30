/**
 * The recording player a match document names (DESIGN.md R3-2; docs/converters.md "Who recorded it"): `recorder`
 * where the converter writes it (WoWs, WoT, War Thunder, Siege), else what older conversions left: a player marked
 * `own` (WoWs, WoT), or War Thunder's `authorUserId` matched to a player's `userId` (never `author`: it carries the
 * clan tag). Null for a server's, a spectator's or a tournament recording: nobody to name.
 */
export function recorderOf(doc: unknown): string | null {
  if (!doc || typeof doc !== 'object') return null;
  const j = doc as Record<string, unknown>;
  const name = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);
  if (name(j.recorder)) return j.recorder as string;
  const players = Array.isArray(j.players) ? (j.players as Array<Record<string, unknown> | null>) : [];
  const own = players.find((p) => p && p.own === true);
  if (own && name(own.name)) return own.name as string;
  const id = j.authorUserId;
  if (id !== undefined && id !== null && id !== '') {
    const p = players.find((x) => x && x.userId !== undefined && String(x.userId) === String(id));
    if (p && name(p.name)) return p.name as string;
  }
  return null;
}
