/**
 * Figure models built off the main thread: a kind's template from the
 * catalogue, and its full, coarse and far meshes, handed back as vertex data.
 * A ship or a tank takes up to tens of milliseconds to build, and a recording
 * names dozens of kinds; built here, no frame waits for them
 * (`render/gpuTracks/store.ts` TrackFigures).
 */

import { CATALOG, figurePackReady, installSessionPacks } from './catalog';
import { loadPackFigures, packFigureFailure, packFigurePending, packFigureReason, setPackDataRoom, setSharedFigureSource, WORKER_DATA_ROOM } from './figurepack';
import type { PackInstall } from './packWorker';
import { sharedFigureBytes } from './sharedFigure';
import { TemplateCache } from './kit';
import { meshOf, type FigureMesh } from './instances';
import { gunTable, type GunTable } from './mounts';
import { sentMesh, type ModelMesh } from './modelMesh';
import { shapeOf, type Shape } from './cabin';

export interface ModelAsk {
  kind: string;
}

/** The pack data a worker keeps (`setPackDataRoom`): the workers' room shared among them (`render/gpuTracks/store.ts`). */
export interface ModelRoom {
  room: number;
}

export interface ModelAnswer {
  kind: string;
  /** null: the catalogue has no figure for the kind. */
  models: { full: ModelMesh; coarse: ModelMesh | null; far: ModelMesh | null; longest: number; air: boolean; farPx?: number; guns?: GunTable; shape?: Shape; armed?: boolean } | null;
  /** The kind is a game model that could not be had (after `RETRY_S`), and why: `models` are its stand-in figure's. */
  standIn?: string;
  error?: string;
  /** Milliseconds in the worker: its pack data fetched (and the packs waited for), its meshes built (probes: `kindModelsState`). */
  ms?: { fetch: number; build: number };
}

/** Seconds before each further try of a game model whose fetch failed on its way; the tracks wait for it meanwhile. */
const RETRY_S = [2, 5, 10];

const templates = new TemplateCache();
const plain = (m: FigureMesh | null): ModelMesh | null => (m ? sentMesh(m) : null);

setSharedFigureSource(sharedFigureBytes);
setPackDataRoom(WORKER_DATA_ROOM);
/** The shared packs being put in place: a kind asked for after them waits for it. */
let installing: Promise<unknown> = Promise.resolve();

self.onmessage = async (e: MessageEvent<ModelAsk | PackInstall | ModelRoom>) => {
  if ('room' in e.data) {
    setPackDataRoom(e.data.room);
    return;
  }
  if ('session' in e.data) {
    const s = e.data.session;
    installing = installing.then(() => installSessionPacks(s.models, s.catalogs, s.figures)).then(() => {
      // A figure the shared pack draws under the name of one built already: built again from the pack.
      for (const k of Object.keys(s.figures?.figures ?? {})) templates.drop(k);
    });
    return;
  }
  const kind = e.data.kind;
  const t0 = performance.now();
  let fetched = t0;
  // The meshes handed over, not copied: a copy is made on the page's thread as the message is read.
  const post = (a: ModelAnswer) => {
    const m = a.models;
    const own = (x: ModelMesh | null) => (x ? { ...x, data: x.data.slice() } : null);
    const models = m ? { ...m, full: own(m.full)!, coarse: own(m.coarse), far: own(m.far) } : null;
    const transfer = new Set<ArrayBuffer>();
    for (const x of models ? [models.full, models.coarse, models.far] : []) if (x) transfer.add(x.data.buffer as ArrayBuffer);
    const ms = { fetch: fetched - t0, build: performance.now() - fetched };
    (self as unknown as Worker).postMessage({ ...a, models, ms }, [...transfer]);
  };
  // A local figure pack (`figurepack.ts`), when there is one, is in place before the first build, and the kind's data
  // from it is here before the kind is built.
  await figurePackReady;
  await installing;
  await loadPackFigures([kind]);
  for (const s of RETRY_S) {
    if (packFigureFailure(kind) !== 'retry') break;
    await new Promise((go) => setTimeout(go, s * 1000));
    await loadPackFigures([kind]);
  }
  fetched = performance.now();
  const standIn = !packFigurePending(kind) ? '' : packFigureFailure(kind) === 'retry' ? 'no answer from the server' : packFigureReason(kind);
  try {
    const entry = CATALOG[kind];
    const t = entry ? templates.get(kind, entry.build) : null;
    if (!t) {
      post({ kind, models: null });
      return;
    }
    const full = meshOf(t);
    const c = t.coarse?.();
    const fa = t.far?.();
    const guns = gunTable(t);
    post({
      kind,
      ...(standIn ? { standIn } : {}),
      models: {
        full: plain(full)!,
        coarse: plain(c ? meshOf(c) : null),
        far: plain(fa ? meshOf(fa) : null),
        longest: Math.max(t.max[0] - t.min[0], t.max[1] - t.min[1], t.max[2] - t.min[2], 0.1),
        air: t.anchor === 'centre',
        ...(t.farFromPx ? { farPx: t.farFromPx } : {}),
        ...(guns ? { guns } : {}),
        // Where people sit in it (`cabin.ts`); of a person, whether their weapon is built into the hands.
        ...(t.rig ? { armed: t.rig.armed } : { shape: shapeOf(t) }),
      },
    });
  } catch (err) {
    post({ kind, models: null, error: String(err) });
  } finally {
    // The page has its copy: kept here too, every model of a load stood in the page's memory twice.
    templates.drop(kind);
  }
};
