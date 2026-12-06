/**
 * The levels folder: where 3DHeat takes the games' maps and unit models from.
 *
 * In the app (native/crates/server/src/levels.rs, the `levels_status` and
 * `levels_choose` commands): a welcome at the first start finds the folders
 * on this computer that hold maps (the one set by `HEAT3D_LEVELS`, the one
 * the browser version reads, the extractors' standard folder, the usual
 * places) and lets the user take one or pick another; Settings and the Map
 * panel show "Maps from: … (Change)". In a browser the line shows the folder
 * the local server reads, without Change (that folder is set where the server
 * starts).
 */
import { useEffect } from "react";
import { create } from "zustand";
import { t, useLang } from "../../i18n";
import { appInvoke, inApp } from "../../appHost";
import { Dialog } from "../shell/kit";
import { useStore } from "../../state/store";

export interface FoundFolder {
  path: string;
  exists: boolean;
  maps: number;
  games: number;
  modelPacks: number;
  /** Why it is offered: `current`, `env`, `browser`, `default`, `found`. */
  why: string[];
}

export interface LevelsStatus {
  current: FoundFolder;
  source: "chosen" | "env" | "default";
  chosen: boolean;
  canChoose: boolean;
  candidates: FoundFolder[];
}

/** Sent on `window` when the folder changed: the Map panel reads its maps again. */
export const LEVELS_CHANGED = "heat3d:levels-changed";

interface State {
  status: LevelsStatus | null;
  /** The folders on this computer are being looked through. */
  finding: boolean;
  dialog: "welcome" | "change" | null;
  /** The folder the dialog has selected. */
  picked: string;
  error: string;
  /** The folder changed while data was open: unit models follow after a restart. */
  restart: boolean;
}

const useLevels = create<State>(() => ({
  status: null,
  finding: false,
  dialog: null,
  picked: "",
  error: "",
  restart: false,
}));

async function status(full: boolean): Promise<LevelsStatus | null> {
  const invoke = appInvoke();
  if (!invoke) return null;
  return (
    ((await invoke("levels_status", { full }).catch(
      () => null,
    )) as LevelsStatus | null) ?? null
  );
}

/** The folder in use (fast), kept for the lines that show it. */
export async function refreshLevels(): Promise<LevelsStatus | null> {
  const s = await status(false);
  if (s)
    useLevels.setState((st) => ({
      status: { ...s, candidates: st.status?.candidates ?? [] },
    }));
  return s;
}

/** Opens the dialog and looks for folders. */
export function openLevelsDialog(kind: "welcome" | "change" = "change"): void {
  useLevels.setState({ dialog: kind, finding: true, error: "" });
  void status(true).then((s) => {
    if (!s) return useLevels.setState({ finding: false });
    // Selected: the fullest folder found (the list's order), the one in use when it holds as much.
    const best =
      s.candidates.find((c) => c.maps + c.modelPacks > 0) ?? s.current;
    const cur = s.candidates.find((c) => c.why.includes("current"));
    const picked =
      cur && cur.maps >= best.maps && cur.modelPacks >= best.modelPacks
        ? cur.path
        : best.path;
    useLevels.setState({ status: s, finding: false, picked });
  });
}

async function choose(path: string): Promise<boolean> {
  const invoke = appInvoke();
  if (!invoke || !path) return false;
  try {
    const s = (await invoke("levels_choose", { path })) as LevelsStatus;
    const hadData = !!useStore.getState().dataset;
    useLevels.setState((st) => ({
      status: { ...s, candidates: st.status?.candidates ?? [] },
      dialog: null,
      error: "",
      restart: hadData,
    }));
    if (!hadData) {
      // Nothing open yet: the page starts again, so the maps and unit models all come from the new folder.
      globalThis.location?.reload();
      return true;
    }
    globalThis.dispatchEvent?.(new Event(LEVELS_CHANGED));
    return true;
  } catch (e) {
    useLevels.setState({ error: String(e) });
    return false;
  }
}

async function pickFolder(): Promise<void> {
  const invoke = appInvoke();
  if (!invoke) return;
  const p = (await invoke("pick_folder", {
    title: t("levels.pickTitle"),
  }).catch(() => null)) as string | null;
  if (!p) return;
  useLevels.setState({ picked: p });
  // A folder picked by hand is used at once.
  await choose(p);
}

/** What a folder holds, in words. */
function holds(f: FoundFolder): string {
  if (!f.exists) return t("levels.missing");
  const parts = [t("levels.maps", { count: f.maps })];
  if (f.modelPacks) parts.push(t("levels.models", { count: f.modelPacks }));
  return parts.join(" · ");
}

const WHY = ["current", "env", "browser", "default", "found"] as const;

