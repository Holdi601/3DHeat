import { describe, expect, it } from 'vitest';
import { describeError, fingerprintSource, fitReport, MAX_REPORT_BYTES, normalizeFrame, redactable, scrub, scrubReport, validate, type CrashReport } from './report';

// FB12-R3: what leaves the machine. The same cases are in the relay's test/logic.test.js (its second pass).
const base = (o: Partial<CrashReport> = {}): CrashReport => ({
  schema: 1,
  kind: 'error',
  severity: 'error',
  appVersion: '0.2.0+49f190fe',
  platform: 'browser',
  exception: { type: 'TypeError', message: 'x is undefined', frames: ['f (http://127.0.0.1:5280/assets/index-AbC123xy.js:1:2)'] },
  ...o,
});

describe('crash reports: scrubbing', () => {
  it('takes out paths, addresses, e-mails and tokens', () => {
    const cases: Array<[string, string]> = [
      ['C:\\Users\\Jane\\Games\\maps\\secret_map.glb', '<path>'],
      ['C:\\\\Users\\\\Jane\\\\x.parquet', '<path>'],
      ['D:/my replays/match_3.dem', '<path>'],
      // A match's name often names people: nothing of it stays, wherever a space stands.
      ['failed to open C:\\Users\\Jane Doe\\My Replays\\Jane vs Max final.dem: denied', 'failed to open <path>: denied'],
      ['{"path":"D:\\\\data\\\\Jane vs Max.parquet","n":1}', '{"path":"<path>","n":1}'],
      ['\\\\nas\\share\\Jane Doe\\clan war.dem gone', '<path> gone'],
      ['read /home/jane/My Docs/clan war of jane.dem failed', 'read <path> failed'],
      ['started C:\\Program Files\\tool\\a.exe and went on. Then 3 more', 'started <path> and went on. Then 3 more'],
      ['at /home/jane/x y/a.rs:12 in src/main.rs', 'at <path>:12 in src/main.rs'],
      ['C:\\Users\\Jane\\Saved Games\\DCS\\x.trk loaded', '<path> loaded'],
      ['\\\\NAS2\\Data\\x', '<path>'],
      ['/home/jane/levels/a.glb', '<path>'],
      ['file:///C:/x/y.json', '<path>'],
      ['fetch https://play.example.org:8443/v1/join?token=abc failed', 'fetch <origin>/v1/join failed'],
      ['at f (http://127.0.0.1:5280/assets/index-AbC.js:1:2)', 'at f (<origin>/assets/index-AbC.js:1:2)'],
      ['peer 192.168.2.14:7443 gone', 'peer <ip> gone'],
      ['mail jane.doe@example.com', 'mail <email>'],
      ['token=abcdef123456', 'token=<redacted>'],
      ['Bearer abcdefghijklmnopqrstuvwxyz', 'Bearer <redacted>'],
      ['ghp_abcdefghijklmnopqrstuvwxyz0123', '<redacted>'],
      ['hash 0123456789abcdef0123456789abcdef01', 'hash <hex>'],
    ];
    for (const [input, want] of cases) expect(scrub(input), input).toBe(want);
  });

  it('takes out the names the viewer has loaded, whatever their case', () => {
    const names = ['de_secretmap', 'Team Falcon', 'match_0042.parquet', 'ab', '1234'];
    expect(scrub('level DE_SecretMap failed for team falcon in match_0042', names)).toBe('level <name> failed for <name> in <name>');
    // Too short or a number: kept (they would take out half the text).
    expect(redactable(names)).not.toContain('ab');
    expect(redactable(names)).not.toContain('1234');
    const r = scrubReport(base({ log: 'reading C:\\Users\\Jane\\x.parquet; level de_secretmap', actions: ['12:00:00 click de_secretmap'] }), names);
    expect(r.log).toBe('reading <path>; level <name>');
    expect(r.actions).toEqual(['12:00:00 click <name>']);
    expect(JSON.stringify(r)).not.toMatch(/127\.0\.0\.1|Jane|secretmap/i);
  });
});

