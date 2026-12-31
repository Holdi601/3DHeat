/**
 * How the Library names and marks games, kinds and numbers: a game's name,
 * its short mark and colour (a plain monogram, never a game's own logo), and
 * sizes, lengths and dates the way the viewer writes them.
 */

import { lang, num, t } from '../i18n';

interface GameInfo {
  name: string;
  mark: string;
  hue: number;
}

const GAMES: Record<string, GameInfo> = {
  warthunder: { name: 'War Thunder', mark: 'WT', hue: 12 },
  dcs: { name: 'DCS World', mark: 'DCS', hue: 205 },
  cs2: { name: 'Counter-Strike 2', mark: 'CS2', hue: 38 },
  dota2: { name: 'Dota 2', mark: 'D2', hue: 355 },
  deadlock: { name: 'Deadlock', mark: 'DL', hue: 42 },
  r6: { name: 'Rainbow Six Siege', mark: 'R6', hue: 220 },
  wows: { name: 'World of Warships', mark: 'WoWs', hue: 190 },
  wot: { name: 'World of Tanks', mark: 'WoT', hue: 28 },
  squad: { name: 'Squad', mark: 'SQ', hue: 95 },
  il2: { name: 'IL-2 Sturmovik', mark: 'IL2', hue: 48 },
  bf6: { name: 'Battlefield 6', mark: 'BF6', hue: 25 },
  bf4: { name: 'Battlefield 4', mark: 'BF4', hue: 200 },
  bf1: { name: 'Battlefield 1', mark: 'BF1', hue: 30 },
  bfv: { name: 'Battlefield V', mark: 'BFV', hue: 15 },
  bf2042: { name: 'Battlefield 2042', mark: '2042', hue: 185 },
  bfh: { name: 'Battlefield Hardline', mark: 'BFH', hue: 50 },
  bf3: { name: 'Battlefield 3', mark: 'BF3', hue: 210 },
  bc2: { name: 'Battlefield: Bad Company 2', mark: 'BC2', hue: 40 },
  bfheroes: { name: 'Battlefield Heroes', mark: 'BFHe', hue: 100 },
  bf2142: { name: 'Battlefield 2142', mark: '2142', hue: 230 },
  bf2: { name: 'Battlefield 2', mark: 'BF2', hue: 75 },
  bfvietnam: { name: 'Battlefield Vietnam', mark: 'BFVN', hue: 110 },
  bf1942: { name: 'Battlefield 1942', mark: '1942', hue: 35 },
  forza: { name: 'Forza', mark: 'FZ', hue: 330 },
  iracing: { name: 'iRacing', mark: 'iR', hue: 215 },
  acrally: { name: 'Assetto Corsa Rally', mark: 'ACR', hue: 0 },
  ac: { name: 'Assetto Corsa', mark: 'AC', hue: 8 },
  acc: { name: 'Assetto Corsa Competizione', mark: 'ACC', hue: 16 },
  acevo: { name: 'Assetto Corsa EVO', mark: 'ACE', hue: 4 },
  beamng: { name: 'BeamNG.drive', mark: 'BNG', hue: 25 },
  reforger: { name: 'Arma Reforger', mark: 'AR', hue: 80 },
  arma3: { name: 'Arma 3', mark: 'A3', hue: 70 },
  readyornot: { name: 'Ready or Not', mark: 'RoN', hue: 205 },
  sc2: { name: 'StarCraft II', mark: 'SC2', hue: 200 },
  bar: { name: 'Beyond All Reason', mark: 'BAR', hue: 30 },
  hllv: { name: 'Hell Let Loose: Vietnam', mark: 'HLL', hue: 60 },
  lol: { name: 'League of Legends', mark: 'LoL', hue: 45 },
  valorant: { name: 'VALORANT', mark: 'VAL', hue: 350 },
  bms: { name: 'Falcon BMS', mark: 'BMS', hue: 210 },
  unreal: { name: 'Unreal level', mark: 'UE', hue: 260 },
};

