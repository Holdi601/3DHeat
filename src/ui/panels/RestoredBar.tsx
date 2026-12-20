/**
 * Said once, right after the start put the last work back (`session/workspaceKeep.ts`): what came back, with
 * Start empty one click away and a link to the setting that turns it off. Gone after a while, at a close, or once
 * something else is loaded or put away.
 */

import { useEffect } from "react";
import { t, useLang } from "../../i18n";
import { useShell } from "../shell/shellStore";
import { startEmpty } from "../../session/unload";
import { useRestored } from "../../session/workspaceKeep";
import "./restoredBar.css";

/** How long the note stays when nobody uses it. */
export const RESTORED_SHOW_MS = 30_000;

export function RestoredBar() {
  useLang();
  const what = useRestored((s) => s.what);
  useEffect(() => {
    if (!what) return;
    const id = window.setTimeout(
      () => useRestored.setState({ what: null }),
      RESTORED_SHOW_MS,
    );
    return () => window.clearTimeout(id);
  }, [what]);
  if (!what) return null;
  const close = () => useRestored.setState({ what: null });
  return (
    <div className="restored-bar" role="status" data-testid="restored-bar">
      <span>
        {what === "data" ? t("heat.restored.data") : t("heat.restored.view")}
      </span>
      <button
        type="button"
        className="primary small"
        onClick={() => void startEmpty()}
        data-testid="start-empty"
        data-usage="cmd:startEmpty"
      >
        {t("heat.restored.startEmpty")}
      </button>
      <button
        type="button"
        className="ghost small"
        onClick={() => {
          close();
          useShell.getState().setSettings(true);
        }}
        title={t("heat.restored.settingTitle")}
      >
        {t("heat.restored.setting")}
      </button>
      <button
        type="button"
        className="ghost small"
        onClick={close}
        aria-label={t("shell.close")}
        title={t("shell.close")}
      >
        ×
      </button>
    </div>
  );
}
