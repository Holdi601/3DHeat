/**
 * What held a capacity load back (`tools/probe-capacity.mjs`, docs/app-limits.md): the limiter of a mode at a load
 * from what the probe measured (frames, presents, the viewport's GPU time per pass, the card's memory, the stop at
 * low free memory), and the load sizes a bisection tries next. Pure functions, tested in `capacity-limiter.test.mjs`.
 */

/** Labels of the profile that are not a pass of their own (counters, the frame's ends, waits before a pass). */
export const NOT_PASS =
  /^(TOTAL|start|listAskedK|listedK|listOver|planned)$|\.wait$/;
/** CPU phases that are waits or counts, not work: `acquire` waits for a free swap-chain image (the GPU behind). */
export const NOT_CPU_WORK = /^(acquire|packets|catchup)$/;

/** The part of the camera path with the most GPU time a frame (p99), and its dearest passes. */
export function topPasses(r) {
  let worst = null;
  for (const ph of r.phases ?? []) {
    const g = ph.passes?.gpu;
    if (!g) continue;
    const tot = g.TOTAL?.[1] ?? 0;
    if (!worst || tot > worst.total)
      worst = { phase: ph.phase, total: tot, g, cpu: ph.passes?.cpu ?? {} };
  }
  if (!worst) return null;
  const sorted = (m) =>
    Object.entries(m)
      .filter(([k]) => !NOT_PASS.test(k))
      .map(([k, v]) => ({ pass: k, p50: v[0], p99: v[1] }))
      .sort((a, b) => b.p99 - a.p99);
  const work = Object.fromEntries(
    Object.entries(worst.cpu).filter(([k]) => !NOT_CPU_WORK.test(k)),
  );
  return {
    phase: worst.phase,
    total: worst.total,
    gpu: sorted(worst.g).slice(0, 6),
    cpu: sorted(work).slice(0, 4),
  };
}

const ms1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : "-");

/** The camera's parts each mark is judged on: the whole map in view (orbit, pan), and close zoom. */
export const PARTS = { view: ["orbit", "pan"], zoom: ["zoom"] };

/**
 * A mode's result over some parts of the camera path only: frames, presents and GPU time (p99) the worst of those
 * parts, the passes theirs. A result without parts is returned as it is.
 */
export function partOf(r, which) {
  const ph = (r?.phases ?? []).filter((p) => PARTS[which].includes(p.phase));
  if (!r || !ph.length) return r;
  const worst = (k) => Math.max(...ph.map((p) => p[k] ?? 0));
  return {
    ...r,
    p99: worst("p99"),
    present: r.present ? { ...r.present, p99: worst("presentP99") } : r.present,
    viewportGpu: { ...(r.viewportGpu ?? {}), p99: worst("gpuP99") },
    phases: ph,
  };
}

/** Whether frames and presents (p99) held `fps` on a refresh of `per` ms: within 2.5 ms of a refresh or two. */
export function heldAt(r, fps) {
  // What reaches the screen: in the app the native viewport's presents (the page's frames are not what is shown,
  // and may run ahead of them), the worse of the two; and the viewport's GPU time must fit the frame as well.
  const seen = Math.max(r?.p99 ?? Infinity, r?.present?.p99 ?? 0);
  const gpu = r?.viewportGpu?.p99 ?? 0;
  return seen <= 1000 / fps + 2.5 && gpu <= 1000 / fps + 2.5;
}

/**
 * What held a mode back at a load, for `fps` (60 or 30): `{ kind, text }`. Kinds: `ram` (the probe's stop at
 * `--min-free-gb`), `vram` (the card's memory: a device lost to it, or rows left off the card), `plan` (a moving
 * frame drew a sample), `gpu:<pass>`, `cpu` (the engine's or the viewport's CPU work), `page` (the page's
 * frames), `present` (presents late with the GPU and CPU in time), `none` (in time; the text gives the headroom),
 * `error`.
 */
