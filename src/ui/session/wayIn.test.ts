import { describe, expect, it, vi } from 'vitest';
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';

// 2026-12-31, the way in as a first-time user: what would make someone give up.
vi.stubGlobal('location', { protocol: 'http:', host: '127.0.0.1:7878', hostname: '127.0.0.1', origin: 'http://127.0.0.1:7878', href: 'http://127.0.0.1:7878/', hash: '', search: '', pathname: '/' });

const { isAddress, readPasted, JOIN_TODO } = await import('./sessionUrl');
const { LONG_TRIES, reconnectHint } = await import('../../session/connText');
const { versionGap } = await import('../../session/room');
const { lanFingerprint } = await import('../../session/public');
const { t } = await import('../../i18n');

const token = 'ab'.repeat(16);
const fp = 'cd'.repeat(32);

describe('what is pasted to join with', () => {
  it('takes the link, its token and its certificate', () => {
    expect(readPasted(` https://203.0.113.25:7878/#invite=${token}&fp=${fp} `)).toEqual({ url: `https://203.0.113.25:7878/#invite=${token}&fp=${fp}`, invite: token, fp });
  });
  it('takes the whole invite message as the host copied it', () => {
    const link = `https://203.0.113.25:7878/#invite=${token}&fp=${fp}`;
    expect(readPasted(t('session.net.inviteText', { link }))).toEqual({ url: link, invite: token, fp });
  });
  it('takes a plain address too, and says there is no link in it', () => {
    expect(readPasted('192.168.1.20:7878')).toEqual({ url: '192.168.1.20:7878', invite: '', fp: '' });
    expect(readPasted('')).toEqual({ url: '', invite: '', fp: '' });
    for (const x of ['192.168.1.20:7878', 'https://192.168.1.20:7878', 'https://pc.example.org/', 'gamer-pc:7878', '[fe80::1]:7878']) expect(isAddress(x), x).toBe(true);
    for (const x of ['', 'hello', 'come and play with us', 'https://']) expect(isAddress(x), x).toBe(false);
  });
});

describe('a link for the home network', () => {
  it('names the certificate the friend is warned about, so the page explains it and the app checks it', () => {
    const shown = fp.toUpperCase().match(/../g)!.join(':');
    expect(lanFingerprint('https://192.168.1.20:7878/', shown)).toBe(`&fp=${fp}`);
    expect(readPasted(`https://192.168.1.20:7878/#invite=${token}${lanFingerprint('https://192.168.1.20:7878/', shown)}`).fp).toBe(fp);
    expect(lanFingerprint('http://192.168.1.20:7878/', shown)).toBe('');
    expect(lanFingerprint('https://192.168.1.20:7878/', undefined)).toBe('');
  });
});

describe('what is said when it does not work', () => {
  it('an invite link that is used up is not called a wrong password', async () => {
    const pb = await import('../../session/proto/heat3d/session/v1/session_pb');
    const { session } = await import('../../session/client');
    const { useSessionStore } = await import('../../session/store');
    const denied = () => {
      const m = create(pb.ServerMsgSchema, { body: { case: 'denied', value: { code: pb.Err.BAD_PASSWORD, retryMs: 0 } } });
      return fromBinary(pb.ServerMsgSchema, toBinary(pb.ServerMsgSchema, m));
    };
    const c = session as unknown as { opts: unknown; receive(m: unknown): void };
    c.opts = { name: 'Bea', invite: token };
    c.receive(denied());
    expect(useSessionStore.getState().error).toBe('inviteGone');
    expect(JOIN_TODO.has('inviteGone')).toBe(true);
    c.opts = { name: 'Bea', password: 'nope' };
    c.receive(denied());
    expect(useSessionStore.getState().error).toBe('badPassword');
    // The host's own page after its server was started again: nobody asked it for a password either.
    c.opts = { name: 'Host', hostToken: 'ab' };
    c.receive(denied());
    expect(useSessionStore.getState().error).toBe('hostGone');
    expect(JOIN_TODO.has('hostGone')).toBe(true);
  });
  it('a level that gave way to another is not called a failure (leaving a friend while the map loads)', async () => {
    const { failedText } = await import('../panels/autoLevel');
    const { LoadCancelled } = await import('../../data/modelLoader');
    expect(failedText('x', new LoadCancelled('Cancelled.'))).toBeNull();
    expect(failedText('x', new Error('HTTP 500'))).toContain('HTTP 500');
  });
  it('taking the whole view is one line, not a list of seventeen parts', async () => {
    const { whatChanged } = await import('./SessionLayer');
    expect(whatChanged(['heat', 'filters'])).toBe(`${t('session.sync.what.heat')} and ${t('session.sync.what.filters')}`);
    expect(whatChanged(['tab', 'mode', 'heat', 'figures', 'lines', 'filters', 'playback'])).toBe(t('session.sync.what.many'));
  });
  it('a host who stays away is said to have closed 3DHeat, not to be restarting for ever', () => {
    expect(reconnectHint('reconnecting', 'viewer', 2)).toBe(t('session.reconnect.member'));
    expect(reconnectHint('reconnecting', 'viewer', LONG_TRIES)).toBe(t('session.reconnect.memberLong'));
    expect(reconnectHint('reconnecting', 'host', LONG_TRIES)).toBe(t('session.reconnect.host'));
    expect(reconnectHint('joined', 'viewer', 0)).toBeNull();
  });
  it('a member on another version is told, the host and the same version are not', () => {
    const doc = { level: '', needs: [], offers: [], version: '0.3.0+aaaaaaaa' };
    expect(versionGap('viewer', doc, '0.2.0+bbbbbbbb')).toBe('0.3.0+aaaaaaaa');
    expect(versionGap('viewer', doc, '0.3.0+aaaaaaaa')).toBe('');
    expect(versionGap('host', doc, '0.2.0+bbbbbbbb')).toBe('');
    expect(versionGap('viewer', { level: '', needs: [], offers: [] }, '0.2.0+bbbbbbbb')).toBe('');
  });
});