describe('crash reports: schema and size', () => {
  it('fits the relay schema, and refuses what does not', () => {
    expect(validate(base()).ok).toBe(true);
    for (const kind of ['crash', 'freeze', 'gpu', 'session', 'memory', 'load'] as const) expect(validate(base({ kind })).ok).toBe(true);
    expect(validate({ ...base(), extra: 1 }).ok).toBe(false);
    expect(validate(base({ kind: 'spam' as never })).ok).toBe(false);
    expect(validate(base({ severity: 'meh' as never })).ok).toBe(false);
    expect(validate(base({ reportFile: '../x' })).ok).toBe(false);
    expect(validate(base({ reportFile: 'r-20261212-0123456789ab' })).ok).toBe(true);
  });

  it('cuts a report to its limits and 64 KB', () => {
    const big = base({
      log: 'x'.repeat(50_000),
      actions: Array.from({ length: 200 }, (_, i) => `a${i}`.repeat(30)),
      exception: { type: 'E'.repeat(500), message: 'm'.repeat(9000), frames: Array.from({ length: 100 }, () => 'f'.repeat(900)) },
      context: 'c'.repeat(999),
      uptimeS: 12.7,
    });
    const f = fitReport(big);
    expect(validate(f).ok).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(f)).length).toBeLessThanOrEqual(MAX_REPORT_BYTES);
    expect(f.log!.length).toBe(12_000);
    expect(f.uptimeS).toBe(13);
  });

  it('describes anything thrown', () => {
    const e = describeError(new RangeError('Array buffer allocation failed'));
    expect(e.type).toBe('RangeError');
    expect(describeError('plain').type).toBe('string');
    expect(describeError({ message: 'obj' }).message).toBe('obj');
  });
});

describe('crash reports: the same problem', () => {
  it('has one fingerprint across builds and origins, as the relay computes it', () => {
    const a = scrubReport(base());
    const b = base({ exception: { type: 'TypeError', message: 'x is undefined', frames: ['f (<origin>/assets/index-ZZ99yy88.js:9:99)'] } });
    expect(fingerprintSource(a)).toBe(fingerprintSource(b));
    expect(fingerprintSource(a)).not.toBe(fingerprintSource(base({ kind: 'load' })));
    expect(normalizeFrame('at x (<origin>/assets/index-AbC123xy.js:1:2)')).toBe('x (/assets/index.js)');
    // The relay's test: the same normalized frame.
    expect(fingerprintSource(base({ exception: { type: 'T', message: 'exit code -1', frames: [] } }))).toBe(fingerprintSource(base({ exception: { type: 'T', message: 'exit code -42', frames: [] } })));
  });
});

describe('crash reports: problems described as { name, message }', () => {
  it('keep their name as the type (a freeze, a failed load), not "object"', () => {
    expect(describeError({ name: 'PageStalled', message: 'no answer for 19 s' })).toEqual({ type: 'PageStalled', message: 'no answer for 19 s' });
    expect(describeError({ message: 'x' }).type).toBe('object');
  });
});

// 2026-12-21: a short name loaded with the data cut words apart ("f<name>e" for "frame", "worksp<name>" for
// "workspace"), so reports could not be read and the same problem counted as several.
describe('crash reports: short names', () => {
  it('are taken out as words of their own, never from inside one', () => {
    const names = ['ram', 'ace', 'fire'];
    expect(scrub('CommandEncoder "frame": workspace race on Firefox', names)).toBe('CommandEncoder "frame": workspace race on Firefox');
    expect(scrub('ram killed by Ace, ram_2 and [FIRE]ram7', names)).toBe('<name> killed by <name>, <name>_2 and [<name>]<name>7');
    expect(scrub('teamRam', names)).toBe('team<name>');
    // A longer one goes wherever it stands.
    expect(scrub('xxsecretmapxx', ['secretmap'])).toBe('xx<name>xx');
  });
});
