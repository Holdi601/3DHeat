/**
 * Members on an older 3DHeat (no mark in what they say of themselves) and a game it draws in mirror image: who is told
 * what, and what a new member's viewer keeps out of an older host's session. The new host's side is its server's
 * (`native/crates/session/tests/frame_hold.rs`).
 */
import { create as createMsg, fromBinary, toBinary } from '@bufbuild/protobuf';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FRAME_MARK } from '../data/frames';
import { useStore } from '../state/store';
import { session } from './client';
import { registerBuiltInDocs } from './docs';
import { holdOf, membersBehind, roomGame, useFrameHold } from './frameHold';
import { emptyMarks, useMarks } from './marks';
import { presence } from './presence';
import { ClientMsgSchema, Role, ServerMsgSchema, type ClientMsg } from './proto/heat3d/session/v1/session_pb';
import { checkHold, registerRoomDoc, useRoom } from './room';
import { useSessionStore } from './store';

/** A server's end of the connection, in this page. */
class FakeSocket {
  static readonly OPEN = 1;
  static readonly CONNECTING = 0;
  static all: FakeSocket[] = [];
  readyState = 1;
  binaryType = '';
  onmessage: ((e: { data: ArrayBuffer }) => void) | null = null;
  onopen: (() => void) | null = null;
  onclose: ((e: object) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: ClientMsg[] = [];
  constructor() {
    FakeSocket.all.push(this);
  }
  send(b: Uint8Array) {
    this.sent.push(fromBinary(ClientMsgSchema, b));
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code: 1006, reason: '' });
  }
  say(body: object) {
    const b = toBinary(ServerMsgSchema, createMsg(ServerMsgSchema, { body } as never));
    this.onmessage?.({ data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer });
  }
}

// The connection and its timers run on the window; put up after the modules have loaded (none of the page's own is there).
vi.stubGlobal('WebSocket', FakeSocket);
vi.stubGlobal('window', globalThis);
vi.stubGlobal('location', { href: 'http://localhost:1/' });

const member = (id: number, role: string, frame: string, name = `M${id}`) => ({ id, name, role: role as never, muted: false, mutedUntil: 0, connected: true, frame });
const room = (name: string, game: string, turned?: string) => ({ level: 'lv1', needs: [{ id: 'lv1', kind: 'level', name, game }], ...(turned ? { turned } : {}) });
const R6 = room('r6_Testhouse', 'r6siege');
const CS = room('de_test', 'cs2');

describe('who is held back from what', () => {
  it('names the mirrored game of a room: as a new host says it, or an older host by its map or laps', () => {
    expect(roomGame(room('x', '', 'r6'))).toBe('r6');
    expect(roomGame(R6)).toBe('r6');
    expect(roomGame(room('r6_Testhouse', ''))).toBe('r6');
    expect(roomGame(CS)).toBeNull();
  });

  it('new and new: nothing; an older member of a new host: named to everyone else; an older host: its new members hold back', () => {
    const turned = room('r6_Testhouse', 'r6siege', 'r6');
    const both = [member(1, 'host', FRAME_MARK), member(2, 'viewer', FRAME_MARK)];
    expect([membersBehind(both, 1, turned), holdOf('viewer', both, turned, 'r6').held]).toEqual([[], false]);
    const oldGuest = [member(1, 'host', FRAME_MARK), member(2, 'viewer', '', 'Ann'), member(3, 'draw', FRAME_MARK)];
    expect([membersBehind(oldGuest, 1, turned), membersBehind(oldGuest, 3, turned), holdOf('draw', oldGuest, turned, 'r6').held]).toEqual([['Ann'], ['Ann'], false]);
    const oldHost = [member(1, 'host', ''), member(2, 'viewer', FRAME_MARK)];
    expect([holdOf('viewer', oldHost, R6, null), holdOf('viewer', oldHost, CS, 'r6'), holdOf('host', oldHost, R6, 'r6').held]).toEqual([{ held: true, game: 'r6' }, { held: true, game: 'r6' }, false]);
  });

  it('any other game: nothing, whoever is older', () => {
    for (const [a, b] of [[FRAME_MARK, FRAME_MARK], [FRAME_MARK, ''], ['', FRAME_MARK]]) {
      const ms = [member(1, 'host', a), member(2, 'viewer', b)];
      expect([membersBehind(ms, 1, CS), holdOf('viewer', ms, CS, null).held]).toEqual([[], false]);
    }
  });
});

