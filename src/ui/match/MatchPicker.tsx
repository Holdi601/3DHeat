import { useEffect, useMemo, useState } from 'react';
import { int, t } from '../../i18n';
import { matchOfRow } from '../../data/matchRows';
import { beginsWithName, bestNamed } from '../../data/matchNames';
import { entriesOfMatch, matchesSteps, pickedMatches, type MatchEntry, type MatchSet } from '../../match/matches';
import { pickMatches } from '../../match/pick';
import { useSoon } from '../useSoon';
import { killWeapon, type GameMatch } from '../../match/wtMatch';
import { useMatchStore } from '../../state/matchStore';
import { useStore } from '../../state/store';
import type { MatchDoc } from '../../match/matchDoc';
import { Section } from '../controls';
import { SortControl, SortTh } from '../sort/SortControl';
import { useRecent, useSort, useSorted, type Sort } from '../sort/useSort';
import { useEngine } from '../EngineContext';
import { partyName, personAt, tracksShown, unitByUid, unitsOf, vehicleOf, type Unit } from '../replay/units';
import { selectAndFollow } from '../replay/ReplayOverlay';
import { flyTo } from '../replay/replayView';
import { clock } from '../replay/hooks';
import { eventRows } from '../replay/replayData';
import type { Dataset } from '../../state/types';
import { NoteBadge } from '../notes/NoteBadge';
import { useStagedCount } from '../Staged';
import { useShell } from '../shell/shellStore';
import { WindowedList } from '../WindowedList';

function duration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A match's name and second line: from its summary when one is loaded, else its id. */
function describe(e: MatchEntry, games: GameMatch[], docs: MatchDoc[]): { name: string; sub: string } {
  const g = bestNamed(games, (x) => x.match === e.id, (x) => beginsWithName(e.id, x.match));
  if (g) return { name: `${g.map} · ${g.mission || g.battleClass}`, sub: g.started.replace('T', ' ').replace(/\+.*$/, '') };
  const doc = docs.find((d) => d.match === e.id);
  if (doc) return { name: `${doc.teams.join(` ${t('match.matches.vs')} `)}`, sub: doc.map };
  return { name: e.id, sub: '' };
}

const NO_ENTRIES: MatchEntry[] = [];

/** A name without the count the data's name carries (`data/msg.ts`): the line under it says how many moments, once. */
export function withoutCount(name: string, rows: number): string {
  for (const k of ['data.builder.rows', 'match.picker.rows']) {
    const said = ` · ${t(k, { count: rows })}`;
    if (name.endsWith(said)) return name.slice(0, -said.length);
  }
  return name;
}

