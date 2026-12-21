import { describe, expect, it } from 'vitest';
import { recordingKey, recordingName } from './match-name.mjs';

describe('recording names', () => {
  it.each([
    ['Tacview-20261219-195122-DCS-Host-SPS-Contention-Caucasus-CW-E2', 'Caucasus', 'Caucasus_SPS-Contention-CW_Server_2026-12-19-195122-E2'],
    ['Tacview-20261114-170843-DCS-Host-Server_1_Operation_Urban_Thunder_V7.7.99', 'Syria', 'Syria_Operation-Urban-Thunder_Server_2026-11-14-170843-Server-1-v7-7-99'],
    ['Tacview-20261114-170843-DCS-my_mission', 'Syria', 'Syria_my-mission_Single-Player_2026-11-14-170843'],
    ['Tacview-20261114-170843-DCS-Client-BlueFlag_PG_2014_03', 'persianGulf', 'PersianGulf_BlueFlag-2014_Client_2026-11-14-170843-round03'],
    ['my flight', null, 'unknown-map_unknown-mode_unknown-type_my-flight'],
  ])('%s', (stem, map, name) => {
    const r = recordingName(stem, map);
    expect(r.name).toBe(name);
    expect(name.startsWith(`${r.folder}_`)).toBe(true);
    // The converted file is known again as this recording, whatever theatre it turned out to be on.
    expect(recordingKey(r.name)).toBe(recordingKey(stem));
  });

  it('two recordings of one second and mission stay apart by their version', () => {
    const [a, b] = [1, 2].map((i) => recordingKey(`Tacview-20260101-000000-DCS-Host-Server_1_Op_Test_V1.${i}`));
    expect(a).not.toBe(b);
  });
});
