/**
 * Suspicious play: the detector's panel (src/suspicion). Finds the checkable
 * matches among the loaded data (or files added here), checks them, lists
 * the players worth a look with the chance that they had help and how far that
 * number can be trusted, and per player the moments that stood out - when, why
 * in plain words, what the player could have known then, what else explains it
 * - with a jump into the replay through the player's eyes and the moment drawn
 * in 3D. It never gives a verdict.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { int, num, t, useLang } from '../../i18n';
import { explain, findMatches, forgetChecked, loadedFilesForSuspicion, rescore, runSuspicion, useSuspicion, type MatchRef } from '../../suspicion/client';
import type { ExplainResult } from '../../suspicion/explain';
import { clearSituationLines, watch } from '../../suspicion/jump';
import { containerOf } from '../../data/container';
import { fileStem } from '../../match/matches';
import { FAIR, MEASURED } from '../../suspicion/fair';
import { signalById } from '../../suspicion/registry';
import type { PlayerVerdict, Situation } from '../../suspicion/types';
import { useStore } from '../../state/store';
import { takeFiles } from '../panels/OpenData';
import type { MatchInfo } from '../../suspicion/worker';
import { Section } from '../controls';
import { useEngine } from '../EngineContext';
import './suspicion.css';

const clock = (s: number) => `${Math.floor(Math.max(0, s) / 60)}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, '0')}`;
// Never more than "over 95 %": the numbers were not checked against real cases, so no more can be promised.
const pct = (x: number) => (x > 0.95 ? '95 %+' : x < 0.01 ? `${num(Math.round(x * 1000) / 10)} %` : `${Math.round(x * 100)} %`);
const sharePct = (x: number) => `${num(Math.round(x * (x < 0.1 ? 1000 : 100)) / (x < 0.1 ? 10 : 1))} %`;
/** Fewer measured moments than this say little about a player. */
const LITTLE = 60;
/** Did anything about the player's play stand out at all? */
const stands = (p: PlayerVerdict) => p.llr > 0;
const reasonsOf = (p: PlayerVerdict) => Object.entries(p.signals).filter(([, x]) => x.llr > 0.05).sort((a, b) => b[1].llr - a[1].llr);

function resultOf(results: MatchInfo[], match: string): MatchInfo | undefined {
  return results.find((r) => r.match === match);
}

function roundAt(r: MatchInfo | undefined, time: number): { n: number; t0: number } | null {
  const hit = r?.rounds.find((x) => time >= x.t0 - 1 && time <= x.t1 + 1);
  return hit ? { n: hit.n, t0: hit.t0 } : null;
}

function shortMatch(name: string): string {
  return name.length > 34 ? `${name.slice(0, 32)}…` : name;
}

/** The plain-words reason of a moment. */
export function whyOf(s: Situation, r: MatchInfo | undefined, of?: PlayerVerdict): string {
  const median = s.typical;
  const rate = of?.signals[s.signal];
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
    mine: rate?.share === undefined ? '?' : sharePct(rate.share),
    others: rate?.others === undefined ? '?' : sharePct(rate.others),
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
        {st.scored && <Compared />}
        {st.scored && !verdict && <Ranking players={st.scored.players} onPick={(k) => st.set({ player: k, situation: null, explain: null })} />}
        {st.scored && verdict && <PlayerPage v={verdict} results={st.results} refs={st.refs} onBack={() => { st.set({ player: null, situation: null, explain: null }); clearSituationLines(engine); }} />}
        {st.scored && <About />}
      </div>
    </Section>
  );
}

/** What the numbers rest on, always beside them. */
function Compared() {
  const st = useSuspicion();
  const scored = st.scored!;
  const cs2 = st.results.length > 0 && st.results.every((r) => r.game === 'cs2');
  const all = scored.players.length + scored.compared.players;
  return (
    <>
      <p className="sus-hint" data-sus="hint">{cs2 && MEASURED.players ? t('suspicion.hint', { players: int(MEASURED.players), pct: `${num(MEASURED.over50, 1)} %` }) : t('suspicion.hintOther')}</p>
      {scored.compared.matches > 0 && <p className="sus-hint">{t('suspicion.compared', { players: int(scored.compared.players), matches: int(scored.compared.matches) })}</p>}
      {scored.faults.length > 0 && <p className="sus-hint" data-sus="faults">{t('suspicion.faults', { count: new Set(scored.faults.map((f) => f.match)).size })}</p>}
      {all < 50 && <p className="sus-hint">{cs2 && FAIR.cs2 ? t('suspicion.fewFair', { players: all, pros: int(MEASURED.spreadPlayers) }) : t('suspicion.few', { players: all })}</p>}
    </>
  );
}

