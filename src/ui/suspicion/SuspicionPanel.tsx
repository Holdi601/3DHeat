/**
 * Suspicious play: the detector's panel (src/suspicion). Finds the checkable
 * matches among the loaded data (or files added here), checks them, ranks
 * every player by how sure the detector is that they had help, and per
 * player lists the moments that stood out - when, why in plain words, what
 * the player could have known then - with a jump into the replay through the
 * player's eyes and the moment drawn in 3D.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { int, num, t, useLang } from '../../i18n';
import type { MatchResult } from '../../suspicion/analyse';
import { explain, findMatches, loadedFilesForSuspicion, rescore, runSuspicion, useSuspicion, type MatchRef } from '../../suspicion/client';
import type { ExplainResult } from '../../suspicion/explain';
import { clearSituationLines, watch } from '../../suspicion/jump';
import type { PlayerVerdict, Situation } from '../../suspicion/types';
import { useStore } from '../../state/store';
import { takeFiles } from '../panels/OpenData';
import { Section } from '../controls';
import { useEngine } from '../EngineContext';
import './suspicion.css';

const clock = (s: number) => `${Math.floor(Math.max(0, s) / 60)}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, '0')}`;
const pct = (x: number) => (x >= 0.995 ? '99 %+' : x < 0.01 ? `${num(Math.round(x * 1000) / 10)} %` : `${Math.round(x * 100)} %`);

function resultOf(results: MatchResult[], match: string): MatchResult | undefined {
  return results.find((r) => r.match === match);
}

function roundAt(r: MatchResult | undefined, time: number): { n: number; t0: number } | null {
  const hit = r?.rounds.find((x) => time >= x.t0 - 1 && time <= x.t1 + 1);
  return hit ? { n: hit.n, t0: hit.t0 } : null;
}

function shortMatch(name: string): string {
  return name.length > 34 ? `${name.slice(0, 32)}…` : name;
}

/** The plain-words reason of a moment. */
export function whyOf(s: Situation, r: MatchResult | undefined, median: number | undefined): string {
  const name = (k: number | undefined) => (k !== undefined && r?.players[k] ? r.players[k].name : t('suspicion.someone'));
  const odds = s.pLegit > 0 && s.pLegit < 0.5 ? t('suspicion.odds', { n: int(Math.max(2, Math.round(1 / s.pLegit))) }) : t('suspicion.odds', { n: 2 });
  const f = s.facts ?? {};
  const one = (x: number) => num(x, 1);
  const values: Record<string, string | number> = {
    player: name(s.player),
    target: name(s.target),
    odds,
    value: s.signal === 'follow' ? int(Math.round(s.value * 100)) : s.signal === 'damage' ? int(Math.round(s.value)) : s.signal === 'rof' ? num(s.value, 3) : num(s.value, 1),
    median: median === undefined || !Number.isFinite(median) ? '?' : s.signal === 'silent' ? num(median, 2) : num(median, 1),
    ms: int(Math.round(s.value * 1000)),
    secs: one(Math.max(0.5, s.t1 - s.t0 - 0.5)),
  };
  if (['reaction', 'trigger', 'next'].includes(s.signal) && median !== undefined) values.median = int(Math.round(median * 1000));
  for (const [k, v] of Object.entries(f)) values[k] = typeof v === 'number' ? num(v) : v;
  const key = `suspicion.why.${s.signal}`;
  const text = t(key, values);
  return text === key ? t('suspicion.why.other', values) : text;
}

function signalName(id: string): string {
  const k = `suspicion.signal.${id}`;
  const v = t(k);
  return v === k ? id : v;
}

