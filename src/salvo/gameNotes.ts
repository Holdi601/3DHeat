/**
 * What the aim window says about a game's own recording: each game's notes come from here and nowhere else, so no game
 * shows another game's (the War Thunder shell note once showed on CS2 shots). A game not listed gets plain words that
 * claim nothing about how its recording was measured. Keys are i18n keys in salvo.json.
 */

export type NoteSlot =
  /** Over the volley list, for single shots judged in the upright plane. */
  | 'note'
  /** Over the volley list, for volleys judged on the water: the stock spread's assumption. */
  | 'stock'
  /** A volley whose luck is not judged at its range. */
  | 'near'
  /** No end of the shot is in the recording. */
  | 'noEnds'
  /** The hits line when where the shots ended is not known ({expected}, {best}). */
  | 'hitsUnknown'
  /** Under the picture. */
  | 'caption'
  /** The experts' closing paragraph. */
  | 'explain'
  /** The title of the experts' spread row (single shots). */
  | 'readingTitle'
  /** Verdict: the aim was on, the shot missed. */
  | 'goodMiss'
  /** The experts' note on how luck is judged. */
  | 'luckModel'
  /** The flag on a shot whose path met cover before the target ({m}). */
  | 'coverFlag'
  /** The summary's name for misses behind cover. */
  | 'coverCause'
  /** Verdict: the shots were stopped on their way (a volley's `reason` cover). */
  | 'stopped';

const WOWS: Partial<Record<NoteSlot, string>> = {
  stock: 'salvo.stockNote',
  near: 'salvo.nearNote',
  noEnds: 'salvo.noEnds',
  hitsUnknown: 'salvo.hitsUnknown',
  caption: 'salvo.boardCaption',
  explain: 'salvo.x.explain',
  luckModel: 'salvo.x.luckModel',
  coverCause: 'salvo.wows.coverCause',
  stopped: 'salvo.wows.stopped',
};

const OWN = (game: string): Partial<Record<NoteSlot, string>> => ({
  note: `salvo.${game}.note`,
  caption: `salvo.${game}.caption`,
  explain: `salvo.${game}.explain`,
  readingTitle: `salvo.${game}.readingTitle`,
  goodMiss: `salvo.${game}.goodMiss`,
});

export const GAME_NOTES: Readonly<Record<string, Partial<Record<NoteSlot, string>>>> = {
  wows: WOWS,
  warthunder: {
    note: 'salvo.shellNote',
    caption: 'salvo.shellCaption',
    explain: 'salvo.x.explainShell',
    readingTitle: 'salvo.x.readingTitle',
    goodMiss: 'salvo.say.goodMissShell',
    coverFlag: 'salvo.coverFlag',
    coverCause: 'salvo.cause.cover',
  },
  cs2: { ...OWN('cs2'), luckModel: 'salvo.cs2.luckModel', coverFlag: 'salvo.cs2.coverFlag', coverCause: 'salvo.cs2.coverCause' },
  wot: OWN('wot'),
};

/** Plain words for any other game: nothing about how a recording was measured. No note over the list. */
export const GENERIC_NOTES: Readonly<Partial<Record<NoteSlot, string>>> = {
  noEnds: 'salvo.generic.noEnds',
  hitsUnknown: 'salvo.generic.hitsUnknown',
  caption: 'salvo.generic.caption',
  explain: 'salvo.generic.explain',
  readingTitle: 'salvo.generic.readingTitle',
  goodMiss: 'salvo.generic.goodMiss',
  luckModel: 'salvo.generic.luckModel',
  coverFlag: 'salvo.generic.coverFlag',
  coverCause: 'salvo.generic.coverCause',
};

/** The key a game shows in a slot; null where it shows nothing there. */
export function gameNote(game: string | null, slot: NoteSlot): string | null {
  const own = game ? GAME_NOTES[game] : undefined;
  if (own && own[slot]) return own[slot]!;
  // Over-the-list notes and the water-only ones are a game's own or nothing.
  if (slot === 'note' || slot === 'stock' || slot === 'near') return null;
  return GENERIC_NOTES[slot] ?? null;
}
