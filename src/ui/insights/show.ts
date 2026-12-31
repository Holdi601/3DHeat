/**
 * Showing findings in the view, and going back to where the user was: used by
 * the panel, the bar over the view, the numbers on the map and the commands.
 */

import type { Engine } from '../../render/engine';
import { showInsight } from '../../insights/apply';
import { fitInsight } from '../../insights/fit';
import { clearHighlight, showHighlight } from '../../insights/highlight';
import { useInsights } from '../../insights/store';
import type { Insight } from '../../insights/types';
import { useStore } from '../../state/store';

/** The kinds the chips over the list pick by, and which findings are of each. */
export const FINDING_GROUPS = ['places', 'spawns', 'players', 'arms', 'fights', 'times', 'rounds'] as const;
export type FindingGroup = (typeof FINDING_GROUPS)[number];

export function groupOf(i: Insight): FindingGroup {
  const k = i.kind;
  if (k.startsWith('spawn.')) return 'spawns';
  if (k.startsWith('players.') || k.startsWith('story.player') || k.startsWith('outcome.player') || k.startsWith('suspicion.')) return 'players';
  if (/^(contrast\.(weaponPlace|vehiclePlace|vehicle)|classPlace\.|story\.vehicle|conditions\.(range|use|pick|weapon))/.test(k)) return 'arms';
  if (k.startsWith('conditions.')) return 'fights';
  if (/^(contrast\.(sideTime|placeTime|pace)|story\.turn)/.test(k)) return 'times';
  if (k.startsWith('outcome.') || /^story\.(result|score|sides)$/.test(k)) return 'rounds';
  return 'places';
}

/** The report's findings with their number, as the list, the marks and the bar count them. */
export function numbered(list: readonly Insight[] | undefined): Map<string, number> {
  return new Map((list ?? []).map((i, n) => [i.id, n + 1]));
}

/**
 * Show a finding: its filters over those from before the first one shown, its
 * place fitted to its events, outlined and pulsed with its events marked, the
 * camera framed on it, the time line at its time.
 */
export function pickInsight(ins: Insight, engine: Engine | null): void {
  const s = useInsights.getState();
  const st = useStore.getState();
  const before = s.before ?? st.filters;
  const beforeView =
    s.beforeView ?? (engine ? { camera: engine.cameraPose(), mode: st.mode, playhead: engine.live.playhead, session: st.team.session } : null);
  s.set({ selected: ins.id, before, beforeView });
  const ds = st.dataset;
  showInsight(ins, engine, before, !ins.place || !ds);
  const redraw = () => engine?.invalidate(2);
  if ((!ins.place && !ins.moments?.length) || !ds) {
    clearHighlight(redraw);
    return;
  }
  void fitInsight(ds, ins).then((f) => {
    if (!f || useInsights.getState().selected !== ins.id) return;
    engine?.frameAround(f.x, (f.floor + f.ceil) / 2, f.z, Math.max(f.radius * 1.8, (f.ceil - f.floor) * 0.8, 2));
    showHighlight(ins.id, f, ds, redraw);
  });
}

/** The finding before or after the one shown, round and round. */
export function stepInsight(by: 1 | -1, engine: Engine | null, list: readonly Insight[] = useInsights.getState().report?.insights ?? []): void {
  if (!list.length) return;
  const at = list.findIndex((i) => i.id === useInsights.getState().selected);
  pickInsight(list[(((at < 0 ? (by > 0 ? -1 : 0) : at) + by) % list.length + list.length) % list.length], engine);
}

/** Back to the filters, the camera, the time and the match from before the first finding was shown. */
export function backToMyView(engine: Engine | null): void {
  clearHighlight(() => engine?.invalidate(2));
  const s = useInsights.getState();
  const { before, beforeView: v } = s;
  s.set({ before: null, beforeView: null, selected: null });
  const st = useStore.getState();
  if (before) st.setFilters(before);
  if (!v) return;
  if (st.mode !== v.mode) st.setMode(v.mode);
  if (useStore.getState().team.session !== v.session) useStore.getState().patchTeam({ session: v.session });
  st.seek(v.playhead);
  const place = () => {
    engine?.setCameraPose(v.camera.position, v.camera.forward);
    engine?.invalidate(3);
  };
  place();
  // A mode just switched frames the data on its next frame: the camera once more after it.
  if (st.mode !== v.mode && typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(place));
}
