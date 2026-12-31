/**
 * Where the session server is, from the page's address: the page served by
 * `3dheat serve` is on it (`#join`, `#host=<token>`, `#invite=<token>`); a
 * page from elsewhere (the dev server) names it with `?session=<address>`.
 * A link to a Direct session with its own certificate carries that
 * certificate's fingerprint (`&fp=<hex>`), for the guest to check.
 * The tokens are read once and taken out of the address bar, so a copied
 * address never carries them.
 */

import { t } from '../../i18n';

export interface UrlIntent {
  join: boolean;
  host: string;
  invite: string;
  server: string;
  /** The certificate's SHA-256 fingerprint the link says the host shows (hex), '' when none. */
  fp: string;
}

/** The join errors with something the person can do about them: said under the error (`session.todo.`). */
export const JOIN_TODO: ReadonlySet<string> = new Set(['inviteGone', 'hostGone', 'badPassword', 'unreachable', 'protocol', 'full', 'dropped', 'refused']);

let intent: UrlIntent | null = null;

function read(): UrlIntent {
  if (intent) return intent;
  const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
  const query = new URLSearchParams(location.search);
  const hex = (v: string | null) => (v && /^[0-9a-f]{32,128}$/i.test(v) ? v.toLowerCase() : '');
  intent = {
    join: hash.has('join') || hash.has('host') || hash.has('invite'),
    host: hex(hash.get('host')),
    invite: hex(hash.get('invite')),
    server: query.get('session') ?? '',
    fp: /^[0-9a-f]{64}$/i.test(hash.get('fp') ?? '') ? hash.get('fp')!.toLowerCase() : '',
  };
  if (intent.host || intent.invite) history.replaceState(null, '', location.pathname + location.search);
  return intent;
}

export function urlIntent(): UrlIntent {
  return read();
}

/**
 * What a person pasted to join with: an invite link, the whole invite message around it ("Copy invite message"), or
 * just the server's address. `url` is what to connect to; the token and the host's certificate are '' when not named.
 */
export function readPasted(text: string): { url: string; invite: string; fp: string } {
  const link = text.match(/https?:\/\/[^\s"'<>]+/i)?.[0] ?? text.trim();
  return {
    url: link,
    invite: link.match(/#(?:.*&)?invite=([0-9a-f]{32,128})(?![0-9a-f])/i)?.[1]?.toLowerCase() ?? '',
    fp: link.match(/[#&]fp=([0-9a-f]{64})(?![0-9a-f])/i)?.[1]?.toLowerCase() ?? '',
  };
}

/** Whether it can be a session server's address: a name with a dot, or a port behind it (half a word typed is neither). */
export function isAddress(url: string): boolean {
  return /^(https?:\/\/)?(\[[0-9a-f:]+\]|localhost|[\w-]+(\.[\w-]+)+|[\w-]+(?=:\d))(:\d{1,5})?(\/\S*)?$/i.test(url);
}

/** The server field's first value: the one named in the address, else this page's own (blank). */
export function defaultServer(): string {
  return read().server;
}

export function serverHint(): string {
  return t('session.join.hint');
}
