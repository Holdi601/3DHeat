/**
 * What somebody opened: data the viewer reads, laps, replays as a game wrote
 * them, or something 3DHeat cannot read. Whatever it is, opening it does
 * something that can be seen (2026-12-31: a demo picked on the start screen
 * changed nothing but a line far down in the side panel). `takeFiles`
 * (ui/panels/OpenData.tsx) acts on the answer.
 *
 * The replays are the ones the plugins' manifests name, so a new game is
 * known here with its manifest.
 */

import { filterDataFiles, offerReplays, type PickedFile } from '../data/filePick';
import { MANIFESTS } from '../plugins/plugins';

/** `.dem` -> the plugins that turn such a file into a match. */
const RAW = new Map<string, string[]>();
for (const m of MANIFESTS)
  for (const r of m.replays ?? [])
    for (const p of r.patterns ?? []) {
      const ext = p.replace(/^\*/, '').toLowerCase();
      const of = RAW.get(ext) ?? [];
      if (!of.includes(m.id)) of.push(m.id);
      RAW.set(ext, of);
    }

/** The replay formats of all games. */
export const RAW_EXTENSIONS: readonly string[] = [...RAW.keys()];
offerReplays(RAW_EXTENSIONS);

/** The plugins whose games write files of this name's kind; none for a file that is no game's replay. */
export function pluginsOfReplay(name: string): readonly string[] {
  return RAW.get(/\.[^.\\/]+$/.exec(name.toLowerCase())?.[0] ?? '') ?? [];
}

/** Lap files by their name; a `.json` can say it is one inside (`lapsInside`). */
const LAP = /(\.session\.json|\.ibt|\.json\.tele\.gz|\.h3dcars)$/i;
const LAP_FORMAT = /"format"\s*:\s*"heat3d-(lap|session)"/;

/** Of a few `.json` files, those that say they hold laps. */
async function lapsInside(files: readonly PickedFile[]): Promise<Set<PickedFile>> {
  const out = new Set<PickedFile>();
  for (const f of files.filter((x) => /\.json$/i.test(x.file.name) && !LAP.test(x.file.name)).slice(0, 50))
    if (LAP_FORMAT.test(await f.file.slice(0, 2048).text().catch(() => ''))) out.add(f);
  return out;
}

export interface Sorted {
  /** What the Source panel reads. The whole pick is handed to it (levels, layouts and the like go along). */
  data: boolean;
  /** A saved session (`.3dheat-session`): views, notes and the data it names. */
  session: PickedFile | null;
  laps: PickedFile[];
  replays: PickedFile[];
}

/** Read by the Source panel though they are no table by name: a match in one file, and documents beside a match. */
const BESIDE = /\.(3dheat|json)$/i;
const SESSION = /\.3dheat-session$/i;

/** What of a pick is what. Data goes first: a folder of matches with their replays beside them opens the matches. */
export async function sortFiles(files: PickedFile[]): Promise<Sorted> {
  const inside = await lapsInside(files);
  const isLap = (f: PickedFile) => inside.has(f) || LAP.test(f.file.name);
  const names = new Set(files.map((f) => f.relativePath || f.file.name));
  const laps = files.filter((f) => isLap(f) || names.has(`${f.relativePath || f.file.name}.tele.gz`));
  const rest = files.filter((f) => !laps.includes(f));
  const { accepted, levels } = filterDataFiles(rest);
  const data = accepted.length + levels.length > 0 || rest.some((f) => BESIDE.test(f.file.name) && f.file.size > 0);
  return { data, session: files.find((f) => SESSION.test(f.file.name)) ?? null, laps, replays: files.filter((f) => pluginsOfReplay(f.file.name).length > 0) };
}