export function limiterOf(result, r, fps) {
  const per = 1000 / fps;
  const rows = result.rows;
  // What the load took of the machine's RAM: free before it less the least free during it (the app's private bytes
  // also count its card memory, which Windows backs with commit, so they overstate the RAM).
  const used =
    result.memory?.freeBefore && Number.isFinite(result.memory?.minFree)
      ? result.memory.freeBefore - result.memory.minFree
      : null;
  const ramRow = used
    ? ` (${(result.memory.freeBefore / 2 ** 30).toFixed(1)} GB free before, the load took ${(used / 2 ** 30).toFixed(1)} GB, ${(used / rows).toFixed(0)} B a row)`
    : "";
  const errs = [
    ...(result.errors ?? []),
    r?.error ?? "",
    result.error ?? "",
  ].join(" ");
  if (/device lost/i.test(errs) && /out of memory/i.test(errs))
    return {
      kind: "vram",
      text: `card memory: the device was lost to it${ramRow}`,
    };
  if (!r || r.error) {
    if (/free memory/.test(result.aborted ?? ""))
      return { kind: "ram", text: `RAM: ${result.aborted}${ramRow}` };
    return {
      kind: "error",
      text: `failed: ${(r?.error ?? result.error ?? result.aborted ?? "not measured").slice(0, 160)}`,
    };
  }
  if (r.live?.droppedRows > 0)
    return {
      kind: "vram",
      text: `card memory: ${r.live.droppedRows} rows not on the card`,
    };
  // The card nearly full (every program's memory, nvidia-smi): Windows pages its memory in and out, and every pass slows.
  if (
    r.gpuMemMaxMb &&
    result.gpuTotalMb &&
    r.gpuMemMaxMb > 0.92 * result.gpuTotalMb
  ) {
    return {
      kind: "vram",
      text: `card memory full: ${(r.gpuMemMaxMb / 1024).toFixed(1)} of ${(result.gpuTotalMb / 1024).toFixed(1)} GB in use (all programs), GPU ${ms1(r.viewportGpu?.p99)} ms p99`,
    };
  }
  if (r.drawnMin !== null && r.drawnMin < 0.999)
    return {
      kind: "plan",
      text: `a moving frame drew ${(100 * r.drawnMin).toFixed(0)} % of the rows`,
    };
  const gpu = r.viewportGpu?.p99 ?? 0;
  const cpu = r.cpu?.p99 ?? 0;
  const top = topPasses(r);
  const passText = top?.gpu?.length
    ? `; ${top.phase}: ${top.gpu
        .slice(0, 3)
        .map((p) => `${p.pass} ${ms1(p.p50)}/${ms1(p.p99)}`)
        .join(", ")} ms (p50/p99)`
    : "; pass unknown";
  // Over 80 % of a refresh the GPU's own spread puts frames past it (presents late with the GPU p99 at 14.9 of
  // 16.7 ms, heat3d at 100M, 2026-12-13): the card is the limit there too.
  if (
    gpu > 0.8 * per &&
    (gpu > per || Math.max(r.p99 ?? 0, r.present?.p99 ?? 0) > per + 2.5)
  ) {
    const pass = top?.gpu?.[0]?.pass ?? "unknown";
    return {
      kind: `gpu:${pass}`,
      text: `GPU ${ms1(gpu)} ms p99 of ${ms1(per)}, busy ${ms1(r.gpuUtilP50)} %${passText}`,
    };
  }
  const vcpu = top?.cpu?.[0];
  if (cpu > per || (vcpu && vcpu.p99 > per)) {
    return {
      kind: "cpu",
      text: `CPU: engine ${ms1(cpu)} ms p99${vcpu ? `, viewport ${vcpu.pass} ${ms1(vcpu.p99)} ms` : ""}`,
    };
  }
  // The viewport's own presents late too, with its GPU and CPU work in time: the pacing (the compositor, other
  // programs' load), not the page's work.
  if ((r.present?.p99 ?? 0) > per + 2.5)
    return {
      kind: "present",
      text: `presents p99 ${ms1(r.present.p99)} ms with the work in time (GPU ${ms1(gpu)} ms, CPU ${ms1(cpu)} ms): pacing`,
    };
  if (r.p99 > per + 2.5)
    return {
      kind: "page",
      text: `the page's frames p99 ${ms1(r.p99)} ms with the viewport's presents in time (GPU ${ms1(gpu)} ms)`,
    };
  return {
    kind: "none",
    text: `in time: GPU ${ms1(gpu)} ms p99 of ${ms1(per)} (${((100 * gpu) / per).toFixed(0)} %)${passText}`,
  };
}

/** Whether a mode held `fps` at a load, the whole map in view or close zoom (a load stopped or a mode failed: no). */
export function held(result, mode, fps, part = "view") {
  const r = result?.modes?.find((m) => m.mode === mode);
  if (!r || r.error) return false;
  if (part === "zoom") return fps === 60 ? r.zoom60 : r.zoom30;
  return fps === 60 ? r.fps60 : r.fps30;
}

/** A load size between `a` and `b` rows: their geometric mean, in whole 10M (1M under 20M). */
export function midway(a, b) {
  const m = Math.sqrt(a * b);
  const unit = m >= 20e6 ? 10e6 : 1e6;
  const v = Math.round(m / unit) * unit;
  return v > a && v < b ? v : null;
}
