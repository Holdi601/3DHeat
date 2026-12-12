/**
 * Which messages of a language are still English (FB12-I3): missing from its
 * catalog, or the same text as the English one while that text has words a
 * translation would change. Names, units, key caps and abbreviations stay as
 * they are in every language (`KEPT_WORDS`), and a message a translator gave
 * back unchanged on purpose ("Radar" in German) is listed per language in
 * same-as-english.json.
 *
 * Used by untranslated.test.ts, which fails on any new English left in a
 * translation, and by tools/i18n-translate.mjs, which sends exactly these
 * messages to the local model. Erasable TypeScript importing with `.ts`, so
 * Node runs it directly.
 */

import { messageParts } from './message.ts';

export type Catalog = Record<string, string>;

/**
 * Words that are the same in every language: games, products, formats, units,
 * key caps, abbreviations. Matched whole, case-sensitively for the short ones.
 */
export const KEPT_WORDS: readonly string[] = [
  // The program, formats and technology.
  '3DHeat', 'WebGPU', 'WebGL', 'WebGL2', 'WebView2', 'Vulkan', 'DirectX', 'OpenGL', 'Tauri', 'Chromium', 'Firefox', 'Safari',
  'CSV', 'TSV', 'JSON', 'JSONL', 'NDJSON', 'Parquet', 'GLB', 'glTF', 'OBJ', 'PNG', 'JPEG', 'WebP', 'SVG', 'MP4', 'WebM', 'GIF', 'ZIP', 'PDF', 'HTML', 'URL', 'URLs', 'HTTP', 'HTTPS', 'WSS', 'TLS', 'API', 'SQL', 'DuckDB', 'ICU',
  'GPU', 'GPUs', 'CPU', 'CPUs', 'RAM', 'VRAM', 'FPS', 'HUD', 'HDR', 'SSD', 'NAS', 'LAN', 'UDP', 'TCP', 'UTC', 'ISO', 'UUID', 'MGRS', 'UTM',
  'Windows', 'Linux', 'macOS', 'Wayland', 'GitHub', 'Steam', 'Discord', 'Twitch', 'YouTube', 'OBS',
  // Games and their tools (names made of everyday words are KEPT_PHRASES).
  'DCS', 'Tacview', 'ACMI', 'OCAP', 'Arma', 'Reforger', 'Battlefield', 'Valorant', 'Dota', 'LoL', 'CS2', 'Counter-Strike', 'Deadlock',
  'WoT', 'WoWs', 'Forza', 'Motorsport', 'Assetto', 'Corsa', 'Competizione', 'iRacing', 'REDSEC', 'BMS', 'MSFS', 'Unreal', 'Blender', 'Qwen', 'HOTAS', 'XInput', 'DualSense', 'Xbox',
  // Units and their short forms.
  'km', 'kph', 'mph', 'kmh', 'rpm', 'kts', 'ft', 'fps', 'px', 'ms', 'Hz', 'MHz', 'GHz', 'KB', 'MB', 'GB', 'TB', 'KiB', 'MiB', 'GiB', 'TiB', 'dB', 'deg', 'rad', 'kg', 'lbs', 'psi', 'kPa', 'kW', 'hp',
  // Key caps outside <kbd>.
  'Ctrl', 'Shift', 'Alt', 'Esc', 'Backspace', 'PgUp', 'PgDn', 'Cmd',
  // Abbreviations every language keeps.
  'K/D', 'KDR', 'SMG', 'MVP', 'ADS', 'AoE', 'RTS', 'MOBA', 'FPV', 'POV', 'SEAD', 'CAS', 'AWACS', 'IFF', 'RWR', 'SAM', 'ETA', 'SSIM', 'RMS', 'XYZ', 'RGB', 'HSL', 'sRGB', 'LOD', 'MSAA', 'FXAA', 'TAA',
];

/** Names made of everyday words: kept as a whole, while "war" or "world" alone is translated. */
export const KEPT_PHRASES: readonly string[] = [
  'War Thunder', 'World of Warships', 'World of Tanks', 'League of Legends', 'Rainbow Six Siege', 'Rainbow Six', 'Forza Horizon', 'Counter-Strike 2', 'Falcon BMS',
  'Home Assistant', 'Microsoft Edge', 'Google Chrome', 'Apple Metal', 'Source 2', 'Hell Let Loose', 'Post Scriptum', 'Escape from Tarkov', 'IL-2 Great Battles',
];

const KEPT = new Set(KEPT_WORDS);

/** The literal text of a message: its words and its choices' branches, without the values. */
function literalText(text: string): string {
  let parts;
  try {
    parts = messageParts(text);
  } catch {
    return text;
  }
  let out = '';
  const walk = (ps: typeof parts) => {
    for (const p of ps) {
      if (typeof p === 'string') out += p;
      else if ('branches' in p) for (const b of p.branches.values()) (out += ' '), walk(b), (out += ' ');
      else out += ' ';
    }
  };
  walk(parts);
  return out;
}

/** The words of an English message a translation would change: no tags, values, choice keywords, URLs, key caps or kept words. */
export function translatableWords(text: string): string[] {
  let rest = literalText(text);
  for (const p of KEPT_PHRASES) rest = rest.split(p).join(' ');
  rest = rest
    .replace(/<kbd>[^<]*<\/kbd>/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/#/g, ' ');
  const words = rest.match(/[A-Za-z][A-Za-z0-9'’/-]*[A-Za-z0-9]|[A-Za-z]/g) ?? [];
  return words.filter((w) => w.length >= 3 && !KEPT.has(w) && !KEPT.has(w.replace(/['’]s$/, '')) && !/^[A-Z0-9/-]+$/.test(w) && !/\d/.test(w));
}

/** English words no other of the languages writes the same, for telling English text in a translation. */
const ENGLISH_ONLY = new Set(
  "the and with this that from your you are what into only than when each they their there here which while been its these those them every about between before should could would does doesn't isn't can't won't".split(' '),
);

/**
 * Whether a translated message is English all the same: an older English
 * text kept when the English changed (two or more words only English has).
 */
export function looksEnglish(text: string): boolean {
  const words = literalText(text).replace(/<[^>]*>/g, ' ').toLowerCase().match(/[a-z][a-z']*/g) ?? [];
  return new Set(words.filter((w) => ENGLISH_ONLY.has(w))).size >= 2;
}

/**
 * The messages of a language still in English, by key, in the English order:
 * missing, or the same text as English with words to translate, or English
 * text that is not the English message (`looksEnglish`), unless the language
 * keeps it the same on purpose (`same`).
 */
export function untranslatedKeys(english: Catalog, lang: Catalog, same: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = [];
  for (const [key, text] of Object.entries(english)) {
    if (same.has(key)) continue;
    const mine = lang[key];
    if (mine !== undefined && mine !== text && !looksEnglish(mine)) continue;
    if (translatableWords(text).length === 0) continue;
    out.push(key);
  }
  return out;
}

/** The tags of a message, sorted: a translation keeps them all. */
export function tagsOf(text: string): string[] {
  return (text.match(/<\/?[a-z][a-z0-9]*\b[^>]*>/gi) ?? []).map((t) => t.replace(/\s.*?>$/, '>').toLowerCase()).sort();
}
