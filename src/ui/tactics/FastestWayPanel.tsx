/**
 * "Fastest way" on the board: pick a start (a side's spawn or a spot), click
 * where to go, and see how long it takes - what players did in the demos baked
 * into the level's movement map (fastest, median, how many rounds, pro or
 * public), and the least the map allows; the times over the whole map as
 * coloured bands and the way drawn on the level. See docs/movement-maps.md.
 */

import { useRef } from "react";
import { Section } from "../controls";
import { num, t } from "../../i18n";
import { currentMap, useMoveMap } from "../../tactics/movemap/store";
import type { Seen } from "../../tactics/movemap/route";

/** The classes of gun the demos are split by, in the map's order (CLASSES of heat3d_cs2/movemap.py). */
const CLASS_LABEL: Record<string, string> = {
  all: "tactics.move.cls.all",
  rifle: "tactics.move.cls.rifle",
  dmr: "tactics.move.cls.dmr",
  smg: "tactics.move.cls.smg",
  pistol: "tactics.move.cls.pistol",
  shotgun: "tactics.move.cls.shotgun",
  lmg: "tactics.move.cls.lmg",
};

const sec = (s: number) => t("tactics.move.seconds", { s: num(s, 1) });

function SeenLine({
  seen,
  source,
  minFastest,
}: {
  seen: Seen;
  source: string | null;
  minFastest: number;
}) {
  const from =
    source === "pro"
      ? t("tactics.move.sourcePro")
      : t("tactics.move.sourcePublic");
  if (seen.n === 0)
    return <div className="hint">{t("tactics.move.seenNone")}</div>;
  return (
    <div className="hint">
      {seen.fastest !== null
        ? t("tactics.move.seen", {
            fastest: sec(seen.fastest),
            median: seen.median !== null ? sec(seen.median) : "-",
            n: num(seen.n, 0),
            source: from,
          })
        : t("tactics.move.seenThin", {
            n: num(seen.n, 0),
            need: num(minFastest, 0),
            source: from,
          })}
    </div>
  );
}

export function FastestWayPanel() {
  const st = useMoveMap();
  const fileRef = useRef<HTMLInputElement>(null);
  const m = currentMap(st);
  const a = st.answer;
  const obs = m?.obs ?? null;
  const origins = obs?.origins ?? Object.keys(m?.head.spawns ?? {});
  const classes = obs?.classes ?? ["all"];
  return (
    <Section title={t("tactics.move.title")} defaultOpen={!!m}>
      <input
        ref={fileRef}
        type="file"
        multiple
        accept=".bin"
        style={{ display: "none" }}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          void st.loadFiles(files);
        }}
      />
      {!m ? (
        <>
          <div className="hint">{t("tactics.move.none")}</div>
          <div className="tactics-tools">
            <button onClick={() => fileRef.current?.click()}>
              {t("tactics.move.pick")}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="hint">
            {obs
              ? t("tactics.move.about", {
                  matches: num(obs.matches, 0),
                  rounds: num(obs.rounds, 0),
                  source:
                    obs.source === "pro"
                      ? t("tactics.move.sourcePro")
                      : t("tactics.move.sourcePublic"),
                })
              : t("tactics.move.aboutNoDemos")}
          </div>
          <div
            className="tactics-teams"
            role="group"
            aria-label={t("tactics.move.from")}
          >
            <span className="board-seconds">{t("tactics.move.from")}</span>
            {origins.map((o, i) => (
              <button
                key={o}
                className={
                  st.from.kind === "spawn" && st.from.origin === i ? "on" : ""
                }
                onClick={() => st.setFrom({ kind: "spawn", origin: i })}
              >
                {t("tactics.move.spawn", { side: o })}
              </button>
            ))}
            <button
              className={st.from.kind === "spot" || st.pickingFrom ? "on" : ""}
              onClick={() => st.pickFrom()}
              title={t("tactics.move.fromSpotHint")}
            >
              {t("tactics.move.fromSpot")}
            </button>
          </div>
          <div className="tactics-tools">
            <label className="board-seconds">
              {t("tactics.move.class")}
              <select
                value={st.cls}
                onChange={(e) => st.setClass(e.target.value)}
              >
                {classes.map((c) => (
                  <option key={c} value={c}>
                    {CLASS_LABEL[c] ? t(CLASS_LABEL[c]) : c}
                  </option>
                ))}
              </select>
            </label>
            <label
              className="field"
              style={{ flexDirection: "row", alignItems: "center" }}
              title={t("tactics.move.knifeHint")}
            >
              <input
                type="checkbox"
                checked={st.knife}
                onChange={(e) => st.setKnife(e.target.checked)}
              />
              <span>{t("tactics.move.knife")}</span>
            </label>
          </div>
          <div className="tactics-tools">
            <button
              className={st.picking ? "on" : ""}
              onClick={() => st.setPicking(!st.picking)}
            >
              {st.picking ? t("tactics.move.stop") : t("tactics.move.click")}
            </button>
            {a && (
              <button onClick={() => st.clear()}>
                {t("tactics.move.clear")}
              </button>
            )}
          </div>
          <div className="hint">
            {st.pickingFrom
              ? t("tactics.move.pickFromHint")
              : st.picking
                ? t("tactics.move.pickHint")
                : st.status === "working"
                  ? t("tactics.move.working")
                  : ""}
          </div>
          {st.status === "error" && (
            <div className="hint">
              {t("tactics.move.error", { reason: st.message })}
            </div>
          )}
          {a && (
            <div className="move-answer">
              {a.headline ? (
                <div>
                  <strong>{sec(a.headline.seconds)}</strong>{" "}
                  <span className="hint">
                    {a.headline.basis === "seen"
                      ? t("tactics.move.basisSeen")
                      : a.seenBy === "places"
                        ? t("tactics.move.basisMap")
                        : t("tactics.move.basisEstimate")}
                  </span>
                </div>
              ) : (
                <div className="hint">{t("tactics.move.unreachable")}</div>
              )}
              {a.seen && (
                <SeenLine
                  seen={a.seen}
                  source={a.source}
                  minFastest={m.head.minFastest}
                />
              )}
              {a.seenBy === "places" && a.places && (
                <div className="hint">
                  {t("tactics.move.places", { a: a.places[0], b: a.places[1] })}
                </div>
              )}
              {a.allowed !== null && (
                <div className="hint">
                  {t(
                    st.knife
                      ? "tactics.move.allowedKnife"
                      : "tactics.move.allowed",
                    { s: sec(a.allowed) },
                  )}
                </div>
              )}
            </div>
          )}
          {st.overlay && (
            <div className="hint">
              {t("tactics.move.bands", { s: num(st.overlay.band, 1) })}
            </div>
          )}
        </>
      )}
    </Section>
  );
}