/** Entries that are the rounds of one match ("Round 01", CS2's "<match> #03") are called rounds, not matches. */
export function areRounds(names: readonly string[]): boolean {
  return names.length > 1 && names.every((n) => /^(round|runde)\s*\d+$/i.test(n.trim()) || /\s#\d+$/.test(n));
}

/**
 * The matches in the loaded replay: one, several or all of them played back
 * at once. A click picks one; the box beside it adds or takes away one more.
 */
export function MatchPicker() {
  const engine = useEngine();
  const docks = useShell((s) => s.layout === 'docks');
  const dataset = useStore((s) => s.dataset);
  const filters = useStore((s) => s.filters);
  const session = useStore((s) => s.team.session);
  const games = useMatchStore((s) => s.games);
  const docs = useMatchStore((s) => s.docs);
  const mode = useStore((s) => s.mode);
  // The warm-up's job (`warmMatch.ts`), shared: whole in the render it was 65 ms as the tab opened with the data.
  const set = useSoon(matchesSteps, dataset) ?? null;
  const replay = mode === 'team';
  const picked0 = set ? pickedMatches(set, filters, session) : null;
  // The replay is of one match: with several loaded and none picked, the biggest.
  useEffect(() => {
    if (!replay || !dataset || !set || set.entries.length < 2 || picked0 !== null) return;
    const biggest = set.entries.reduce((a, b) => (b.rows > a.rows ? b : a));
    pickMatches(dataset, [biggest.index]);
  }, [replay, dataset, set, picked0]);
  const recent = useRecent('match.picker');
  const sort = useSort<MatchEntry>(
    'match.picker',
    [
      { id: 'order', label: t('ui.sort.order'), key: null },
      { id: 'recent', label: t('ui.sort.recent'), key: (e) => recent.at(e.id), kind: 'number' },
      { id: 'name', label: t('ui.sort.name'), key: (e) => describe(e, games, docs).name },
      { id: 'duration', label: t('ui.sort.duration'), key: (e) => e.end - e.start, kind: 'number' },
      { id: 'rows', label: t('ui.sort.rows'), key: (e) => e.rows, kind: 'number' },
    ],
    'order',
  );
  const entries = useSorted(set?.entries ?? NO_ENTRIES, sort, [recent.at, games, docs]);
  if (!dataset || !set) {
    return (
      <Section title={t('match.picker.title')} defaultOpen>
        <div className="hint">{t('match.picker.noData')}</div>
      </Section>
    );
  }
  const picked = pickedMatches(set, filters, session);
  const isOn = (e: MatchEntry) => picked === null || picked.includes(e.index);
  // The figure replay plays one match or all of them; the heat adds up any set.
  const multi = set.via === 'column' && mode !== 'team';
  const rounds = areRounds(set.entries.map((e) => describe(e, games, docs).name));
  // Pick, and bring them into view: matches on different maps are kilometres apart.
  const pick = (picked: number[] | null) => {
    const b = pickMatches(dataset, picked);
    if (b && engine) {
      const r = 0.5 * Math.hypot(b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ);
      engine.frameAround((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2, Math.max(r, 1));
    }
  };
  return (
    <Section title={!rounds ? t('match.picker.title') : t('match.picker.titleRounds')} id="match.picker.title" defaultOpen right={<span className="count">{set.entries.length > 1 ? int(set.entries.length) : ''}</span>}>
      {set.entries.length > 1 && !replay && (
        <div className={`match-row${picked === null ? ' on' : ''}`} onClick={() => pick(null)}>
          <div className="match-name">{rounds ? t('match.picker.allRounds', { count: set.entries.length }) : t('match.picker.all', { count: set.entries.length })}</div>
          <div className="match-sub">{t('match.picker.allSub')}</div>
        </div>
      )}
      {set.entries.length > 1 && <SortControl sort={sort} />}
      <div className="match-list">
        {entries.map((e) => {
          const d = describe(e, games, docs);
          const on = isOn(e) && (picked !== null || set.entries.length === 1);
          return (
            <div
              key={e.index}
              className={`match-row pick${on ? ' on' : ''}`}
              onClick={() => {
                recent.touch(e.id);
                pick([e.index]);
              }}
            >
              {multi && set.entries.length > 1 && (
                <input
                  type="checkbox"
                  checked={isOn(e)}
                  title={t('match.picker.addTitle')}
                  onClick={(ev) => ev.stopPropagation()}
                  onChange={(ev) => {
                    const now = picked ?? set.entries.map((x) => x.index);
                    const next = ev.target.checked ? [...now, e.index] : now.filter((i) => i !== e.index);
                    if (next.length) pick(next.length === set.entries.length ? null : next);
                  }}
                />
              )}
              <div>
                <div className="match-name">
                  {withoutCount(d.name, e.rows)} <NoteBadge anchor={`match:${e.id}`} />
                </div>
                <div className="match-sub mono">
                  {[d.sub, duration(e.end - e.start), t('match.picker.rows', { count: e.rows })].filter(Boolean).join(' · ')}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      {set.entries.length > 1 && replay && !docks && <div className="hint">{t('match.picker.sessionHint')}</div>}
    </Section>
  );
}

/** A player's unit in the replay, by name. */
function unitOf(d: Dataset | null, name: string): Unit | null {
  if (!d) return null;
  const units = unitsOf(d).units;
  // By name, made once per unit list: a scoreboard asks once per player.
  let by = unitByName.get(units);
  if (!by) {
    by = new Map();
    for (const u of units) {
      if (!by.has(u.name)) by.set(u.name, u);
      if (!by.has(u.key)) by.set(u.key, u);
    }
    unitByName.set(units, by);
  }
  return by.get(name) ?? null;
}
const unitByName = new WeakMap<object, Map<string, Unit>>();

/** What a player drove, each once: in the match on show, of several loaded together. */
export function vehiclesShown(u: Unit): string[] {
  return [...new Set(tracksShown(u).persons.map((p) => vehicleOf(u, p)).filter(Boolean))];
}

/**
 * The scoreboard and kill feed of the picked matches' summaries (War
 * Thunder's `.match.json`): a player's row follows them in the replay, a kill
 * goes to the moment and the place.
 */
export function GameOverview() {
  const engine = useEngine();
  const dataset = useStore((s) => s.dataset);
  const filters = useStore((s) => s.filters);
  const session = useStore((s) => s.team.session);
  const games = useMatchStore((s) => s.games);
  // The warm-up's job (`warmMatch.ts`), shared: whole in the render it was 65 ms as the tab opened with the data.
  const set = useSoon(matchesSteps, dataset) ?? null;
  if (!games.length) return null;
  // The summaries of the matches being played; every one when the data says nothing of matches.
  const picked = set ? pickedMatches(set, filters, session) : null;
  const shown = shownGames(games, set, picked);
  const list = shown.length ? shown : games;
  // The number the rows have for a summary's match, where several are loaded (`matchOfRow`).
  const matchOf = (g: GameMatch) => (set && set.entries.length > 1 ? (entriesOfMatch(set.entries, g.match)[0]?.index ?? null) : null);
  return <GameList list={list} matchOf={matchOf} dataset={dataset} engine={engine} />;
}

/** The summaries of the matches picked (`null`: all of the data's); every one where the data says nothing of matches. */
export function shownGames(games: GameMatch[], set: MatchSet | null, picked: readonly number[] | null): GameMatch[] {
  if (!set || set.via === 'whole') return games;
  return games.filter((g) => entriesOfMatch(set.entries, g.match).some((e) => picked === null || picked.includes(e.index)));
}

/** The summaries, one more a frame (`useStagedCount`): seventeen matches' scoreboards were laid out in one frame. */
function GameList({ list, matchOf, dataset, engine }: { list: GameMatch[]; matchOf: (g: GameMatch) => number | null; dataset: Dataset | null; engine: ReturnType<typeof useEngine> }) {
  const n = useStagedCount(list.length, 1, 1);
  return (
    <>
      {list.slice(0, n).map((g) => (
        <Game
          key={g.match}
          g={g}
          dataset={dataset}
          onKill={(time, victim) => {
            if (!dataset) return;
            // The summary counts the replay's own seconds; the table may count from its first row.
            const at = time - (dataset.epochMs === null ? (dataset.timeOrigin ?? 0) : 0);
            useStore.getState().seek(at);
            const place = killPlace(dataset, at, victim, matchOf(g));
            if (engine && place) flyTo(engine, dataset, place, 250);
          }}
        />
      ))}
    </>
  );
}

/** Where a kill of match number `match` (null: the data is one) happened: the event row at its moment naming the victim, else any kill or death row then. */
export function killPlace(d: Dataset, time: number, victim: string, match: number | null): { x: number; y: number; z: number } | null {
  const ev = eventRows(d);
  if (!ev || !d.time) return null;
  const index = unitsOf(d);
  let best = -1;
  let bestScore = Infinity;
  for (let i = 0; i < ev.rows.length; i++) {
    const row = ev.rows[i];
    const dt = Math.abs(d.time[row] - time);
    // Several matches loaded together run on one clock: another one's fight at that second is not this kill.
    if (dt > 1 || (match !== null && matchOfRow(d, row) !== match)) continue;
    const u = ev.persons[i] >= 0 ? index.units[index.personUnit[ev.persons[i]]] : null;
    const named = u && (u.name === victim || u.key === victim);
    const score = dt + (named ? 0 : 1) + (/death|destroy|kill/i.test(ev.labels.at(i)) ? 0 : 0.5);
    if (score < bestScore) {
      bestScore = score;
      best = row;
    }
  }
  return best >= 0 ? { x: d.px[best], y: d.py[best], z: d.pz[best] } : null;
}

function Game({ g, dataset, onKill }: { g: GameMatch; dataset: Dataset | null; onKill: (time: number, victim: string) => void }) {
  // Times as the timeline and the event list count them: from the table's first row.
  const start = dataset && dataset.epochMs === null ? (dataset.timeOrigin ?? 0) + dataset.timeRange[0] : 0;
  const uids = dataset ? unitByUid(dataset) : null;
  const victimName = (k: GameMatch['kills'][number]) =>
    (k.victimUid !== null && (uids?.get(k.victimUid)?.name ?? (g.unitNames.get(k.victimUid) ? `${g.unitNames.get(k.victimUid)} #${k.victimUid}` : null))) ||
    partyName(dataset!, k.victim, g.unitNames);
  // One sort for every team's table, each sorted within itself.
  const sort = useSort<GameMatch['players'][number]>(
    'matchPicker.scoreboard',
    [
      { id: 'name', label: t('ui.sort.name'), key: (p) => p.name },
      { id: 'air', label: t('match.game.air'), key: (p) => p.air, kind: 'number' },
      { id: 'ground', label: t('match.game.ground'), key: (p) => p.ground, kind: 'number' },
      { id: 'assists', label: t('match.scoreboard.assistsTitle'), key: (p) => p.assists, kind: 'number' },
      { id: 'deaths', label: t('ui.sort.deaths'), key: (p) => p.deaths, kind: 'number' },
      { id: 'score', label: t('ui.sort.score'), key: (p) => p.score, kind: 'number' },
    ],
    'score',
  );
  const killSort = useSort<GameMatch['kills'][number]>(
    'match.game.kills',
    [
      { id: 'time', label: t('ui.sort.time'), key: (k) => k.time, kind: 'number', dir: 'asc' },
      { id: 'player', label: t('ui.sort.player'), key: (k) => k.killer },
      { id: 'weapon', label: t('ui.sort.weapon'), key: (k) => killWeapon(k) },
    ],
    'time',
  );
  const kills = useSorted(g.kills, killSort);
  const [killsOpen, setKillsOpen] = useState(false);
  return (
    <Section title={t('match.game.title', { map: g.map })} defaultOpen right={<span className="count">{duration(g.duration)}</span>}>
      <div className="match-sub">
        {[g.mission, g.battleClass.replace(/_/g, ' '), g.started.replace('T', ' ').replace(/\+.*$/, ''), g.author && t('match.game.recordedBy', { name: g.author })].filter(Boolean).join(' · ')}
      </div>
      {g.teams.map((team) => (
        <GameTeam key={team} g={g} team={team} dataset={dataset} sort={sort} />
      ))}
      {g.kills.length > 0 && (
        <details className="kill-list" onToggle={(e) => setKillsOpen((e.currentTarget as HTMLDetailsElement).open)}>
          <summary>{t('match.game.kills', { count: g.kills.length })}</summary>
          {killsOpen && g.kills.length > 1 && <SortControl sort={killSort} />}
          {/* Built once opened, and only the lines in sight. */}
          {killsOpen && <WindowedList
            className="replay-events"
            items={kills}
            row={(k, i) => (
              <button key={i} onClick={() => onKill(k.time, dataset ? victimName(k) : k.victim)} title={t('replay.jump')}>
                <span>{clock(k.time - start)}</span>
                <span>
                  {k.killer || '—'} <span className="dim">→</span> {dataset ? victimName(k) : k.victim}
                  {k.weapon || k.weaponName ? <span className="dim" title={k.weaponName && k.weapon !== k.weaponName ? k.weapon : undefined}> · {killWeapon(k)}</span> : null}
                  {k.crash ? <span className="dim"> · {t('match.game.crash')}</span> : null}
                </span>
              </button>
            )}
          />}
        </details>
      )}
      {!dataset && <div className="hint">{t('match.game.noData')}</div>}
    </Section>
  );
}

function GameTeam({ g, team, dataset, sort }: { g: GameMatch; team: GameMatch['teams'][number]; dataset: Dataset | null; sort: Sort<GameMatch['players'][number]> }) {
  // By name first, so players level on what the sort is by stay in name order.
  const all = useMemo(() => g.players.filter((p) => p.team === team).sort((a, b) => a.name.localeCompare(b.name)), [g, team]);
  const players = useSorted(all, sort);
  const n = useStagedCount(players.length, 8, 16);
  const engine = useEngine();
  if (!players.length) return null;
  return (
    <table className="score-table">
      <thead>
        <tr>
          <SortTh sort={sort} id="name">{t('replay.team', { n: team })}</SortTh>
          <SortTh sort={sort} id="air" title={t('match.game.airTitle')}>{t('match.game.air')}</SortTh>
          <SortTh sort={sort} id="ground" title={t('match.game.groundTitle')}>{t('match.game.ground')}</SortTh>
          <SortTh sort={sort} id="assists" title={t('match.scoreboard.assistsTitle')}>A</SortTh>
          <SortTh sort={sort} id="deaths" title={t('match.scoreboard.deathsTitle')}>D</SortTh>
          <SortTh sort={sort} id="score">{t('match.game.score')}</SortTh>
        </tr>
      </thead>
      <tbody>
        {players.slice(0, n).map((p) => {
          const u = unitOf(dataset, p.name);
          const drove = u ? vehiclesShown(u) : [];
          return (
            <tr
              // Two bots of a team may have one name.
              key={all.indexOf(p)}
              onClick={() => {
                if (u) selectAndFollow(u, personAt(u, engine?.live.playhead ?? 0));
              }}
              title={t('match.game.playerTitle', { vehicles: p.vehicles.map((v) => u?.vehicle && p.vehicles.length === 1 ? u.vehicle : v).join(', ') })}
            >
              <td className="who">
                {p.clan ? <span className="dim">{p.clan} </span> : null}
                {p.name}
                {drove.length ? <span className="dim"> · {drove.join(', ')}</span> : null}
              </td>
              <td>{int(p.air)}</td>
              <td>{int(p.ground)}</td>
              <td>{int(p.assists)}</td>
              <td>{int(p.deaths)}</td>
              <td>{int(p.score)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