describe("a new member in an older host's session", () => {
  const json = (state: object) => JSON.stringify(state);
  const marks = (id: string) => ({ doc: 'marks', json: json({ meta: {}, colls: { pins: [{ id, at: { x: 1, y: 0, z: 2 }, text: id, color: [1, 1, 1], author: 'H', key: 'k', created: 1 }], strokes: [] } }) });
  const hostRoom = (r: object) => ({ doc: 'host-room', json: json({ meta: { level: 'lv1' }, colls: { needs: (r as typeof R6).needs, offers: [] } }) });
  const pose = { position: { x: 1, y: 2, z: 3 }, forward: { x: 0, y: 0, z: -1 }, fov: 60, aspect: 1.5 };
  const unsub: (() => void)[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.all = [];
    registerBuiltInDocs();
    registerRoomDoc();
    useMarks.setState({ doc: emptyMarks() });
    useStore.setState({ dataset: null, level: null });
    useFrameHold.setState({ held: false, game: null });
    unsub.push(useSessionStore.subscribe((s, p) => s.members !== p.members && checkHold()), useRoom.subscribe(checkHold));
  });
  afterEach(() => {
    session.leave();
    for (const u of unsub.splice(0)) u();
    vi.useRealTimers();
  });

  /** The connection up to its state, as a server gives it. */
  const enter = async (hostFrame: string, docs: object[]) => {
    const ws = FakeSocket.all[FakeSocket.all.length - 1];
    ws.say({ case: 'challenge', value: { nonce: new Uint8Array(32) } });
    await vi.waitFor(() => expect(ws.sent.some((m) => m.body.case === 'hello')).toBe(true));
    ws.say({ case: 'welcome', value: { you: 2, role: Role.DRAW, resume: 'r', seq: 1n, catchUp: false } });
    ws.say({ case: 'snapshot', value: { seq: 1n, docs } });
    ws.say({ case: 'roster', value: { members: [{ id: 1, name: 'Host', role: Role.HOST, connected: true, frame: hostFrame }, { id: 2, name: 'Me', role: Role.DRAW, connected: true, frame: hostFrame ? FRAME_MARK : '' }] } });
    return ws;
  };
  const from = (ws: FakeSocket) => {
    ws.say({ case: 'presence', value: { items: [{ member: 1, presence: { pose, tab: 'heat', mode: 'points' } }], gone: [] } });
    ws.say({ case: 'op', value: { seq: 2n, author: 1, authorName: 'Host', batch: { doc: 'marks', id: 'b2', at: 1, ops: [{ kind: 1, coll: 'pins', id: 'p2', json: json({ at: { x: 0, y: 0, z: 1 }, text: 'p2', color: [1, 1, 1], author: 'H', key: 'k', created: 1 }) }] } } });
  };
  const seen = () => [useMarks.getState().doc.pins.map((p) => p.id).sort(), [...presence.keys()]];

  it('says in its hello which way round it draws', async () => {
    session.join({ url: 'ws://localhost:1', name: 'Me' } as never);
    const ws = await enter(FRAME_MARK, []);
    const hello = ws.sent.find((m) => m.body.case === 'hello')!;
    expect((hello.body.value as { frame: string }).frame).toBe(FRAME_MARK);
  });

  it('takes no marks, cameras or views of a mirrored game and sends none, reads the room, and has it all again with another game', async () => {
    session.join({ url: 'ws://localhost:1', name: 'Me' } as never);
    await enter('', [marks('p1'), hostRoom(R6)]);
    // Known once the members are: the shared layers are read again, without the places.
    expect(useFrameHold.getState()).toEqual({ held: true, game: 'r6' });
    await vi.advanceTimersByTimeAsync(3000);
    const ws = await enter('', [marks('p1'), hostRoom(R6)]);
    from(ws);
    expect(seen()).toEqual([[], []]);
    expect(useRoom.getState().doc.level).toBe('lv1');
    const before = ws.sent.length;
    useMarks.getState().addPin({ x: 1, y: 1, z: 1 }, 'mine', 'Me', 'k');
    await vi.advanceTimersByTimeAsync(1500);
    expect(ws.sent.slice(before).filter((m) => ['batch', 'view', 'look', 'presence'].includes(m.body.case ?? ''))).toEqual([]);
    // Another map: whole again.
    ws.say({ case: 'op', value: { seq: 3n, author: 1, authorName: 'Host', batch: { doc: 'host-room', id: 'b3', at: 1, ops: [{ kind: 2, coll: 'needs', id: 'lv1', json: json({ name: 'de_test', game: 'cs2' }) }] } } });
    expect(useFrameHold.getState().held).toBe(false);
    await vi.advanceTimersByTimeAsync(3000);
    from(await enter('', [marks('p1'), hostRoom(CS)]));
    expect(seen()).toEqual([['p1', 'p2'], [1]]);
  });

  it('with a new host, or another game, goes on as before', async () => {
    for (const [frame, r] of [[FRAME_MARK, R6], ['', CS]] as const) {
      session.join({ url: 'ws://localhost:1', name: 'Me' } as never);
      from(await enter(frame, [marks('p1'), hostRoom(r)]));
      expect(useFrameHold.getState().held).toBe(false);
      expect(seen()).toEqual([['p1', 'p2'], [1]]);
      session.leave();
      useMarks.setState({ doc: emptyMarks() });
    }
  });
});
