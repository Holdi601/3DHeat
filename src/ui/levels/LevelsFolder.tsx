/**
 * The levels folder: where 3DHeat takes the games' maps and unit models from.
 *
 * In the app (native/crates/server/src/levels.rs, the `levels_status` and
 * `levels_choose` commands): the start looks for the folders on this computer
 * that hold maps (the one set by `HEAT3D_LEVELS`, the one the browser version
 * reads, the extractors' standard folder, the usual places). Only when one of
 * them holds more than the folder in use does it ask, once, and never while
 * the games question (`plugins/Welcome.tsx`) is open: someone new has no maps
 * yet and could not answer. Settings and the Map
 * panel show "Maps from: … (Change)". In a browser the line shows the folder
 * the local server reads, without Change (that folder is set where the server
 * starts).
 */
import { useEffect, useState } from "react";
import { create } from "zustand";
import { t, useLang } from "../../i18n";
import { appInvoke, inApp } from "../../appHost";
import { Dialog } from "../shell/kit";
import { useStore } from "../../state/store";
import { useRaceStore } from "../../state/raceStore";
import { useSessionStore } from "../../session/store";
import { useGames } from "../../plugins/gamesStore";
import { welcomeDue } from "../../plugins/plugins";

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
  /** The folder used before, which has the maps the one just chosen lacks: asked whether to go back. */
  lost: FoundFolder | null;
}

export const useLevels = create<State>(() => ({
  status: null,
  finding: false,
  dialog: null,
  picked: "",
  error: "",
  restart: false,
  lost: null,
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

/** The folder to select: the fullest one found (the list's order), the one in use when it holds as much. */
export function bestFolder(s: LevelsStatus): string {
  const best = s.candidates.find((c) => c.maps + c.modelPacks > 0) ?? s.current;
  const cur = s.candidates.find((c) => c.why.includes("current"));
  return cur && cur.maps >= best.maps && cur.modelPacks >= best.modelPacks
    ? cur.path
    : best.path;
}

/** Whether the start asks for the maps folder: nobody chose one, and another folder holds more than the one in use. */
export function askAtStart(s: LevelsStatus): boolean {
  return !s.chosen && s.canChoose && bestFolder(s) !== s.current.path;
}

/** The question of the start was answered with "Not now" (this computer's own page storage). */
const ASKED_KEY = "heat3d.levels.asked";

function asked(): boolean {
  try {
    return localStorage.getItem(ASKED_KEY) === "1";
  } catch {
    return false;
  }
}

/** The games question is open, due, or not looked at yet: one question at a time. */
export function gamesQuestionFirst(
  g: Pick<ReturnType<typeof useGames.getState>, "looked" | "welcome" | "state">,
): boolean {
  return !g.looked || g.welcome || (!!g.state && welcomeDue(g.state));
}

/** Opens the dialog and looks for folders. */
export function openLevelsDialog(kind: "welcome" | "change" = "change"): void {
  useLevels.setState({ dialog: kind, finding: true, error: "" });
  void status(true).then((s) => {
    if (!s) return useLevels.setState({ finding: false });
    useLevels.setState({ status: s, finding: false, picked: bestFolder(s) });
  });
}

const held = (f?: FoundFolder | null) => (f ? f.maps + f.modelPacks : 0);

/** Uses a folder; one without any map, chosen over one that has some, is asked about first: the maps seemed gone. */
export async function choose(path: string): Promise<boolean> {
  const invoke = appInvoke();
  if (!invoke || !path) return false;
  try {
    const before = useLevels.getState().lost ?? useLevels.getState().status?.current;
    const s = (await invoke("levels_choose", { path })) as LevelsStatus;
    useLevels.setState((st) => ({
      status: { ...s, candidates: st.status?.candidates ?? [] },
      error: "",
    }));
    if (before && held(before) > 0 && held(s.current) === 0)
      useLevels.setState((st) => ({
        lost: before,
        dialog: st.dialog ?? "change",
      }));
    else useIt();
    return true;
  } catch (e) {
    const why = String((e as Error)?.message ?? e);
    useLevels.setState({
      error: /not a folder/.test(why) ? t("levels.notThere") : why,
    });
    return false;
  }
}

/** The page takes its maps from the folder in use now. */
function useIt(): void {
  // Laps on the Race tab and a session are open work too: a new start would lose them.
  const hadData = !!useStore.getState().dataset || useRaceStore.getState().laps.length > 0 || useSessionStore.getState().state !== "off";
  useLevels.setState({ dialog: null, lost: null, restart: hadData });
  // Nothing open yet: the page starts again, so the maps and unit models all come from the new folder.
  if (!hadData) globalThis.location?.reload();
  else globalThis.dispatchEvent?.(new Event(LEVELS_CHANGED));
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
  const { status: s, finding, dialog, picked, error, lost } = useLevels();
  // What the start found worth asking about; it waits until the games question is answered.
  const [due, setDue] = useState<LevelsStatus | null>(null);
  const wait = useGames(gamesQuestionFirst);
  useEffect(() => {
    if (!inApp()) return;
    let stop = false;
    void refreshLevels().then(async (st) => {
      if (!st || st.chosen || !st.canChoose || asked()) return;
      const all = await status(true);
      if (!stop && all && askAtStart(all)) setDue(all);
    });
    return () => {
      stop = true;
    };
  }, []);
  useEffect(() => {
    if (!due || wait) return;
    setDue(null);
    if (!useLevels.getState().dialog)
      useLevels.setState({
        status: due,
        dialog: "welcome",
        finding: false,
        error: "",
        picked: bestFolder(due),
      });
  }, [due, wait]);
  if (!dialog) return null;
  const close = () => {
    if (dialog === "welcome")
      try {
        localStorage.setItem(ASKED_KEY, "1");
      } catch {
        // Blocked storage: the next start asks again.
      }
    useLevels.setState({ dialog: null });
  };
  if (lost && s)
    return (
      <Dialog
        title={t("levels.changeTitle")}
        onClose={useIt}
        className="levels-dialog"
      >
        <p data-testid="levels-lost">
          {t("levels.lost", {
            path: s.current.path,
            old: lost.path,
            maps: holds(lost),
          })}
        </p>
        {error && <p className="error">{t("levels.error", { error })}</p>}
        <div className="dialog-actions">
          <button type="button" onClick={useIt} data-testid="levels-lost-keep">
            {t("levels.lostKeep")}
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => void choose(lost.path)}
            data-testid="levels-lost-back"
            autoFocus
          >
            {t("levels.lostBack")}
          </button>
        </div>
      </Dialog>
    );
  const list = s?.candidates ?? [];
  const anyMaps = list.some((c) => c.maps + c.modelPacks > 0);
  const welcome = dialog === "welcome";
  return (
    <Dialog
      title={t("levels.changeTitle")}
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
