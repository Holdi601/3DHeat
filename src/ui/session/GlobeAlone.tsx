/** On the World map in a session: why the others do not see where this viewer looks and points, and the way to show them. */

import { useEffect, useState } from "react";
import { t, useLang } from "../../i18n";
import { ownOnMap, useGlobeYes } from "../../session/globeOwn";
import { useSessionStore } from "../../session/store";
import { toast } from "../shell/kit";

/** What is on the map and what is shared change in many places: looked at this often, ms. */
const LOOK_MS = 700;

export function GlobeAlone() {
  useLang();
  const yes = useGlobeYes((s) => s.yes);
  const others = useSessionStore(
    (s) =>
      s.state === "joined" &&
      s.members.some((m) => m.connected && m.id !== s.me),
  );
  const [own, setOwn] = useState(ownOnMap);
  useEffect(() => {
    if (!others) return;
    setOwn(ownOnMap());
    const id = window.setInterval(() => setOwn(ownOnMap()), LOOK_MS);
    return () => window.clearInterval(id);
  }, [others]);
  if (!others || !own || yes === own) return null;
  const show = () => {
    useGlobeYes.setState({ yes: own });
    toast(t("session.globe.shown"), "good", 8000, undefined, {
      label: t("session.globe.hide"),
      run: () => useGlobeYes.setState({ yes: "" }),
    });
  };
  return (
    <p className="globe-alone" role="status" data-testid="globe-alone">
      {t("session.globe.alone")}{" "}
      <button
        type="button"
        className="link"
        onClick={show}
        data-testid="globe-show-place"
      >
        {t("session.globe.show")}
      </button>
    </p>
  );
}