function Ranking({ players, onPick }: { players: PlayerVerdict[]; onPick: (key: string) => void }) {
  const [calm, setCalm] = useState(false);
  const top = players.filter(stands);
  const rest = players.length - top.length;
  const shown = calm ? players : top;
  return (
    <div className="sus-ranking" data-sus="ranking">
      {top.length === 0 && <p className="sus-hint">{t('suspicion.nothing')}</p>}
      {shown.length > 0 && (
        <>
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
              {shown.map((p) => (
                <tr key={p.key} onClick={() => onPick(p.key)} data-sus="player">
                  <td className="sus-name" title={t('suspicion.player.matches', { count: p.matches.length })}><button type="button" className="sus-link">{p.name}</button></td>
                  <td className="sus-sure">{stands(p) ? <Chance v={p} /> : '–'}</td>
                  <td className="sus-reasons">{reasonsOf(p).slice(0, 2).map(([id]) => signalName(id)).join(' · ') || '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {rest > 0 && <button type="button" className="sus-link" aria-expanded={calm} data-sus="calm" onClick={() => setCalm(!calm)}>{calm ? '▾' : '▸'} {t('suspicion.calmPlayers', { count: rest })}</button>}
    </div>
  );
}

/** The chance as a mark on its range, and both in figures. */
function Chance({ v }: { v: PlayerVerdict }) {
  const [lo, hi] = v.range ?? [v.likelihood, v.likelihood];
  return (
    <>
      <div className="sus-range" title={t('suspicion.rangeWhy')}>
        <span className="band" style={{ left: `${lo * 100}%`, width: `${Math.max(2, (hi - lo) * 100)}%` }} />
        <span className="mark" style={{ left: `${v.likelihood * 100}%` }} />
      </div>
      <span>{pct(v.likelihood)}</span>
      {v.range && hi - lo >= 0.01 && <span className="sus-dim small"> {t('suspicion.range', { lo: pct(lo), hi: pct(hi) })}</span>}
    </>
  );
}

function PlayerPage({ v, results, refs, onBack }: { v: PlayerVerdict; results: MatchInfo[]; refs: MatchRef[]; onBack: () => void }) {
  const st = useSuspicion();
  const engine = useEngine();
  const signals = stands(v) ? reasonsOf(v) : [];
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
    // The data may be named by the match file, not by the table in it.
    const table = refs.find((x) => x.name === pick.match)?.files[0];
    const held = table && containerOf(table)?.file.name;
    const ok = watch(engine, { match: pick.match, ...(held ? { container: fileStem(held) } : {}), round: round?.n ?? null, player: v.name, t0: pick.t0, clock0: r?.clock0, explain: st.explain, view });
    setNotLoaded(!ok);
  };

  return (
    <div className="sus-player" data-sus="page">
      <button type="button" className="sus-link" onClick={onBack}>{t('suspicion.back')}</button>
      <h4>{v.name}</h4>
      <p className="sus-sure-line">
        {stands(v) ? t('suspicion.player.sure', { name: v.name, pct: pct(v.likelihood) }) : t('suspicion.player.calmLong', { name: v.name })}{' '}
        <span className="sus-dim">{t('suspicion.player.matches', { count: v.matches.length })}</span>
      </p>
      {stands(v) && <div className="sus-sure wide"><Chance v={v} /></div>}
      {v.moments < LITTLE && <p className="sus-hint">{t('suspicion.player.little', { n: v.moments })}</p>}
      {signals.length ? (
        <>
          <h5>{t('suspicion.player.signals')}</h5>
          <ul className="sus-signals">
            {signals.map(([id, s]) => (
              <li key={id}>
                <div className="sus-meter small"><div style={{ width: `${Math.min(100, (s.llr / 3) * 100)}%` }} /></div>
                {s.share !== undefined && s.others !== undefined
                  ? <>{signalName(id)}: {t('suspicion.player.shareLine', { mine: sharePct(s.share), others: sharePct(s.others) })}</>
                  : t('suspicion.player.signalLine', { what: signalName(id), unusual: s.unusual, n: s.n })}
                {s.matchesWith !== undefined && s.matchesWith > 1 && (s.matchesUnusual ?? 0) > 0 && <span className="sus-dim"> · {t('suspicion.player.acrossMatches', { k: s.matchesUnusual ?? 0, m: s.matchesWith })}</span>}
              </li>
            ))}
          </ul>
        </>
      ) : null}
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
                <li key={k} className={k === st.situation ? 'on' : ''} onClick={() => k !== st.situation && void open(k)} data-sus="situation">
                  <div className="sus-sit-head">
                    <button type="button" className="sus-link sus-sit-what" aria-expanded={k === st.situation}>{signalName(s.signal)}</button>
                    <span className="sus-meter tiny" title={t('suspicion.situation.score')}><span style={{ width: `${Math.min(100, (s.llr / 3) * 100)}%` }} /></span>
                  </div>
                  <div className="sus-dim">{when}</div>
                  {k === st.situation && (
                    <div className="sus-sit-body">
                      <p>{whyOf(s, r, v)}</p>
                      <Knowledge s={s} r={r} e={st.explain} loading={st.explaining} />
                      <p className="sus-else"><b>{t('suspicion.other.title')}:</b> {t(`suspicion.other.${signalById(s.signal)?.family ?? 'aim'}`)}</p>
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

function Knowledge({ s, r, e, loading }: { s: Situation; r: MatchInfo | undefined; e: ExplainResult | null; loading: boolean }) {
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
  const players = (st.scored?.players.length ?? 0) + (st.scored?.compared.players ?? 0);
  return (
    <div className="sus-about">
      <button type="button" className="sus-link" onClick={() => setOpen(!open)}>{t('suspicion.about.title')}</button>
      {open && (
        <>
          <p>{t('suspicion.about.text', { players, matches: (st.scored?.matches ?? 0) + (st.scored?.compared.matches ?? 0), prior: pct(st.prior) })}</p>
          <p>{t('suspicion.about.fair')}</p>
          <label className="sus-prior">
            {t('suspicion.about.prior')}: {pct(st.prior)}
            <input type="range" min={-3} max={-0.7} step={0.05} value={Math.log10(st.prior)} onChange={(e) => void rescore(Math.pow(10, Number(e.target.value)))} />
          </label>
          <p>{t('suspicion.forgetWhy')}</p>
          <button type="button" className="sus-ghost" data-sus="forget" onClick={() => void forgetChecked()}>{t('suspicion.forget')}</button>
        </>
      )}
    </div>
  );
}
