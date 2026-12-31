/**
 * Nothing in the viewer gets lost when its layout changes: what a user could
 * reach on each tab (uiInventory.json, read from the source by
 * tools/uiInventory.ts) can still be found. A control may move to another
 * section or out over the view; a section stays on its tabs; a shortcut keeps
 * its keys and the tabs it works on.
 *
 * Fails after a change of yours? Put the thing back, or, when it left on
 * purpose (removed, renamed, now elsewhere for the whole viewer), add its
 * line here with where it went. New sections and controls:
 * `node tools/uiInventory.ts --update`.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildUiInventory, INVENTORY_FILE, lostFrom, mergeInventory, type UiInventory } from '../../../tools/uiInventory.ts';

/** What left on purpose, as the failure names it, and where it went. */
const ROUND_BAR = 'The rounds are over the time bar and beside play now (ui/match/Rounds.tsx).';
const EFFECTS = 'Shots and explosions have their own switch now: this match, all, off (ui/replay/EffectScope.tsx).';
const GLOBE_DATA = 'The heat of the World map is one way to show its data now: opened, shown and taken off in "Data on the map" (ui/globe/GlobeData.tsx) and by the bar on the view.';
const SHARE = 'One line says whether the map and models are shared, with "Share…" and "Stop sharing" (ui/session/ShareState.tsx).';
const BACK = '"Back to my view" (insights.bar.back) brings the filters back, and the camera and the time with them.';
const PAIR = 'Two groups on the map are "Show on the map" (versus.onMap, ui/versus/VersusPanel.tsx) and the bar under the view (ui/versus/PairBar.tsx), for any two groups; every group at once, each in its colour, is "Each in its colour" (versus.groups.onMap) with the same bar as its legend.';
const GRAPHS = 'The followed vehicle\'s curves are the first card of the Charts bar on Match (ui/chartsBar/ChartsBar.tsx); one button "Charts" opens it on every tab.';
const SURE = 'Three dots and plain words, "very likely no coincidence" (insights.sure.*, ui/insights/Sure.tsx); the numbers are under "For experts".';
const CONNECT = '"Connect an assistant" (ui/insights/AiSettings.tsx): connecting switches it on, "Disconnect" off; its X closes it.';
const COACH = 'A corner says "measured" or "calculated" now, by which it is sorted; what of its time is driving and what the line stands in the opened row and with the calculated lap (ui/race/CoachSection.tsx).';
const SEE_THROUGH = 'The slider "See through walls" (units.seeThrough.*, ui/replay/SeeThroughSize.tsx), here and with the follow cameras: its left end is "Leave".';
const LEFT: Record<string, string> = {
  'control|replay.look.title|units.inTheWay.cut': SEE_THROUGH,
  'control|replay.look.title|units.inTheWay.leave': SEE_THROUGH,
  'control|replay.look.title|units.inTheWay.title': SEE_THROUGH,
  'control|units.figures.title|units.inTheWay.cut': SEE_THROUGH,
  'control|units.figures.title|units.inTheWay.leave': SEE_THROUGH,
  'control|units.figures.title|units.inTheWay.title': SEE_THROUGH,
  'control||units.inTheWay.cut': SEE_THROUGH,
  'control||units.inTheWay.leave': SEE_THROUGH,
  'control|race.ui.coach.title|race.ui.coach.chip.driving': COACH,
  'control|race.ui.coach.title|race.ui.coach.chip.line': COACH,
  'control|heat.sourcePanel.title|session.report.findFolder': 'The same folder search is "Find it…" (session.report.findIt), one button under the one line that names the missing file (DESIGN.md RA-12).',
  'control||session.report.findFolder': 'Renamed "Find it…" (session.report.findIt), the same folder search (DESIGN.md RA-12).',
  'control|heat.sourcePanel.title|session.report.missing': 'The missing files are named in one line (session.report.needs); the full list with sizes is under More when there is more than one (DESIGN.md RA-12).',
  'control|insights.title|analysis.ins.numbers': SURE,
  'control|insights.title|insights.ai.close': CONNECT,
  'control|insights.title|insights.ai.enable': CONNECT,
  'control|insights.title|insights.conf.high': SURE,
  'control|insights.title|insights.conf.low': SURE,
  'control|insights.title|insights.conf.lowTitle': SURE,
  'control|insights.title|insights.conf.medium': SURE,
  'control|insights.title|insights.counted': SURE,
  'control||analysis.ins.numbers': SURE,
  'control||assistant.setUp': CONNECT,
  'control||insights.ai.close': CONNECT,
  'control||insights.ai.enable': CONNECT,
  'control||mass.col.q': SURE,
  'control|suspicion.title|suspicion.player.calm': 'Says now that a quiet result proves nothing either way (suspicion.player.calmLong, ui/suspicion/SuspicionPanel.tsx).',
  'control||replay.me.standsOut': 'The "You" row asks "What stands out for me?" (replay.me.q.standsOut, ui/docks/youQuestions.ts): filtered to you, the first finding on the map; the whole list stays one click away in Analyse\'s head row (docks.analyse.standsOut).',
  'control|insights.title|insights.reset': BACK,
  'control||insights.reset': BACK,
  'control||insights.resetTitle': BACK,
  'control||docks.graphs.title': GRAPHS,
  'part|Graphs': GRAPHS,
  'part|UnitModelsFailed': 'Figures that could not be made are said in the load line at the edge of the view, with what is still loading (ui/load/LoadLine.tsx).',
  'control||versus.diffMap': PAIR,
  'control||versus.diffMapNo': PAIR,
  'control||versus.diffMapTitle': PAIR,
  'control||session.agree.tick': 'The question has two answers of the same look; "I may share them: share" is the statement (ui/session/ShareAgreement.tsx).',
  'control||session.agree.withdraw': SHARE,
  'control||session.share.level': SHARE,
  'control||session.share.levelWithPacks': SHARE,
  'control||docks.time.last': 'Still a button of "Showing": its words come from `word` (ui/docks/Transport.tsx), which this scan does not follow.',
  'control||library.back': 'The way back names what waits: "Back to <match>" (docks.back.to, ui/docks/FullPage.tsx).',
  'control||dash.head.close': 'The dashboards\' X says "Close the dashboards" (dash.head.closeTip), as every window\'s says what it closes (ui/shell/wayBack.tsx).',
  'section|globe|globe.heat.title': GLOBE_DATA,
  'control|globe.heat.title|globe.heat.openFile': GLOBE_DATA,
  'control|globe.heat.title|globe.heat.remove': GLOBE_DATA,
  'control|globe.heat.title|globe.heat.show': GLOBE_DATA,
  'control||globe.heat.openFile': GLOBE_DATA,
  'control||globe.heat.remove': GLOBE_DATA,
  'control||globe.heat.show': GLOBE_DATA,
  'control||match.rounds.cellTitle': ROUND_BAR,
  'control||match.rounds.next': ROUND_BAR,
  'control||match.rounds.prev': ROUND_BAR,
  'part|RoundPicker': ROUND_BAR,
  'control||heat.teamPanel.weapons': EFFECTS,
  'control|heat.teamPanel.title|heat.teamPanel.weapons': EFFECTS,
  'control||heat.teamPanel.weaponsTitle': EFFECTS,
  'control||vhits.field.angleTitle': 'Still the tooltip of the range slider (HitMassPanel.tsx), its key put together in the code.',
  'control||vhits.field.descentTitle': 'Still the tooltip of the range slider (HitMassPanel.tsx), its key put together in the code.',
  'control||vhits.field.speedTitle': 'Still the tooltip of the range slider (HitMassPanel.tsx), its key put together in the code.',
};

