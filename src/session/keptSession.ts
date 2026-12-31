/**
 * The session from before, after the app was started again: it is still there, on this PC only, and lets nobody in until
 * the host goes on with it or ends it (the session server's card, `kept`; `Keeper::hold` in native/crates/session).
 */

import { create } from "zustand";
import { session } from "./client";
import { usePublic, refreshPublic } from "./public";
import { noteNetworkAsked } from "./appHosting";

export interface KeptSession {
  /** When it began, and when it was last used (ms). */
  since: number;
  used: number;
  /** Members besides the host, and the invite links that still hold. */
  members: number;
  invites: number;
  password: boolean;
  /** Going on opens it to the network, and to the internet, again. */
  network: boolean;
  public: boolean;
}

/** `answered` counts the answers: whatever shows who can reach the session reads it again. */
export const useKeptSession = create<{
  kept: KeptSession | null;
  busy: boolean;
  answered: number;
}>(() => ({ kept: null, busy: false, answered: 0 }));

/** The card's `kept`, checked; null for none (and from an older server). */
export function keptOf(card: unknown): KeptSession | null {
  const k = (card as { kept?: Partial<KeptSession> | null } | null)?.kept;
  if (!k || typeof k !== "object") return null;
  const n = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) ? v : 0;
  return {
    since: n(k.since) || n(k.used),
    used: n(k.used),
    members: n(k.members),
    invites: n(k.invites),
    password: k.password === true,
    network: k.network === true,
    public: k.public === true,
  };
}

async function ask(
  path: string,
  method: "GET" | "POST",
): Promise<Record<string, unknown> | null> {
  const url = session.serverUrl();
  const base = url ? new URL(url, location.href).origin : location.origin;
  const res = await fetch(`${base}/__heat3d/server${path}`, {
    method,
    headers: { Authorization: `Bearer ${session.hostToken()}` },
  });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as Record<string, unknown>;
}

/** Asked by the host's window each time it is in its session. */
export async function readKeptSession(): Promise<void> {
  const card = await ask("", "GET").catch(() => null);
  useKeptSession.setState({ kept: keptOf(card) });
}

/** The host's one click: `on` goes on with it as it was, else it is ended. Says why when that did not work, else null. */
export async function answerKept(on: boolean): Promise<string | null> {
  if (useKeptSession.getState().busy) return null;
  useKeptSession.setState({ busy: true });
  try {
    const a = await ask(on ? "/kept/go-on" : "/kept/end", "POST");
    useKeptSession.setState((s) => ({ kept: null, answered: s.answered + 1 }));
    if (a?.network === "network") void noteNetworkAsked();
    // The way to the internet starts in the background; the panel follows it.
    if (a?.public === true && !usePublic.getState().missing)
      void refreshPublic();
    return typeof a?.error === "string" ? a.error : null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  } finally {
    useKeptSession.setState({ busy: false });
  }
}
