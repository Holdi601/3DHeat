/**
 * A synthetic DCS mission for the fog of war and debrief tests: a blue
 * flight with players and a waypoint route, a blue group that comes later
 * (late activation), a red SAM hidden on the map, a red patrol, each side's
 * bullseye, a trigger zone, map drawings per layer, and a briefing in two
 * languages that tells blue to expect an SA-6 and fighters. Made up; no
 * game's data.
 */

export const FOG_MISSION = `mission =
{
    ["theatre"] = "Caucasus",
    ["descriptionText"] = "DictKey_descriptionText_1",
    ["descriptionBlueTask"] = "DictKey_descriptionBlueTask_2",
    ["descriptionRedTask"] = "DictKey_descriptionRedTask_3",
    ["pictureFileNameB"] = { [1] = "ResKey_ImageBriefing_4", },
    ["forcedOptions"] = { ["optionsView"] = "optview_onlyallies", },
    ["coalition"] =
    {
        ["blue"] =
        {
            ["bullseye"] = { ["x"] = 0, ["y"] = 0, },
            ["country"] =
            {
                [1] =
                {
                    ["name"] = "USA",
                    ["plane"] =
                    {
                        ["group"] =
                        {
                            [1] =
                            {
                                ["groupId"] = 1,
                                ["name"] = "Viper 1",
                                ["route"] = { ["points"] = {
                                    [1] = { ["x"] = 0, ["y"] = 0, ["alt"] = 3000, ["speed"] = 200, ["type"] = "Turning Point", },
                                    [2] = { ["x"] = 20000, ["y"] = 0, ["alt"] = 3000, ["speed"] = 200, ["ETA"] = 100, ["ETA_locked"] = true, },
                                    [3] = { ["x"] = 20000, ["y"] = 20000, ["alt"] = 3000, ["speed"] = 200, ["ETA"] = 200, ["ETA_locked"] = true, },
                                }, },
                                ["units"] = {
                                    [1] = { ["unitId"] = 11, ["type"] = "F-16C_50", ["name"] = "Viper 1-1", ["x"] = 0, ["y"] = 0, ["alt"] = 3000, ["heading"] = 0, ["skill"] = "Client", },
                                    [2] = { ["unitId"] = 12, ["type"] = "F-16C_50", ["name"] = "Viper 1-2", ["x"] = -200, ["y"] = 200, ["alt"] = 3000, ["heading"] = 0, ["skill"] = "High", },
                                },
                            },
                            [2] =
                            {
                                ["groupId"] = 2,
                                ["name"] = "Reserve",
                                ["lateActivation"] = true,
                                ["route"] = { ["points"] = { [1] = { ["x"] = 1000, ["y"] = 1000, ["alt"] = 3000, ["speed"] = 200, }, }, },
                                ["units"] = { [1] = { ["unitId"] = 21, ["type"] = "F-16C_50", ["name"] = "Reserve 1", ["x"] = 1000, ["y"] = 1000, ["alt"] = 3000, ["heading"] = 0, ["skill"] = "High", }, },
                            },
                        },
                    },
                },
            },
        },
        ["red"] =
        {
            ["bullseye"] = { ["x"] = 50000, ["y"] = 50000, },
            ["country"] =
            {
                [1] =
                {
                    ["name"] = "Russia",
                    ["vehicle"] =
                    {
                        ["group"] =
                        {
                            [1] =
                            {
                                ["groupId"] = 3,
                                ["name"] = "Hidden SAM",
                                ["hidden"] = true,
                                ["route"] = { ["points"] = { [1] = { ["x"] = 21000, ["y"] = 1000, ["alt"] = 0, }, }, },
                                ["units"] = { [1] = { ["unitId"] = 31, ["type"] = "Kub 1S91 str", ["name"] = "SAM radar", ["x"] = 21000, ["y"] = 1000, ["heading"] = 0, }, },
                            },
                        },
                    },
                    ["plane"] =
                    {
                        ["group"] =
                        {
                            [1] =
                            {
                                ["groupId"] = 4,
                                ["name"] = "Red CAP",
                                ["route"] = { ["points"] = {
                                    [1] = { ["x"] = 40000, ["y"] = 20000, ["alt"] = 5000, ["speed"] = 220, },
                                    [2] = { ["x"] = 25000, ["y"] = 20000, ["alt"] = 5000, ["speed"] = 220, },
                                }, },
                                ["units"] = { [1] = { ["unitId"] = 41, ["type"] = "MiG-29S", ["name"] = "Red CAP 1", ["x"] = 40000, ["y"] = 20000, ["alt"] = 5000, ["heading"] = 3.14, ["skill"] = "High", }, },
                            },
                        },
                    },
                },
            },
        },
    },
    ["triggers"] = { ["zones"] = { [1] = { ["name"] = "Secret zone", ["x"] = 21000, ["y"] = 1000, ["radius"] = 3000, }, }, },
    ["drawings"] = { ["layers"] = {
        [1] = { ["name"] = "Blue", ["objects"] = { [1] = { ["primitiveType"] = "TextBox", ["mapX"] = 30000, ["mapY"] = 5000, ["text"] = "AAA reported", ["visible"] = true, }, }, },
        [2] = { ["name"] = "Red", ["objects"] = { [1] = { ["primitiveType"] = "TextBox", ["mapX"] = 45000, ["mapY"] = 45000, ["text"] = "Red rally", ["visible"] = true, }, }, },
        [3] = { ["name"] = "Author", ["objects"] = { [1] = { ["primitiveType"] = "TextBox", ["mapX"] = 0, ["mapY"] = 0, ["text"] = "maker note", ["visible"] = true, }, }, },
    }, },
} -- end of mission
`;