export function SuspicionPanel() {
  useLang();
  const st = useSuspicion();
  const dataset = useStore((s) => s.dataset);
  const engine = useEngine();
  const pickRef = useRef<HTMLInputElement>(null);
  const dirRef = useRef<HTMLInputElement>(null);
  const [extra, setExtra] = useState<File[]>([]);

  // The checkable matches among the loaded data and the files added here.
  useEffect(() => {
    let alive = true;
    void findMatches([...loadedFilesForSuspicion(), ...extra]).then((f) => alive && st.set({ refs: f.refs, withoutView: f.withoutView }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataset, extra]);

  const verdict = st.scored?.players.find((p) => p.key === st.player) ?? null;

  return (
    <Section title={t('suspicion.title')}>
      <div className="sus" data-sus="panel">
        {!st.scored && <p className="sus-intro">{t('suspicion.intro')}</p>}
        <div className="sus-row">
          <button type="button" data-sus="run" disabled={st.running || !st.refs.length} onClick={() => void runSuspicion(st.refs)}>
            {st.refs.length ? t('suspicion.runCount', { count: st.refs.length }) : t('suspicion.run')}
          </button>
          <button type="button" className="sus-ghost" onClick={() => pickRef.current?.click()}>{t('suspicion.addMatches')}</button>
          <button type="button" className="sus-ghost" onClick={() => dirRef.current?.click()}>{t('suspicion.addFolder')}</button>
          <input ref={pickRef} data-sus="files" type="file" multiple hidden accept=".parquet,.json,.3dheat" onChange={(e) => setExtra((x) => [...x, ...Array.from(e.target.files ?? [])])} />
          <input ref={dirRef} type="file" multiple hidden {...({ webkitdirectory: '' } as Record<string, string>)} onChange={(e) => setExtra((x) => [...x, ...Array.from(e.target.files ?? [])])} />
        </div>
        {!st.refs.length && !st.running && <p className="sus-hint">{t('suspicion.none')}</p>}
        {st.withoutView > 0 && <p className="sus-hint">{t('suspicion.noView', { count: st.withoutView })}</p>}
        {st.running && (
          <div className="sus-progress" data-sus="progress">
            <div className="sus-bar"><div style={{ width: `${(100 * st.done) / Math.max(1, st.total)}%` }} /></div>
            <span>{t('suspicion.running', { done: st.done, total: st.total })}</span>
          </div>
        )}
        {st.failed.length > 0 && <p className="sus-hint">{t('suspicion.failed', { count: st.failed.length, names: st.failed.slice(0, 3).join(', ') })}</p>}
        {st.scored && st.scored.players.length < 50 && <p className="sus-hint">{t('suspicion.few', { players: st.scored.players.length })}</p>}
        {st.scored && !verdict && <Ranking players={st.scored.players} onPick={(k) => st.set({ player: k, situation: null, explain: null })} />}
        {st.scored && verdict && <PlayerPage v={verdict} results={st.results} refs={st.refs} onBack={() => { st.set({ player: null, situation: null, explain: null }); clearSituationLines(engine); }} />}
        {st.scored && <About />}
      </div>
    </Section>
  );
}

function Ranking({ players, onPick }: { players: PlayerVerdict[]; onPick: (key: string) => void }) {
  const shown = players.slice(0, 60);
  if (!shown.length) return <p className="sus-hint">{t('suspicion.nothing')}</p>;
  return (
    <div className="sus-ranking" data-sus="ranking">
      <h4>{t('suspicion.ranking')}</h4>
      <table>
        <thead>
          <tr>
            <th>{t('suspicion.col.player')}</th>
            <th>{t('suspicion.col.sure')}</th>
            <th>{t('suspicion.col.why')}</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((p) => {
            const reasons = Object.entries(p.signals).filter(([, s]) => s.llr > 0.05).sort((a, b) => b[1].llr - a[1].llr).slice(0, 2).map(([id]) => signalName(id));
            return (
              <tr key={p.key} onClick={() => onPick(p.key)} data-sus="player">
                <td className="sus-name" title={t('suspicion.player.matches', { count: p.matches.length })}>{p.name}</td>
                <td className="sus-sure">
                  <div className="sus-meter"><div className={p.likelihood >= 0.5 ? 'hot' : p.likelihood >= 0.1 ? 'warm' : ''} style={{ width: `${Math.max(2, p.likelihood * 100)}%` }} /></div>
                  <span>{pct(p.likelihood)}</span>
                </td>
                <td className="sus-reasons">{reasons.join(' · ') || '–'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function PlayerPage({ v, results, refs, onBack }: { v: PlayerVerdict; results: MatchResult[]; refs: MatchRef[]; onBack: () => void }) {
  const st = useSuspicion();
  const engine = useEngine();
  const signals = Object.entries(v.signals).filter(([, s]) => s.llr > 0.05).sort((a, b) => b[1].llr - a[1].llr);
  const top = v.top.slice(0, 20);
  const pick = st.situation !== null ? top[st.situation] : null;
  const [notLoaded, setNotLoaded] = useState(false);

  const open = async (k: number) => {
    const s = top[k];
    st.set({ situation: k, explain: null, explaining: true });
    setNotLoaded(false);
    const ref = refs.find((r) => r.name === s.match);
    if (!ref) {
      st.set({ explaining: false });
      return;
    }
    try {
      const e = await explain(ref, { player: s.player, target: s.target, t0: s.t0, t1: s.t1 });
      if (useSuspicion.getState().situation === k) st.set({ explain: e, explaining: false });
    } catch {
      st.set({ explaining: false });
    }
  };

  const go = (view: 'eyes' | 'above') => {
    if (!pick) return;
    const r = resultOf(results, pick.match);
    const round = roundAt(r, pick.t0);
    const ok = watch(engine, { match: pick.match, round: round?.n ?? null, player: v.name, t0: pick.t0, explain: st.explain, view });
    setNotLoaded(!ok);
  };

  return (
    <div className="sus-player" data-sus="page">
      <button type="button" className="sus-link" onClick={onBack}>{t('suspicion.back')}</button>
      <h4>{v.name}</h4>
      <p className="sus-sure-line">{t('suspicion.player.sure', { name: v.name, pct: pct(v.likelihood) })} <span className="sus-dim">{t('suspicion.player.matches', { count: v.matches.length })}</span></p>
      {signals.length ? (
        <>
          <h5>{t('suspicion.player.signals')}</h5>
          <ul className="sus-signals">
            {signals.map(([id, s]) => (
              <li key={id}>
                <div className="sus-meter small"><div style={{ width: `${Math.min(100, (s.llr / 3) * 100)}%` }} /></div>
                {t('suspicion.player.signalLine', { what: signalName(id), unusual: s.unusual, n: s.n })}
                {s.matchesWith !== undefined && s.matchesWith > 1 && (s.matchesUnusual ?? 0) > 0 && <span className="sus-dim"> · {t('suspicion.player.acrossMatches', { k: s.matchesUnusual ?? 0, m: s.matchesWith })}</span>}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="sus-hint">{t('suspicion.player.calm')}</p>
      )}
      {top.length > 0 && (
        <>
          <h5>{t('suspicion.situations')}</h5>
          <ol className="sus-situations" data-sus="situations">
            {top.map((s, k) => {
              const r = resultOf(results, s.match);
              const round = roundAt(r, s.t0);
              const when = round
                ? t('suspicion.situation.when', { match: shortMatch(s.match), round: round.n, from: clock(s.t0 - round.t0), to: clock(s.t1 - round.t0) })
                : t('suspicion.situation.whenNoRound', { match: shortMatch(s.match), from: clock(s.t0), to: clock(s.t1) });
              return (
                <li key={k} className={k === st.situation ? 'on' : ''} onClick={() => void open(k)} data-sus="situation">
                  <div className="sus-sit-head">
                    <span className="sus-sit-what">{signalName(s.signal)}</span>
                    <span className="sus-meter tiny" title={t('suspicion.situation.score')}><span style={{ width: `${Math.min(100, (s.llr / 3) * 100)}%` }} /></span>
                  </div>
                  <div className="sus-dim">{when}</div>
                  {k === st.situation && (
                    <div className="sus-sit-body">
                      <p>{whyOf(s, r, st.scored?.signals[s.signal]?.median)}</p>
                      <Knowledge s={s} r={r} e={st.explain} loading={st.explaining} />
                      <div className="sus-row">
                        <button type="button" data-sus="watch" onClick={(ev) => { ev.stopPropagation(); go('eyes'); }}>{t('suspicion.situation.watch')}</button>
                        <button type="button" className="sus-ghost" onClick={(ev) => { ev.stopPropagation(); go('above'); }}>{t('suspicion.situation.above')}</button>
                        <button type="button" className="sus-ghost" onClick={(ev) => { ev.stopPropagation(); clearSituationLines(engine); }}>{t('suspicion.clearLines')}</button>
                      </div>
                      {notLoaded && (
                        <p className="sus-hint">
                          {t('suspicion.situation.notLoaded')}{' '}
                          <button type="button" className="sus-link" onClick={(ev) => { ev.stopPropagation(); const ref = refs.find((x) => x.name === s.match); if (ref) takeFiles(ref.files.map((f) => ({ file: f, relativePath: f.name }))); }}>{t('suspicion.situation.load')}</button>
                        </p>
                      )}
                      <p className="sus-dim small">{t('suspicion.lines')}</p>
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      )}
    </div>
  );
}

function Knowledge({ s, r, e, loading }: { s: Situation; r: MatchResult | undefined; e: ExplainResult | null; loading: boolean }) {
  const target = s.target !== undefined && r ? r.players[s.target]?.name ?? t('suspicion.someone') : null;
  const facts = useMemo(() => {
    if (!e || target === null) return null;
    const n = e.samples.length || 1;
    const seen = e.samples.filter((x) => x.seen).length;
    const ways = new Set<string>();
    for (const x of e.samples) if (x.know && x.know !== 'sight') ways.add(x.know);
    return { seenShare: seen / n, ways: [...ways], heard: e.sounds.filter((x) => x.heard).length, sounds: e.sounds.length, mates: e.mates.filter((m) => m.saw).map((m) => m.name) };
  }, [e, target]);
  if (target === null) return null;
  if (loading || !e || !facts) return <p className="sus-dim">{t('suspicion.know.loading')}</p>;
  return (
    <div className="sus-know" data-sus="know">
      <h6>{t('suspicion.know.title')}</h6>
      <div className="sus-strip">
        {e.samples.map((x, k) => (
          <span key={k} className={x.seen ? 'seen' : x.know ? 'known' : 'hidden'} title={`${num(Math.round((x.t - s.t0) * 10) / 10)} s`} />
        ))}
      </div>
      <div className="sus-legend">
        <span className="seen" /> {t('suspicion.know.legendSeen')} <span className="known" /> {t('suspicion.know.legendKnown')} <span className="hidden" /> {t('suspicion.know.legendHidden')}
      </div>
      <p>{facts.seenShare > 0 ? t('suspicion.know.seenShare', { target, pct: `${Math.round(facts.seenShare * 100)} %` }) : t('suspicion.know.neverSeen', { target })}</p>
      <p>{facts.ways.length ? t('suspicion.know.ways', { ways: facts.ways.map((w) => t(`suspicion.know.how.${w}`)).join(', ') }) : t('suspicion.know.noWays', { target })}</p>
      {facts.sounds > 0 && <p>{t('suspicion.know.sounds', { target, count: facts.sounds, heard: facts.heard })}</p>}
      {facts.heard > 0 && !facts.ways.includes('sound') && !facts.ways.includes('team-sound') && <p>{t('suspicion.know.heardMoved', { target, count: facts.heard })}</p>}
      {facts.mates.length > 0 && <p>{t('suspicion.know.mates', { target, names: facts.mates.join(', ') })}</p>}
    </div>
  );
}

function About() {
  const st = useSuspicion();
  const [open, setOpen] = useState(false);
  const players = st.scored?.players.length ?? 0;
  return (
    <div className="sus-about">
      <button type="button" className="sus-link" onClick={() => setOpen(!open)}>{t('suspicion.about.title')}</button>
      {open && (
        <>
          <p>{t('suspicion.about.text', { players, matches: st.scored?.matches ?? 0, prior: pct(st.prior) })}</p>
          <p>{t('suspicion.about.fair')}</p>
          <label className="sus-prior">
            {t('suspicion.about.prior')}: {pct(st.prior)}
            <input type="range" min={-3} max={-0.7} step={0.05} value={Math.log10(st.prior)} onChange={(e) => rescore(Math.pow(10, Number(e.target.value)))} />
          </label>
        </>
      )}
    </div>
  );
}
