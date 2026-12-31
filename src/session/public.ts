/**
 * Making the session public, from the host's browser: the session server
 * starts the way out the host picked (its own domain through a reverse
 * proxy, a Cloudflare Tunnel, Direct through the router, or a port
 * forward), tests it from outside,
 * and says the address to send (`/__heat3d/public`, the host's token only;
 * native/crates/server/src/public.rs).
 */

import { create } from 'zustand';
import { session } from './client';

export type PublicMode = 'own-domain' | 'cloudflare' | 'direct' | 'port-forward';

export interface PublicCheck {
  what: 'proxy' | 'public' | 'router' | 'name';
  ok: boolean;
  detail: string;
}

export type CertKind = 'self-signed' | 'ip' | 'domain' | 'duckdns';

/** What Direct (router) opened: address, port, how and until when, the certificate (native/crates/server/src/public.rs). */
export interface DirectStatus {
  address: string | null;
  port: number;
  how: 'UPnP' | 'NAT-PMP' | 'PCP' | null;
  until: number | null;
  v4: string | null;
  v4Shared: boolean;
  v6: 'none' | 'pinhole' | 'open' | 'manual' | null;
  v6Address: string | null;
  /** The host typed the address (the router did not say it). */
  typed?: boolean;
  /** The address guests used before the router's address changed, and when it changed (ms). */
  previousAddress?: string | null;
  addressChanged?: number | null;
  cert: { kind: CertKind; subject: string | null; until: number | null; fingerprint: string | null; trusted: boolean; error: string | null };
  firewall: { platform: 'windows' | 'linux' | 'other'; added: boolean; hint: string | null };
  renewError: string | null;
  /** The host's own internet name (DynDNS) guests use, when given. */
  name?: string | null;
  /** Why the router forwards nothing (it did not answer, or refused): the host forwards by hand. */
  routerError?: string | null;
  /** Where a forward by hand points: this PC's LAN address and the server's port. */
  lan?: string | null;
  /** The router's own address on the LAN (its settings page). */
  gateway?: string | null;
  /** A forward made by hand reaches the server: tested now, or remembered from before. */
  manualOk?: boolean;
}

export interface DirectMode {
  available: boolean;
  showsAddress: boolean;
  port: number;
  certChoices: CertKind[];
  certificate: CertKind;
  platform: 'windows' | 'linux' | 'other';
  firewallLeft: number[];
  /** A DuckDNS token is kept (entered once), so a DuckDNS name gets a trusted certificate. */
  duckdnsToken?: boolean;
  /** This PC's address on its LAN (the real network's, not a VPN's). */
  lan?: string | null;
}

export interface PublicStatus {
  phase: 'off' | 'starting' | 'on' | 'failed';
  mode: PublicMode | null;
  url: string | null;
  checks: PublicCheck[];
  error: string | null;
  /** The last start failed because the router did not say the public address: the host types it. */
  needsAddress?: boolean;
  modes: Record<Exclude<PublicMode, 'direct'>, { available: boolean; showsAddress: boolean; named?: boolean; url?: string | null; port?: number }> & { direct?: DirectMode };
  direct?: DirectStatus | null;
  firewallError?: string | null;
}

/** Direct's choices, given with the host's OK (nothing is asked of the router without it). */
export interface DirectStart {
  consent: true;
  cert?: CertKind;
  /** The public address, typed by the host when the router does not say it. */
  address?: string;
  /** The host's own internet name (DynDNS) guests use. */
  name?: string;
  /** The port on the router guests use. */
  publicPort?: number;
  /** A DuckDNS token, given once: the server keeps it for the certificate. */
  duckdnsToken?: string;
}

interface PublicState {
  status: PublicStatus | null;
  busy: boolean;
  /** No such service here (a server without it, or not the host). */
  missing: boolean;
}

export const usePublic = create<PublicState>(() => ({ status: null, busy: false, missing: false }));

const ROUTE = '/__heat3d/public';

function base(): string {
  const s = session.serverUrl();
  return s ? new URL(s, location.href).origin : location.origin;
}

