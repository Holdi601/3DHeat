/**
 * What a converter asks to fetch from the internet before it can read a replay (a game's own files, its engine, a
 * map): how much it is, what of, where it is kept, and the user's answer. The converter ended with the question
 * (`needsDownload`, native/crates/library/src/jobs.rs); the answer runs the same job again.
 */

import { formatBytes } from '../data/memory';
import { int, t } from '../i18n';
import { lib, type Job } from './api';
import './download.css';

export interface Download {
  /** What goes over the line, bytes. */
  bytes: number;
  /** What it takes on the disk then. */
  disk: number;
  /** `what`: engine, game, map, or a word this viewer does not know yet. */
  parts: Array<{ what: string; name: string; bytes: number }>;
  folder: string;
  /** The converter can do without, with less to show. */
  optional: boolean;
}

export function downloadOf(hint: string | null): Download | null {
  if (!hint?.startsWith('download:')) return null;
  try {
    const d = JSON.parse(hint.slice(9)) as Download;
    return d.bytes >= 0 && Array.isArray(d.parts) ? d : null;
  } catch {
    return null;
  }
}

/** One question for several replays: what two of them need is fetched, and counted, once. */
export function together(all: readonly Download[]): Download {
  const parts = new Map(all.flatMap((d) => d.parts).map((p) => [`${p.what}\n${p.name}`, p]));
  const bytes = [...parts.values()].reduce((a, p) => a + p.bytes, 0);
  const [sum, disk] = [all.reduce((a, d) => a + d.bytes, 0), all.reduce((a, d) => a + d.disk, 0)];
  return { bytes, disk: sum ? (disk * bytes) / sum : bytes, parts: [...parts.values()], folder: all[0]?.folder ?? '', optional: all.every((d) => d.optional) };
}

/** Minutes on a line of 50 Mbit/s. */
export const minutes = (bytes: number): number => Math.max(1, Math.round((bytes * 8) / 50e6 / 60));

const partWords = (p: Download['parts'][number]): string => (['engine', 'game', 'map'].includes(p.what) ? t(`library.download.${p.what}`, { name: p.name }) : p.name);

/** The parts with their sizes, and what it takes. */
export function DownloadFacts({ d }: { d: Download }) {
  return (
    <>
      <ul className="download-parts">
        {d.parts.map((p) => (
          <li key={p.what + p.name}>
            <span title={p.name}>{partWords(p)}</span>
            <span>{formatBytes(p.bytes)}</span>
          </li>
        ))}
      </ul>
      <p className="hint">{t('library.download.where', { min: int(minutes(d.bytes)), disk: formatBytes(d.disk), folder: d.folder })}</p>
    </>
  );
}

/** Gives the answer to the jobs that asked. */
export const answerDownload = (jobs: ReadonlyArray<Pick<Job, 'id'>>, yes: boolean): Promise<unknown> => Promise.all(jobs.map((j) => lib.retryJob(j.id, yes)));
