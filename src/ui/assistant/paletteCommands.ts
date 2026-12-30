/**
 * The command layer in "Find anything" (Ctrl+K): findings, matches, maps and
 * filters by what is typed, and the typed words as a question to the
 * assistant. Each runs as a command, so it says what it did and can be taken
 * back from the line that says it.
 */

import { ask, runner, setAskEngine } from '../../assistant/store';
import { dataInfo } from '../../commands/host';
import type { Args } from '../../commands/types';
import { t } from '../../i18n';
import { useAi } from '../../insights/ai/settings';
import { useInsights } from '../../insights/store';
import type { Engine } from '../../render/engine';
import { useStore } from '../../state/store';
import type { Command } from '../shell/commands';
import { toast } from '../shell/kit';
import { openAsk } from './AskPanel';
import { insightText } from '../insights/say';
import { columnLabel, valueLabel } from '../panels/FilterPanel';
import { refusalText, stepText } from './stepText';

/** Lines of one kind for one search: more only push the rest out of sight. */
const MOST = 12;

/** Runs a command and says what it did, with a way back. */
export async function runCommand(engine: Engine | null, name: string, args: Args): Promise<boolean> {
  setAskEngine(engine);
  const r = await runner.run(name, args);
  if (r.ok) toast(stepText(r.step), 'good', 6000, 'command', { label: t('assistant.undo'), run: () => void runner.undo(r.step.id) });
  else if (r.error.key !== 'stopped') toast(refusalText(r.error), 'bad', 6000, 'command');
  return r.ok;
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

/** What the typed words name in the loaded data and among the maps. `run` does it. */
export function typedCommands(query: string, maps: readonly string[], run: (name: string, args: Args) => void): Command[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length || fold(query).trim().length < 2) return [];
  const has = (s: string) => {
    const x = fold(s);
    return words.every((w) => x.includes(w));
  };
  const out: Command[] = [];
  const some = (list: Iterable<Command | null>) => {
    let n = 0;
    for (const c of list)
      if (c && n++ < MOST) out.push(c);
      else if (n >= MOST) break;
  };
  const ds = useStore.getState().dataset;
  if (ds) {
    const d = dataInfo(ds);
    const report = useInsights.getState().report;
    if (report)
      some(
        report.insights.map((i, n) => {
          const label = `${n + 1}. ${insightText(i, report.dataset.exposure === 'samples')}`;
          return has(label) ? { id: `cmd.finding.${n}`, label, group: 'action', hint: t('insights.title'), run: () => run('show_finding', { number: n + 1 }) } : null;
        }),
      );
    some(
      (function* (): Generator<Command | null> {
        for (const m of d.matches) if (has(m)) yield { id: `cmd.match.${m}`, label: t('commands.did.pickMatch', { name: m }), group: 'action', run: () => run('pick_match', { match: m }) };
      })(),
    );
    some(
      (function* (): Generator<Command | null> {
        for (const c of d.columns) {
          if (c.kind !== 'category') continue;
          const col = c.name === 'team' || c.name === 'player' ? t(`commands.column.${c.name}`) : columnLabel(c.name);
          for (const v of c.values ?? []) {
            if (!v) continue;
            const said = valueLabel(c.name, v);
            if (has(said) || has(`${col} ${said}`))
              yield { id: `cmd.filter.${c.name}.${v}`, label: t('commands.did.filter', { column: col, values: said }), group: 'action', run: () => run('set_filter', { column: c.name, values: [v] }) };
          }
        }
      })(),
    );
  }
  some(maps.filter(has).map((m) => ({ id: `cmd.map.${m}`, label: t('commands.offer.loadMap', { name: m }), group: 'action' as const, run: () => run('load_map', { map: m }) })));
  return out;
}

/** The typed words as a question, where the assistant is on and there is data to ask about. */
export function askCommand(query: string): Command | null {
  const q = query.trim();
  const s = useAi.getState();
  if (q.length < 3 || !s.enabled || !useStore.getState().dataset) return null;
  return { id: 'cmd.ask', label: t('assistant.cmd.askTyped', { q: q.length > 80 ? `${q.slice(0, 80)}…` : q }), group: 'action', run: () => (openAsk(), void ask(q)) };
}

/** A question rather than the name of a thing: the assistant goes first in the list. */
export const isQuestion = (q: string): boolean => /[?？;]\s*$/.test(q) || q.trim().split(/\s+/).length > 4;