export const FOG_DICTIONARY = `dictionary =
{
    ["DictKey_descriptionText_1"] = "A quiet morning over the valley.",
    ["DictKey_descriptionBlueTask_2"] = "Fly the route. Expect an SA-6 at bullseye 090/10. MiG-29s may patrol near WP 2.",
    ["DictKey_descriptionRedTask_3"] = "Guard the valley with the radar.",
} -- end of dictionary
`;

export const FOG_DICTIONARY_DE = `dictionary =
{
    ["DictKey_descriptionText_1"] = "Ein ruhiger Morgen über dem Tal.",
    ["DictKey_descriptionBlueTask_2"] = "Fliegt die Route. Ein SA-6 bei bullseye 090/10.",
    ["DictKey_descriptionRedTask_3"] = "Bewacht das Tal.",
} -- end of dictionary
`;

export const FOG_RESOURCES = `mapResource =
{
    ["ResKey_ImageBriefing_4"] = "briefing.png",
} -- end of mapResource
`;

/** A stored (uncompressed) zip of named files, as a .miz may be written. */
export function storedZip(files: Record<string, string | Uint8Array>): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const u16 = (v: number) => [v & 255, (v >> 8) & 255];
  const u32 = (v: number) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];
  for (const [name, body] of Object.entries(files)) {
    const n = enc.encode(name);
    const d = typeof body === 'string' ? enc.encode(body) : body;
    const local = new Uint8Array([...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(d.length), ...u32(d.length), ...u16(n.length), ...u16(0), ...n, ...d]);
    central.push(new Uint8Array([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(d.length), ...u32(d.length), ...u16(n.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset), ...n]));
    parts.push(local);
    offset += local.length;
  }
  const cd = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(central.length), ...u16(central.length), ...u32(cd), ...u32(offset), ...u16(0)]);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The mission as a .miz: its table, the dictionary in English and German, and a (fake) briefing picture. */
export function fogMiz(): Uint8Array {
  return storedZip({
    mission: FOG_MISSION,
    'l10n/DEFAULT/dictionary': FOG_DICTIONARY,
    'l10n/DEFAULT/mapResource': FOG_RESOURCES,
    'l10n/DEFAULT/briefing.png': new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    'l10n/DE/dictionary': FOG_DICTIONARY_DE,
  });
}