/** Other names of the games (`canonGame`): made once, not on every call (a panel asks for each game it lists, each render). */
const ALIAS: Record<string, string> = {
  'war-thunder': 'warthunder', wt: 'warthunder', 'dcs-world': 'dcs', 'counter-strike-2': 'cs2', csgo: 'cs2', dota: 'dota2', 'dota-2': 'dota2',
  'rainbow-six-siege': 'r6', siege: 'r6', 'world-of-warships': 'wows', 'world-of-tanks': 'wot', 'il-2': 'il2', 'il-2-sturmovik': 'il2',
  'battlefield-6': 'bf6', 'battlefield-4': 'bf4', 'battlefield-1': 'bf1', 'forza-horizon': 'forza', 'forza-motorsport': 'forza',
  'assetto-corsa-rally': 'acrally', 'assetto-corsa': 'ac', 'assetto-corsa-competizione': 'acc', 'assetto-corsa-evo': 'acevo', 'beamng-drive': 'beamng', 'arma-reforger': 'reforger', 'league-of-legends': 'lol',
  assettocorsa: 'ac', 'arma-3': 'arma3', 'hell-let-loose-vietnam': 'hllv', 'ready-or-not': 'readyornot', ron: 'readyornot',
  'battlefield-v': 'bfv', 'battlefield-2042': 'bf2042', 'battlefield-hardline': 'bfh', 'battlefield-3': 'bf3', 'battlefield-bad-company-2': 'bc2',
  'battlefield-heroes': 'bfheroes', 'battlefield-2142': 'bf2142', 'battlefield-2': 'bf2', 'battlefield-vietnam': 'bfvietnam', 'battlefield-1942': 'bf1942',
};

/** The Library's game id for a name an extractor or a file uses (`War Thunder`, `battlefield-6`). */
export function canonGame(raw: string | null | undefined): string {
  if (!raw) return '';
  const s = raw.trim().toLowerCase().replace(/:/g, '').replace(/[_ .]+/g, '-');
  if (Object.hasOwn(ALIAS, s)) return ALIAS[s];
  return Object.hasOwn(GAMES, s) ? s : '';
}

/** Whether two names mean one game; names nobody knows, when they are the same. */
export const sameGame = (a: string, b: string): boolean => (canonGame(a) || a) === (canonGame(b) || b);

export function gameName(id: string | null | undefined): string {
  if (!id) return t('library.game.unknown');
  return GAMES[id]?.name ?? id;
}

export function gameMark(id: string | null | undefined): { mark: string; hue: number } {
  if (!id) return { mark: '?', hue: 220 };
  const g = GAMES[id];
  if (g) return { mark: g.mark, hue: g.hue };
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360;
  return { mark: id.slice(0, 3).toUpperCase(), hue: h };
}

/** A size in bytes, as KB, MB, GB. */
export function size(b: number): string {
  if (b < 1024) return `${b} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = b / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${num(v, v < 10 ? 1 : 0)} ${units[i]}`;
}

/** A length in seconds, as 12:34 or 1:02:03. */
export function length(s: number | null | undefined): string {
  if (s === null || s === undefined || !Number.isFinite(s)) return '';
  const total = Math.round(s);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(sec)}` : `${m}:${two(sec)}`;
}

/** Hours, for the totals line. */
export function hours(s: number): string {
  return num(s / 3600, s < 36_000 ? 1 : 0);
}

const dateFmt = new Map<string, Intl.DateTimeFormat>();
/** A date (and time) in the window's language: the browser's own way of it (`en-GB`) when it is the browser's language too. */
export function date(ms: number | null | undefined, withTime = true): string {
  if (ms === null || ms === undefined) return '';
  const key = `${lang()} ${withTime ? 't' : 'd'}`;
  let f = dateFmt.get(key);
  if (!f) {
    const own = typeof navigator === 'undefined' ? '' : navigator.language;
    f = new Intl.DateTimeFormat(own.split('-')[0] === lang().split('-')[0] ? own : lang(), withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' });
    dateFmt.set(key, f);
  }
  return f.format(new Date(ms));
}

/** A kind's word. */
export function kindName(k: string): string {
  return t(`library.kind.${k}`);
}

/** A file format's word (`wrpl` is a War Thunder replay). */
export function formatName(f: string): string {
  const words: Record<string, string> = {
    '3dheat': '.3dheat',
    acmi: 'Tacview ACMI',
    parquet: 'Parquet',
    csv: 'CSV',
    wrpl: '.wrpl',
    dem: '.dem',
    rec: '.rec',
    wowsreplay: '.wowsreplay',
    wotreplay: '.wotreplay',
    'ue-replay': '.replay',
    rofl: '.rofl',
    ibt: '.ibt',
    lap: '.json.tele.gz',
    glb: 'glTF',
    h3dcars: '.h3dcars',
    'model-pack': t('library.format.modelPack'),
    'figure-pack': t('library.format.figurePack'),
    watcher: t('library.format.watcher'),
  };
  return words[f] ?? f;
}
