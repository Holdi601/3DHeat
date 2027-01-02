/**
 * "Your session from <date> is still there": after a start the session from before waits for the host's word
 * (`session/keptSession.ts`). In the view as a note until it is answered or put away, and in the session panel in the
 * place of everything that invites people.
 */

import { useEffect, useState } from "react";
import { dateTime, int, t, useLang } from "../../i18n";
import {
  answerKept,
  readKeptSession,
  useKeptSession,
  type KeptSession as Kept,
} from "../../session/keptSession";
import { useSessionStore } from "../../session/store";
import { toast } from "../shell/kit";
import "../panels/restoredBar.css";

async function answer(on: boolean): Promise<void> {
  const why = await answerKept(on);
  if (why) toast(t("session.kept.failed", { why }), "bad", 10000);
  else toast(t(on ? "session.kept.goesOn" : "session.kept.ended"), "good");
}

/** What going on brings back, in words. */
function whatComes(k: Kept): string {
  const who = t("session.kept.guests", {
    members: int(k.members),
    invites: int(k.invites),
  });
  if (k.public) return `${who} ${t("session.kept.public")}`;
  return k.network ? `${who} ${t("session.kept.network")}` : who;
}

function Answers() {
  const busy = useKeptSession((s) => s.busy);
  return (
    <>
      <button
        type="button"
        className="primary small"
        disabled={busy}
        onClick={() => void answer(true)}
        data-testid="kept-go-on"
      >
        {t("session.kept.goOn")}
      </button>
      <button
        type="button"
        className="small"
        disabled={busy}
        onClick={() => void answer(false)}
        data-testid="kept-end"
      >
        {t("session.kept.end")}
      </button>
    </>
  );
}

/** In the session panel, instead of the ways to invite people. */
export function KeptSessionBlock() {
  const kept = useKeptSession((s) => s.kept);
  if (!kept) return null;
  return (
    <div className="session-note" role="note" data-testid="session-kept">
      <p>
        <strong>{t("session.kept.text", { date: dateTime(kept.since) })}</strong>
      </p>
      <p className="session-hint">{whatComes(kept)}</p>
      <div className="session-inline">
        <Answers />
      </div>
    </div>
  );
}

/** In the view, once after the start; put away, the question stays in the session panel. */
export function KeptSessionBar() {
  useLang();
  const host = useSessionStore((s) => s.role === "host" && s.state === "joined");
  const kept = useKeptSession((s) => s.kept);
  const [away, setAway] = useState(false);
  // The session panel asks it itself (`KeptSessionBlock`).
  const panel = useSessionStore((s) => s.panel);
  useEffect(() => {
    if (host) void readKeptSession();
    else useKeptSession.setState({ kept: null });
  }, [host]);
  if (!kept || away || panel) return null;
  return (
    <div
      className="restored-bar kept-bar"
      role="status"
      data-testid="kept-bar"
      title={whatComes(kept)}
    >
      <span>{t("session.kept.text", { date: dateTime(kept.since) })}</span>
      <Answers />
      <button
        type="button"
        className="ghost small"
        onClick={() => setAway(true)}
        aria-label={t("shell.close")}
        title={t("shell.close")}
      >
        ×
      </button>
    </div>
  );
}
