/**
 * The native viewport's channel socket, in a worker of its own (`frameChannel.ts`, `WorkerSocket`).
 *
 * A WebSocket moves a message's bytes to the network a piece at a time, each piece a task on the
 * thread that owns it. Owned by the page's main thread, a 1.5 MB frame went at about 10 MB/s while
 * the page was busy drawing (3 s behind), at 120 MB/s while it was idle; owned here, at 120 MB/s
 * either way, 10 ms a frame. The packets come transferred (no copy); those the app has not answered
 * when the socket closes go back to the page, so the commands can carry them.
 *
 * In: `{ open: url }`, then frames (ArrayBuffer, or `{ buf, len }`: a packet at the start of a pooled buffer) and
 * held pictures' names (text). Out: 'open', each answer (text, or `{ answer, back }` giving a pooled buffer back),
 * `{ closed: ArrayBuffer[] }` once.
 */

/** The worker's own scope (posting with a transfer list, as a worker does). */
const scope = self as unknown as { postMessage(m: unknown, transfer?: Transferable[]): void; onmessage: ((e: MessageEvent) => void) | null };

let ws: WebSocket | null = null;
/** Frames sent and not answered yet, in order: the buffer and the packet's length at its start. */
const unanswered: { buf: ArrayBuffer; len: number }[] = [];
let done = false;

function close(): void {
  if (done) return;
  done = true;
  // Each as long as its packet: the page sends them again as they are.
  const back = unanswered.splice(0).map((u) => (u.len === u.buf.byteLength ? u.buf : u.buf.slice(0, u.len)));
  scope.postMessage({ closed: back }, back);
  try {
    ws?.close();
  } catch {
    // already gone
  }
}

scope.onmessage = (e: MessageEvent) => {
  const m = e.data as { open: string } | { buf: ArrayBuffer; len: number } | ArrayBuffer | string;
  if (m === 'close') return close();
  if (typeof m === 'object' && m !== null && 'open' in m) {
    ws = new WebSocket(m.open);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => scope.postMessage('open');
    ws.onmessage = (ev) => {
      const answer = typeof ev.data === 'string' ? ev.data : '';
      // A packet in a bigger buffer (the page's pool, `copyOut`) goes back with its answer, to be used again.
      const u = unanswered.shift();
      if (u && u.len !== u.buf.byteLength) scope.postMessage({ answer, back: u.buf }, [u.buf]);
      else scope.postMessage(answer);
    };
    ws.onclose = ws.onerror = () => close();
    return;
  }
  // After the close the page answers such a frame itself (empty, as with no viewport).
  if (done || !ws) return;
  if (m instanceof ArrayBuffer) {
    unanswered.push({ buf: m, len: m.byteLength });
    ws.send(m);
  } else if (typeof m === 'object' && m !== null && 'buf' in m) {
    unanswered.push({ buf: m.buf, len: m.len });
    ws.send(new Uint8Array(m.buf, 0, m.len));
  } else ws.send(m);
};

export {};
