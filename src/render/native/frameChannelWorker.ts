/**
 * The native viewport's channel socket, in a worker of its own (`frameChannel.ts`, `WorkerSocket`).
 *
 * A WebSocket moves a message's bytes to the network a piece at a time, each piece a task on the
 * thread that owns it. Owned by the page's main thread, a 1.5 MB frame went at about 10 MB/s while
 * the page was busy drawing (3 s behind), at 120 MB/s while it was idle; owned here, at 120 MB/s
 * either way, 10 ms a frame. The packets come transferred (no copy); those the app has not answered
 * when the socket closes go back to the page, so the commands can carry them.
 *
 * In: `{ open: url }`, then frames (ArrayBuffer) and held pictures' names (text). Out: 'open', each
 * answer (text), `{ closed: ArrayBuffer[] }` once.
 */

/** The worker's own scope (posting with a transfer list, as a worker does). */
const scope = self as unknown as { postMessage(m: unknown, transfer?: Transferable[]): void; onmessage: ((e: MessageEvent) => void) | null };

let ws: WebSocket | null = null;
/** Frames sent and not answered yet, in order. */
const unanswered: ArrayBuffer[] = [];
let done = false;

function close(): void {
  if (done) return;
  done = true;
  const back = unanswered.splice(0);
  scope.postMessage({ closed: back }, back);
  try {
    ws?.close();
  } catch {
    // already gone
  }
}

scope.onmessage = (e: MessageEvent) => {
  const m = e.data as { open: string } | ArrayBuffer | string;
  if (m === 'close') return close();
  if (typeof m === 'object' && m !== null && 'open' in m) {
    ws = new WebSocket(m.open);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => scope.postMessage('open');
    ws.onmessage = (ev) => {
      unanswered.shift();
      scope.postMessage(typeof ev.data === 'string' ? ev.data : '');
    };
    ws.onclose = ws.onerror = () => close();
    return;
  }
  // After the close the page answers such a frame itself (empty, as with no viewport).
  if (done || !ws) return;
  if (m instanceof ArrayBuffer) unanswered.push(m);
  ws.send(m);
};

export {};
