/**
 * Leaving and ending a session, the same from every button (the panel's head and foot, the server card):
 *
 * - A member leaves: this viewer goes, the session goes on for everyone else.
 * - The host ends the session, after a question that names who is disconnected: in the app, its own hosted
 *   session stops (Stop hosting); a session server started on its own (`3dheat.exe`) is stopped.
 */

import { list, t } from "../i18n";
import { confirmDialog, toast } from "../ui/shell/kit";
import { inAppSession, stopHosting, useAppHosting } from "./appHosting";
import { session } from "./client";
import { useSessionStore } from "./store";

/** Named in the question at most; the rest are counted. */
const NAMED = 4;

/** The members besides this viewer who are in the session now, by name. */
export function othersInSession(
  members: ReadonlyArray<{ id: number; name: string; connected: boolean }>,
  me: number | null,
): string[] {
  return members
    .filter((m) => m.id !== me && m.connected)
    .map((m) => m.name.trim() || "?");
}

/** The question before ending: who is disconnected, by name (a few, then how many more). */
export function endQuestion(names: readonly string[]): string {
  if (!names.length) return t("session.end.confirmAlone");
  const shown =
    names.length > NAMED
      ? [
          ...names.slice(0, NAMED - 1),
          t("session.end.more", { n: names.length - (NAMED - 1) }),
        ]
      : [...names];
  return t("session.end.confirm", { names: list(shown), n: names.length });
}

/** The host's session server is the app's own (not a `3dheat.exe` it joined). */
function appOwnSession(): boolean {
  return inAppSession() && !useAppHosting.getState().status?.running;
}

/** The server's base address, for the stop of a server started on its own. */
function serverBase(): string {
  return session.serverUrl()
    ? new URL(session.serverUrl()!, location.href).origin
    : location.origin;
}

/** The host ends the session after the question; true when it ended. */
export async function endSession(): Promise<boolean> {
  const st = useSessionStore.getState();
  if (
    !(await confirmDialog(
      endQuestion(othersInSession(st.members, st.me)),
      t("session.end.button"),
    ))
  )
    return false;
  if (appOwnSession()) {
    await stopHosting();
  } else {
    await fetch(`${serverBase()}/__heat3d/server/stop`, {
      method: "POST",
      headers: { Authorization: `Bearer ${session.hostToken()}` },
    }).catch(() => undefined);
    session.leave();
  }
  toast(t("session.end.done"), "good");
  return true;
}

/** A member leaves (or stops trying to get back in): the session goes on without this viewer. */
export function leaveSession(): void {
  session.leave();
  toast(t("session.leave.done"), "good");
}
