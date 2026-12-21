/**
 * What a converted flight recording is called, by the rule every 3DHeat converter follows:
 *
 *   <Map>/<Map>_<Mode>_<Type>_<date>-<time>[-<what else its name holds>].3dheat
 *
 * `_` stands only between fields, `-` inside one; what a recording does not say is `unknown-mode` or `unknown-type`,
 * never a guess. DCS has no game modes: what is played is the mission or campaign its recording's name says, and the
 * type is who recorded it (a server, a client, single player). This is the DCS part of `match_name.py`, which the
 * Python converters carry; match-name.test.mjs holds the same examples as its tests.
 */

const PLAIN = { ø: 'o', Ø: 'O', ł: 'l', Ł: 'L', đ: 'd', Đ: 'D', ß: 'ss', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', ı: 'i', þ: 'th', Þ: 'Th', ð: 'd', '&': '-and-', '+': '-plus-', "'": '', '’': '' };

/** Any text as one field: plain letters and digits, `-` for everything else. */
export function text(s) {
  return String(s ?? '')
    .replace(/[øØłŁđĐßæÆœŒıþÞð&+'’]/g, (c) => PLAIN[c])
    .normalize('NFKD')
    // eslint-disable-next-line no-control-regex
    .replace(/[^\x00-\x7f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const RECORDING = /^Tacview-(\d{4})(\d\d)(\d\d)-(\d{6})-DCS(?:-(Host|Client))?(?:-(.+))?$/i;

/** A recording's mission as `[mode, what else the name holds]` (the round, the version, the server's number). */
export function dcsMission(name) {
  let s = String(name ?? '');
  if (!s) return ['unknown-mode', ''];
  let m = /^BlueFlag_[A-Za-z]+_(\d{4})(?:_(\d+))?$/.exec(s);
  if (m) return [`BlueFlag-${m[1]}`, m[2] ? `round${m[2]}` : ''];
  m = /^SPS-Contention-(?:(?:Caucasus|Syria|PG|PersianGulf|GermanyCW|Sinai|Kola|Marianas\w*|Normandy\w*|Nevada|Afghanistan|Iraq)-)?([A-Za-z]+)(?:-(E\d*))?$/.exec(s);
  if (m) return [`SPS-Contention-${m[1]}`, m[2] ?? ''];
  const rest = [];
  m = /^(Server_\d+)_/.exec(s);
  if (m) {
    rest.push(text(m[1]));
    s = s.slice(m[0].length);
  }
  m = /[_ ](?:Version[_ ]?|v\.?)?(\d+(?:\.\d+)+)$/i.exec(s);
  if (m) {
    rest.push(`v${text(m[1])}`);
    s = s.slice(0, m.index);
  }
  s = s.replace(/_Version$/i, '').replace(/_(?:Cauc|Caucasus|Syria|PG|Germany\w*)(?=_|$)/g, '');
  return [text(s) || 'unknown-mode', rest.join('-')];
}

/** `{ folder, name }` of a recording: `stem` its file name without endings, `map` the theatre it is on (or null). */
export function recordingName(stem, map) {
  const folder =
    text(map)
      .split('-')
      .map((w) => w.slice(0, 1).toUpperCase() + w.slice(1))
      .join('-') || 'unknown-map';
  const m = RECORDING.exec(stem);
  const [mode, rest] = m ? dcsMission(m[6]) : ['unknown-mode', ''];
  const type = m ? ({ host: 'Server', client: 'Client' }[(m[5] ?? '').toLowerCase()] ?? 'Single-Player') : 'unknown-type';
  const id = m ? [m[1], m[2], m[3], m[4], rest].filter(Boolean).join('-') : text(stem) || 'unnamed';
  return { folder, name: [folder, mode, type, id].join('_') };
}

/** What says that a stored file and a recording are one: the mission and the id, or the name itself. */
export function recordingKey(stem) {
  const f = stem.split('_');
  if (f.length >= 4 && !/^Tacview-/i.test(stem) && !f.some((x) => text(x) !== x)) return `${f[1]}~${f[f.length - 1]}`.toLowerCase();
  const { name } = recordingName(stem, 'x');
  const g = name.split('_');
  return `${g[1]}~${g[3]}`.toLowerCase();
}