async function call(path: string, body?: unknown): Promise<PublicStatus | null> {
  const res = await fetch(`${base()}${ROUTE}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${session.hostToken()}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 404 || res.status === 403) {
    usePublic.setState({ missing: true });
    return null;
  }
  if (!res.ok) throw new Error(String(res.status));
  const status = (await res.json()) as PublicStatus;
  usePublic.setState({ status, missing: false });
  return status;
}

export async function refreshPublic(): Promise<void> {
  try {
    await call('');
  } catch {
    usePublic.setState({ missing: true });
  }
}

/** Starts going public; resolves when the way out runs and its self-test is done (or it failed). */
export async function goPublic(mode: PublicMode, direct?: DirectStart): Promise<PublicStatus | null> {
  usePublic.setState({ busy: true });
  try {
    let s = await call('/start', { mode, ...(mode === 'direct' ? direct : {}) });
    // The server starts it in the background: asked again until it is on or failed (a first start may pull an image).
    const end = Date.now() + 240_000;
    while (s?.phase === 'starting' && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 1000));
      s = await call('');
    }
    return s;
  } finally {
    usePublic.setState({ busy: false });
  }
}

export async function stopPublic(): Promise<void> {
  usePublic.setState({ busy: true });
  try {
    await call('/stop', {});
  } finally {
    usePublic.setState({ busy: false });
  }
}

/** Tests the way in from the internet again (from this PC; see the check's words about hairpin NAT). */
export async function recheckPublic(): Promise<PublicStatus | null> {
  usePublic.setState({ busy: true });
  try {
    return await call('/check', {});
  } finally {
    usePublic.setState({ busy: false });
  }
}

/** The video's faster way (UDP): members whose video comes over TCP because UDP is blocked, and our firewall rule for it. */
export async function videoUdpStatus(): Promise<{ platform: string; blocked: { lan: number; internet: number }; rule: boolean } | null> {
  try {
    const res = await fetch(`${base()}${ROUTE}/video`, { headers: { Authorization: `Bearer ${session.hostToken()}` } });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/** Direct: our Windows firewall rule for the port added, or the ones an earlier run left removed; or the video's UDP rule (Windows asks first). */
export async function directFirewall(what: { add?: boolean; removeLeft?: boolean; videoUdp?: boolean }): Promise<PublicStatus | null> {
  usePublic.setState({ busy: true });
  try {
    return await call('/firewall', what);
  } finally {
    usePublic.setState({ busy: false });
  }
}

/**
 * What a link to the public address carries besides its token: the
 * self-signed certificate's fingerprint while Direct shows it (`&fp=<hex>`):
 * the app checks it by itself (no question), a browser guest may compare it
 * with the certificate the browser warned about.
 */
export function linkFingerprint(): string {
  const s = usePublic.getState().status;
  const fp = s?.phase === 'on' && s.mode === 'direct' && s.direct?.cert.kind === 'self-signed' ? s.direct.cert.fingerprint : null;
  return fp ? `&fp=${fp.replace(/:/g, '').toLowerCase()}` : '';
}

/** The same for a link to an address on the home network, where the server always shows its own certificate (`shown`: as its card names it). */
export function lanFingerprint(base: string, shown: string | undefined): string {
  const fp = (shown ?? '').replace(/:/g, '').toLowerCase();
  return /^https:/i.test(base) && /^[0-9a-f]{64}$/.test(fp) ? `&fp=${fp}` : '';
}

/** `AB:CD:...` from the hex a link carries; '' when it is not a SHA-256 fingerprint. */
export function fingerprintText(hex: string): string {
  return /^[0-9a-f]{64}$/i.test(hex) ? hex.toUpperCase().match(/../g)!.join(':') : '';
}

/** The public address members open (the session's own address when it is not public). */
export function publicBase(): string | null {
  const s = usePublic.getState().status;
  return s?.phase === 'on' && s.url ? s.url.replace(/\/+$/, '') : null;
}
