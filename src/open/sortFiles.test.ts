/** Whatever is opened does something: every game's own replays, laps, data, and files 3DHeat cannot read (2026-12-31: a demo picked on the start screen did nothing). */

import { describe, expect, it } from 'vitest';
import { openExtensions, type PickedFile } from '../data/filePick';
import { MANIFESTS } from '../plugins/plugins';
import { pluginsOfReplay, sortFiles } from './sortFiles';

const pick = (path: string, text = 'made up'): PickedFile => ({ file: new File([text], path.split('/').pop()!), relativePath: path });
const kinds = async (...f: PickedFile[]) => {
  const s = await sortFiles(f);
  return { data: s.data, laps: s.laps.map((x) => x.file.name), replays: s.replays.map((x) => x.file.name) };
};

describe('files somebody opens', () => {
  it.each(MANIFESTS.flatMap((m) => (m.replays ?? []).flatMap((r) => (r.patterns ?? []).map((p) => [m.id, p] as const))))("%s's own replays (%s) are known, and the file windows show them", async (id, pattern) => {
    const name = pattern.replace('*', 'My Match');
    expect(pluginsOfReplay(name)).toContain(id);
    expect(pluginsOfReplay(name.toUpperCase())).toContain(id);
    // As the browser's picker takes them; one it does not like and it opens no window.
    expect(openExtensions().filter((x) => !/^\.[a-z0-9+.]{1,15}$/.test(x))).toEqual([]);
    expect(openExtensions()).toContain(pattern.replace('*', '').toLowerCase());
    expect(await kinds(pick(name))).toEqual({ data: false, laps: [], replays: [name] });
  });

  it('laps are told by their name or by what is in them', async () => {
    expect((await kinds(pick('monza.session.json'))).laps).toEqual(['monza.session.json']);
    expect((await kinds(pick('stint.ibt'))).laps).toEqual(['stint.ibt']);
    expect(await kinds(pick('mine.json', '{"format":"heat3d-lap","version":1}'))).toEqual({ data: false, laps: ['mine.json'], replays: [] });
    expect((await kinds(pick('7.json', '{}'), pick('7.json.tele.gz'))).laps).toEqual(['7.json', '7.json.tele.gz']);
    // Any other .json may be a recording: the Source panel's.
    expect(await kinds(pick('mission.json', '{"worldName":"x"}'))).toEqual({ data: true, laps: [], replays: [] });
  });

  it('data goes first, and what nobody reads is none of them', async () => {
    expect((await kinds(pick('a/match.3dheat'), pick('a/match.dem'))).data).toBe(true);
    expect(await kinds(pick('letter.docx'))).toEqual({ data: false, laps: [], replays: [] });
    expect(pluginsOfReplay('dem')).toEqual([]);
    expect((await kinds(pick('empty.csv', ''))).data).toBe(false);
  });

  it('a match in one file and a saved session are known', async () => {
    expect((await kinds(pick('m.3dheat'))).data).toBe(true);
    expect((await sortFiles([pick('evening.3dheat-session')])).session?.file.name).toBe('evening.3dheat-session');
  });
});
