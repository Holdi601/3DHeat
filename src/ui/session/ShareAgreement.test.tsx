/**
 * The host's agreement to share game assets (`ShareAgreement.tsx`, `shareFlow.ts`, `session/room.ts`), against a
 * stand-in of the session server's share routes that keeps an agreement as the real one does
 * (native/crates/session/tests/share_agreement.rs checks the real one).
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../../i18n';
import { refreshShareIndex, useShareIndex, type CatalogEntry } from '../../session/assets';
import { useLacks } from '../../session/lacks';
import { usePackListings } from '../../session/neededModels';
import { declineHostAsk, needId, publishRoom, resetMemberRoom, stopAsset, updateHostAsk, useHostAsk, useRoom, withdrawAssets } from '../../session/room';
import { useSessionStore } from '../../session/store';
import { useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import { answerConfirm } from '../shell/kit';
import { answerAgreement, useAgreementAsk } from './agreement';
import { AgreementQuestion, AssetTick } from './ShareAgreement';
import { shareEntries } from './shareFlow';

const item = (path: string, kind: CatalogEntry['kind'], game: string, name: string, extra: Partial<CatalogEntry> = {}): CatalogEntry => ({ path, kind, game, name, size: 3 << 20, extracted: kind === 'model-pack', confidential: false, ...extra });
const LEVEL = item('wt/berlin/berlin.glb', 'level', 'wt', 'berlin');
const PACK = item('model-packs/wt/model-pack.json', 'model-pack', 'wt', 'wt', { linked: true });
const OTHER = item('model-packs/wows/model-pack.json', 'model-pack', 'wows', 'wows');
const CONF = item('wt/closed/closed.glb', 'level', 'wt', 'closed', { confidential: true });

let agreed: Set<string>;
let shared: { id: string; path: string; kind: string; name: string; game: string; size: number; files: number; manifest: string }[];
let calls: string[];

function server(url: string, init?: RequestInit): Response {
  const path = new URL(url).pathname.replace('/__heat3d/share', '');
  const body = init?.body ? (JSON.parse(String(init.body)) as { path?: string; paths?: string[]; rights?: boolean; id?: string }) : null;
  const all = [LEVEL, PACK, OTHER, CONF];
  if (init?.method !== 'POST') return Response.json({ available: true, items: all, blocked: 0, shared, agreed: [...agreed] });
  calls.push(`${path || '/'} ${body?.path ?? body?.paths?.join() ?? body?.id ?? ''}`.trim());
  if (path === '/agree') {
    if (!body?.rights) return Response.json({ error: 'rights' }, { status: 403 });
    body.paths!.forEach((p) => agreed.add(p));
    return Response.json({ agreed: body.paths, refused: [] });
  }
  if (path === '/withdraw') {
    agreed.clear();
    shared = [];
    return new Response(null, { status: 204 });
  }
  if (path === '/stop') {
    const s = shared.find((x) => x.id === body!.id)!;
    agreed.delete(s.path);
    shared = shared.filter((x) => x !== s);
    return new Response(null, { status: 204 });
  }
  if (!agreed.has(body!.path!)) return Response.json({ error: 'not-agreed' }, { status: 403 });
  const it = all.find((i) => i.path === body!.path)!;
  const s = { id: `s${shared.length}`, path: it.path, kind: it.kind, name: it.name, game: it.game, size: it.size, files: 1, manifest: `${shared.length}`.repeat(64).slice(0, 64) };
  shared.push(s);
  return Response.json({ item: s });
}

const settle = () => new Promise((r) => setTimeout(r, 0));
const asked = () => useAgreementAsk.getState().ask?.items.map((i) => i.name) ?? null;

beforeEach(async () => {
  agreed = new Set();
  shared = [];
  calls = [];
  vi.stubGlobal('location', new URL('http://127.0.0.1:1/'));
  vi.stubGlobal('window', { setTimeout: () => 0 });
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => server(String(url), init));
  resetMemberRoom();
  useAgreementAsk.setState({ ask: null });
  useHostAsk.setState({ ask: null, declined: new Set() });
  useLacks.setState({ by: {}, version: 0 });
  useRaceStore.setState({ laps: [], carPacks: [] });
  usePackListings.setState({ by: { [PACK.path]: 'failed', [OTHER.path]: 'failed' } });
  useStore.setState({ dataset: null, level: { kind: 'model', name: 'berlin.glb' } as never });
  useSessionStore.setState({
    info: null,
    members: [
      { id: 1, name: 'Host', role: 'host', muted: false, mutedUntil: 0, connected: true },
      { id: 2, name: 'Alice', role: 'viewer', muted: false, mutedUntil: 0, connected: true },
    ],
  });
  await refreshShareIndex();
});
afterEach(() => vi.unstubAllGlobals());

describe('sharing game assets', () => {
  it('asks once before anything is sent, and sends nothing on "Don\'t share"', async () => {
    const no = shareEntries([LEVEL, PACK], { rightsGiven: true });
    await settle();
    expect(asked()).toEqual(['berlin', 'wt']);
    expect(calls).toEqual([]);
    answerAgreement(false);
    expect(await no).toBe(0);
    expect(calls).toEqual([]);
    // Yes: the agreement first, then the items; no other question on the way.
    const yes = shareEntries([LEVEL, PACK]);
    await settle();
    answerAgreement(true);
    expect(await yes).toBe(2);
    expect(calls).toEqual([`/agree ${LEVEL.path},${PACK.path}`, `/ ${LEVEL.path}`, `/ ${PACK.path}`]);
    // More of the pack agreed to: no question. A pack of another game: asked again.
    expect(await shareEntries([{ ...PACK, units: ['a', 'b'] }])).toBe(1);
    const other = shareEntries([OTHER]);
    await settle();
    expect(asked()).toEqual(['wows']);
    answerAgreement(false);
    expect(await other).toBe(0);
  });

  it('asks for the host\'s own matches as before, without the notice about game assets', async () => {
    const p = shareEntries([], { data: { name: 'my match', size: 10 } });
    await settle();
    expect(asked()).toBeNull();
    expect(answerConfirm(false)).toBe(true);
    expect(await p).toBe(0);
    expect(calls).toEqual([]);
  });

  it('takes the room\'s tick for exactly the items it was given for', async () => {
    const p = shareEntries([LEVEL, PACK], { rightsGiven: true, assetsAgreed: [LEVEL.path] });
    await settle();
    expect(asked()).toEqual(['berlin', 'wt']);
    answerAgreement(false);
    await p;
    expect(await shareEntries([LEVEL], { rightsGiven: true, assetsAgreed: [LEVEL.path] })).toBe(1);
  });

  it('keeps the warning of its own for an item marked confidential', async () => {
    const p = shareEntries([CONF]);
    await settle();
    answerAgreement(true);
    await vi.waitFor(() => expect(answerConfirm(false)).toBe(true));
    expect(await p).toBe(0);
    expect(calls).toEqual([`/agree ${CONF.path}`]);
  });

  it('shows what would go out by game and size, unticked, with Share off', () => {
    const html = renderToStaticMarkup(<AssetTick tick={{ given: false, set: () => undefined }} />);
    expect(html).toContain(t('session.agree.notice'));
    expect(html).toContain(t('session.agree.tick'));
    expect(html).not.toContain('checked');
    const dialog = renderToStaticMarkup(<AgreementQuestion items={[LEVEL, PACK, OTHER]} />);
    expect(dialog).toMatch(/<strong>War Thunder<\/strong>|<strong>wt<\/strong>/);
    expect(dialog).toContain('6.0 MiB');
    expect(dialog).toContain(t('session.agree.linked'));
    expect(dialog).not.toContain('checked');
    expect(dialog).toMatch(/<button[^>]*disabled=""[^>]*data-testid="agree-yes"|<button[^>]*data-testid="agree-yes"[^>]*disabled=""/);
    expect(dialog).not.toMatch(/<button[^>]*disabled=""[^>]*data-testid="agree-no"/);
  });
});

describe('the room after a no or a withdrawal', () => {
  const lv = needId('level', 'berlin');
  const mp = needId('model-pack', 'wt');
  const lacks = (ids: string[]) => useLacks.setState((s) => ({ by: { 2: ids }, version: s.version + 1 }));

  it('tells members the host is not sharing, and asks again for a new map', async () => {
    publishRoom();
    lacks([lv, mp]);
    updateHostAsk();
    expect(useHostAsk.getState().ask?.needs.map((n) => n.id)).toEqual([lv, mp]);
    expect(useRoom.getState().doc.notSharing).toBeUndefined();
    declineHostAsk();
    expect(useRoom.getState().doc.notSharing).toEqual([lv, mp]);
    updateHostAsk();
    expect(useHostAsk.getState().ask).toBeNull();
    useStore.setState({ level: { kind: 'model', name: 'closed.glb' } as never });
    publishRoom();
    const next = needId('level', 'closed');
    lacks([next, mp]);
    updateHostAsk();
    expect(useHostAsk.getState().ask?.needs.map((n) => n.id)).toContain(next);
    expect(useRoom.getState().doc.notSharing).toEqual([mp]);
  });

  it('withdrawn: offers go at once, members are told, the host is left alone until it shares again', async () => {
    await shareEntries([LEVEL, PACK], { assetsAgreed: [LEVEL.path, PACK.path] });
    expect(useRoom.getState().doc.offers.map((o) => o.need)).toEqual([lv, mp]);
    await withdrawAssets();
    expect(useShareIndex.getState().index).toMatchObject({ shared: [], agreed: [] });
    expect(useRoom.getState().doc.offers).toEqual([]);
    expect(useRoom.getState().doc.notSharing).toEqual([lv, mp]);
    lacks([lv, mp]);
    updateHostAsk();
    expect(useHostAsk.getState().ask).toBeNull();
    // Shared again from the panel: asked for the agreement again, and no longer said to be withheld.
    const p = shareEntries([PACK]);
    await settle();
    expect(asked()).toEqual(['wt']);
    answerAgreement(true);
    await p;
    expect(useRoom.getState().doc.notSharing).toEqual([lv]);
    // One item stopped takes only its own agreement back.
    await stopAsset(useShareIndex.getState().index!.shared[0]);
    expect(useRoom.getState().doc.notSharing).toEqual([lv, mp]);
    expect(useShareIndex.getState().index?.agreed).toEqual([]);
  });
});