/** Where the folder was found, in words (the first reason that says most). */
function whyOf(f: FoundFolder): string {
  const w = WHY.find((x) => f.why.includes(x) && x !== "found") ?? "found";
  return t(`levels.why.${w}`);
}

/** The welcome at the first start and the Change dialog (the app only). */
export function LevelsFolderHost() {
  useLang();
  const { status: s, finding, dialog, picked, error } = useLevels();
  useEffect(() => {
    if (!inApp()) return;
    void refreshLevels().then((st) => {
      // The first start: the user has not picked a folder yet.
      if (st && !st.chosen && st.canChoose && !useLevels.getState().dialog)
        openLevelsDialog("welcome");
    });
  }, []);
  if (!dialog) return null;
  const close = () => useLevels.setState({ dialog: null });
  const list = s?.candidates ?? [];
  const anyMaps = list.some((c) => c.maps + c.modelPacks > 0);
  const welcome = dialog === "welcome";
  return (
    <Dialog
      title={t(welcome ? "levels.welcomeTitle" : "levels.changeTitle")}
      onClose={close}
      className="levels-dialog"
      wide
    >
      <p>{t("levels.intro")}</p>
      {finding && <p className="hint">{t("levels.finding")}</p>}
      {!finding && (
        <>
          <p className="hint">
            {anyMaps ? t("levels.foundSome") : t("levels.foundNone")}
          </p>
          <div
            className="levels-list"
            role="radiogroup"
            aria-label={t("levels.changeTitle")}
          >
            {list.map((f) => (
              <label
                key={f.path}
                className={`levels-choice${picked === f.path ? " on" : ""}`}
                data-levels-choice={f.path}
              >
                <input
                  type="radio"
                  name="levels-folder"
                  checked={picked === f.path}
                  onChange={() => useLevels.setState({ picked: f.path })}
                />
                <span className="levels-choice-text">
                  <span className="levels-path">{f.path}</span>
                  <span className="hint">
                    {holds(f)} · {whyOf(f)}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </>
      )}
      {error && <p className="error">{t("levels.error", { error })}</p>}
      <div className="dialog-actions">
        <button
          type="button"
          onClick={() => void pickFolder()}
          data-levels-pick
        >
          {t("levels.pickOther")}
        </button>
        {welcome && (
          <button type="button" onClick={close}>
            {t("levels.later")}
          </button>
        )}
        <button
          type="button"
          className="primary"
          disabled={finding || !picked}
          onClick={() => void choose(picked)}
          data-levels-use
          autoFocus
        >
          {t("levels.use")}
        </button>
      </div>
    </Dialog>
  );
}

/**
 * "Maps from: <folder> (Change)": in Settings and the Map panel. `root` is the folder the page's local server
 * named (a browser); in the app the folder in use is asked for.
 */
export function MapsFrom({ root }: { root?: string | null }) {
  useLang();
  const s = useLevels((x) => x.status);
  const restart = useLevels((x) => x.restart);
  const app = inApp();
  useEffect(() => {
    if (app && !useLevels.getState().status) void refreshLevels();
  }, [app]);
  const path = root || (app ? s?.current.path : null) || "";
  if (!path && !app) return null;
  return (
    <div className="maps-from" data-maps-from>
      <span className="maps-from-text" title={path}>
        {t("levels.from")} <span className="levels-path">{path || "…"}</span>
      </span>
      {app && s?.canChoose !== false && (
        <button
          type="button"
          className="link"
          onClick={() => openLevelsDialog("change")}
          data-maps-from-change
        >
          {t("levels.change")}
        </button>
      )}
      {restart && (
        <span className="hint">
          {t("levels.restartHint")}{" "}
          <button
            type="button"
            className="link"
            onClick={() => globalThis.location.reload()}
          >
            {t("levels.restart")}
          </button>
        </span>
      )}
    </div>
  );
}

/** The Map panel's word when it has no maps: where it looked, and what to do. `missing`: the folder is not there. */
export function NoMaps({
  root,
  missing,
}: {
  root?: string | null;
  missing?: boolean;
}) {
  useLang();
  const s = useLevels((x) => x.status);
  const app = inApp();
  const path = root || (app ? s?.current.path : null) || "";
  return (
    <div className="hint" data-no-maps>
      <p>
        {path
          ? t(missing ? "levels.noFolder" : "levels.noMapsIn", { path })
          : t("catalog.none")}
      </p>
      <p>{t(app ? "levels.fixApp" : "levels.fixBrowser")}</p>
      {app && (
        <div className="row">
          <button
            type="button"
            className="primary"
            onClick={() => openLevelsDialog("change")}
            data-no-maps-change
          >
            {t("levels.findMaps")}
          </button>
        </div>
      )}
    </div>
  );
}
