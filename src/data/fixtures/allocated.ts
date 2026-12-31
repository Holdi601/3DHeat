import { Session } from 'node:inspector';

/**
 * The bytes of objects `call` makes a time, over `times` calls after as many to warm up: V8's own sampling, what was
 * collected meanwhile included. What a frame makes has to be collected again, and a collection holds a frame up.
 */
export function allocated(times: number, call: () => void): number {
  for (let i = 0; i < times; i++) call();
  const s = new Session();
  s.connect();
  const ask = (method: string, params: object = {}): unknown => {
    let out: unknown;
    s.post(method, params, (e, r) => {
      if (e) throw new Error(e.message);
      out = r;
    });
    return out;
  };
  ask('HeapProfiler.startSampling', { samplingInterval: 4096, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
  for (let i = 0; i < times; i++) call();
  interface Node {
    selfSize: number;
    children: Node[];
  }
  const sum = (n: Node): number => n.children.reduce((a, c) => a + sum(c), n.selfSize);
  const { profile } = ask('HeapProfiler.stopSampling') as { profile: { head: Node } };
  s.disconnect();
  return sum(profile.head) / times;
}