const root = resolve(__dirname, '../../..');
const kept = JSON.parse(readFileSync(resolve(root, INVENTORY_FILE), 'utf8')) as UiInventory;

describe('everything the viewer had is still there', async () => {
  const now = await buildUiInventory(root);

  it('has every section, control, bar, shortcut and command of the kept inventory', () => {
    expect(lostFrom(kept, now).filter((x) => !(x in LEFT))).toEqual([]);
  });

  it('keeps no reason for something that is back', () => {
    const lost = new Set(lostFrom(kept, now));
    expect(Object.keys(LEFT).filter((x) => !lost.has(x))).toEqual([]);
  });

  it('covers every tab', () => {
    expect(Object.keys(kept.tabs).sort()).toEqual(['globe', 'heat', 'match', 'plan', 'race', 'vehicle']);
    expect(kept.tabs.match).toContain('heat.filterPanel.title');
    expect(kept.sections['heat.filterPanel.title'].length).toBeGreaterThan(20);
    expect(kept.parts).toContain('QuickBar');
    expect(kept.controls).toContain('shell.settings.title');
  });

  it('notices a lost section, control, bar, key and command', () => {
    const cut: UiInventory = structuredClone({ ...now, drawn: now.drawn!.filter((x) => x !== 'QuickBar') });
    cut.tabs.match = cut.tabs.match.filter((x) => x !== 'heat.filterPanel.title');
    cut.controls = cut.controls.filter((x) => x !== 'shell.settings.title');
    cut.shortcuts.markMeasure = 'M @ heat';
    cut.actions = cut.actions.filter((x) => x !== 'saveView');
    const lost = lostFrom(kept, cut);
    for (const x of ['section|match|heat.filterPanel.title', 'control||shell.settings.title', 'part|QuickBar', 'shortcut|markMeasure|key U', 'shortcut|markMeasure|on race', 'action|saveView']) expect(lost).toContain(x);
  });

  it('lets a control move to another section, and adds what is new without taking anything out', () => {
    const [from, list] = Object.entries(now.sections).find(([, l]) => l.length > 3)!;
    const moved = structuredClone(now);
    moved.sections[from] = list.slice(1);
    moved.sections['somewhere.else'] = [list[0]];
    expect(lostFrom(kept, moved).filter((x) => x.startsWith('control') && !(x in LEFT))).toEqual([]);
    expect(mergeInventory(kept, moved).sections['somewhere.else']).toEqual([list[0]]);
    expect(lostFrom(kept, mergeInventory(kept, moved))).toEqual([]);
  });
});
