/** Names as different recordings write them, made comparable. */

/** The one word a recording uses for its own player instead of a name: every recording's is somebody else. */
const PLACEHOLDER = /^(me|you|player|self|own|recorder|local ?player|unknown|\?)$/i;

export const isPlaceholder = (name: string): boolean => PLACEHOLDER.test(name.trim());

/** The game's own people, numbered as each computer met them: the number says nothing about who it is. */
export const isNumbered = (name: string): boolean => /^((ai|bot|npc|suspect|civilian|hostage|enemy|hostile|guard|zombie|infected|swat|officer|soldier|unit|drone)[\s_\-#]*)+\d*$|^(player|unknown)[\s_\-#]*\d+$/i.test(name.trim());

/**
 * A name without what recordings add to it: a clan tag before it, a game id after it (`Name #76001`), a platform
 * (`@psn`), case and spaces.
 */
export function normName(name: string): string {
  const s = name
    .normalize('NFKC')
    .replace(/[\u200b-\u200f\u2060-\u206f\ufeff\u00ad]/g, '')
    .replace(/\s+#[0-9a-f]+$/i, '')
    .replace(/@(psn|live|xbl|xbox|steam)$/i, '')
    .trim();
  const bare = s.replace(/^(\[[^\]]{1,8}\]|=[^=]{1,8}=|<[^>]{1,8}>|\{[^}]{1,8}\})\s*/, '').trim();
  return (bare || s).toLowerCase().replace(/\s+/g, ' ');
}

/** Read off a picture (OCR), letters that look alike are one. */
export function foldLookalikes(name: string): string {
  return normName(name).replace(/rn/g, 'm').replace(/[l1i|!]/g, 'i').replace(/[o0]/g, 'o').replace(/[5s]/g, 's').replace(/[8b]/g, 'b').replace(/[\s_\-.]/g, '');
}
