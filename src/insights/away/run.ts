/**
 * The page's side of the search in its own thread (`worker.ts`): the data copied over a few megabytes between two
 * frames, the columns asked for later likewise, the findings handed on as they come. Stopping it ends the thread.
 */

import { CANON } from '../../data/canonical';
import { valueColumnsOf } from '../../data/cost';
import { inFrames } from '../../data/slices';
import type { Level } from '../../render/level';
import type { Dataset } from '../../state/types';
import type { CompareScope } from '../../volumes/compare';
import type { RunOptions } from '../run';
import type { InsightReport } from '../types';
import { teamMapOf } from '../../data/teamSides';
import { Few, type CoreSearch } from '../core/few';
import { keepPlan, sidesOf } from '../core/plan';
import { Sender } from './parcel';
import { rowsAlone, tellingRows } from './quick';
import type { CoreAsk, FromSearch, ToSearch } from './worker';

/**
 * Columns the search is known to read, sent before it starts; any other goes over when it is asked for. A name that
 * is missing here costs a step begun again, not a finding.
 */
const READ =
  /^(events?|match(.?id)?|source file|round.*|alive|is_?alive|health|hp|hit_?points|life|won|side|team(.?name)?|clan|player|pilot|player_?name|vehicle.*|name|type|unit_?type|kind|unit_?kind|pawn|ai|is_?ai|bot|is_?bot|is_?player|human|user_?id|steam_?id|weapon.*|gun|ammo.*|inflictor|hero|champion|agent|operator|shooter|launcher|attacker|other|victim|killer|target|place|area|callout|room|location|site|zone|gadget.*|abilit.*|item|detail|distance|launch_?distance|metres|level|souls|equip.*|networth|net_?worth|gold|score|coalition|eventobjects|sample|map(.?name)?)$/i;
/** Those asked for by earlier searches of this session. */
const learnt = new Set<string>();
const CANONICAL = new Set<string>(Object.values(CANON));

const ask = (core: CoreSearch, a: CoreAsk, onProgress: (fraction: number) => void) =>
  a.step === 'keep' ? core.keep(a.plan, onProgress) : a.step === 'count' ? core.count(a.plan, onProgress) : a.step === 'gather' ? core.gather(a.names, a.added) : core.duels(a.plan);

/**
 * `core`: the app's core holds every row (`core/few.ts`). The thread then gets the few rows the findings are judged
 * from and the core's counts over all of them, and the page's own copy, thinned or not, is not read. Where that is many
 * recordings (`many/run.ts`) the thread asks the core itself, and the page holds none of those rows.
 */
export async function searchAway(ds: Dataset, scope: CompareScope, level: Level | null, opts: RunOptions, core?: CoreSearch): Promise<InsightReport> {
  const { signal } = opts;
  let few: Few | null = null;
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  let over = false;
  try {
    return await new Promise<InsightReport>((resolve, reject) => {
      const stopped = () => reject(new DOMException('aborted', 'AbortError'));
      if (signal?.aborted) return stopped();
      signal?.addEventListener('abort', stopped, { once: true });
      const post = (m: ToSearch, transfer: ArrayBuffer[] = []) => worker.postMessage(m, transfer);
      const sender = new Sender(post);
      /** Copies in the frames' slices, until the search is over. */
      const send = (g: Generator<void, void, void>) =>
        inFrames(
          (function* () {
            while (!over && !g.next().done) yield;
          })(),
          true,
        );
      worker.onerror = (e) => reject(new Error(e.message || 'the search worker failed'));
      worker.onmessage = (e: MessageEvent<FromSearch>) => {
        const m = e.data;
        if (over) return;
        if (m.type === 'progress') opts.onProgress?.(m.progress);
        else if (m.type === 'partial') opts.onPartial?.(m.report);
        else if (m.type === 'done') resolve(m.report);
        else if (m.type === 'failed') reject(new Error(m.message));
        else if (m.type === 'learnt') learnt.add(m.column);
        else if (m.type === 'ask') {
          ask(core!, m.ask, (fraction) => over || post({ type: 'counting', fraction })).then(
            (bag) => over || post({ type: 'answer', id: m.id, bag }, [bag.bytes]),
            (e) => over || post({ type: 'answer', id: m.id, why: String((e as Error)?.message ?? e) }),
          );
        } else if (m.type === 'count') {
          const map = teamMapOf(ds);
          if (map) m.plan.columns.sides = sidesOf(map);
          core!.count(m.plan, (fraction) => over || post({ type: 'counting', fraction })).then((bag) => over || post({ type: 'counted', bag }, [bag.bytes]), reject);
        } else if (m.type === 'around') {
          const f = few!;
          f.around(m.plan)
            .then(() => send(sender.dataset('near', f.near, (name) => f.has('near', name))))
            .then(() => over || post({ type: 'near' }))
            .catch(reject);
        } else {
          learnt.add(m.column);
          const there = few && m.of !== 'few' ? few.fill(m.of, [m.column]) : Promise.resolve();
          there.then(() => send(sender.column(m.of, m.column))).then(() => over || post({ type: 'here', of: m.of, column: m.column }), reject);
        }
      };
      opts.onProgress?.({ part: 'read', fraction: 0, all: 0 });
      const filtered = new Set(scope.filters.map((f) => f.column));
      const wanted = (name: string) => READ.test(name.trim()) || CANONICAL.has(name) || filtered.has(name) || learnt.has(name);
      const model = level && level.kind === 'model' && !level.stream && level.vertices.length > 0 ? level : null;
      /** The rows to search, the level and the question. */
      function* whole(all: Dataset, send: (name: string) => boolean): Generator<void, void, void> {
        yield* sender.dataset('all', all, send);
        const id = model ? yield* sender.array(model.vertices) : -1;
        if (!over) post({ type: 'search', of: 'all', scope, pick: opts.pick, level: id, counted: !!core });
      }
      if (core && ds.native?.endToEnd) {
        const about = { plan: keepPlan(ds), rows: ds.native.rows, teams: teamMapOf(ds), names: ds.attrs.filter((a) => wanted(a.name)).map((a) => a.name) };
        // The lists; of the rows only that there are such.
        const none = new Float32Array(0);
        const ids = new Uint32Array(0);
        const lists: Dataset = { ...ds, count: 0, px: none, py: none, pz: none, time: none, lifetime: ds.lifetime && none, yaw: ds.yaw && none, personId: ids, teamId: ds.teamId && new Uint16Array(0), sessionId: ds.sessionId && ids, whole: undefined };
        send(sender.dataset('few', lists, () => false)).then(() => over || post({ type: 'many', scope, pick: opts.pick, about }), reject);
        return;
      }
      if (core) {
        Few.pick(ds, core, wanted, (v) => over || opts.onProgress?.({ part: 'read', fraction: v, all: 0.2 * v }))
          .then((f) => {
            few = f;
            return send(whole(f.all, (name) => f.has('all', name)));
          })
          .catch(reject);
        return;
      }
      send(
        (function* () {
          const values = new Set(valueColumnsOf(ds.attrs).map((a) => a.name));
          const rows = yield* tellingRows(ds);
          // Where nearly every row is one of them the whole goes over at once.
          if (rows && rows.length < ds.count / 2) {
            yield* sender.dataset('few', yield* rowsAlone(ds, rows), wanted);
            post({ type: 'search', of: 'few', scope, pick: opts.pick, level: -1 });
          }
          yield* whole(ds, (name) => wanted(name) || values.has(name));
        })(),
      ).catch(reject);
    });
  } finally {
    over = true;
    core?.close();
    worker.terminate();
  }
}
