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
    shown: shownAll(ph) ?? r.shown,
    viewportGpu: { ...(r.viewportGpu ?? {}), p99: worst("gpuP99") },
    phases: ph,
  };
}

/** The parts' screen statistics (`shownOf` per part) together: the worst p99 and max, the counts summed. */
export function shownAll(phases) {
  const s = (phases ?? []).map((p) => p.shown).filter((x) => x && Number.isFinite(x.p99));
  if (!s.length) return null;
  const sum = (k) => s.reduce((a, x) => a + (x[k] ?? 0), 0);
  return {
    n: sum("n"),
    p99: Math.max(...s.map((x) => x.p99)),
    max: Math.max(...s.map((x) => x.max)),
    refreshes: sum("refreshes"),
    repeats: sum("repeats"),
    dropped: sum("dropped"),
  };
}

/**
 * What reached the screen (p99 ms): in the app with the screen's own statistics (DX12) the time between the pictures
 * it showed; else the worse of the page's frames and the viewport's presents (the times it handed pictures over).
 * The hand-over times spread by a few milliseconds around the page's beat (p99 19 to 21 ms at 60 Hz on a busy PC)
 * while the screen showed a new picture at every refresh: a mailbox swap chain shows the newest picture at each
 * refresh, so a picture handed over late within its refresh is not late on the screen (2026-12-14).
 */
export function seenOf(r) {
  if (r?.shown && Number.isFinite(r.shown.p99)) return r.shown.p99;
  return Math.max(r?.p99 ?? Infinity, r?.present?.p99 ?? 0);
}

/** Whether frames and presents (p99) held `fps` on a refresh of `per` ms: within 2.5 ms of a refresh or two. */
export function heldAt(r, fps) {
  // What reaches the screen (`seenOf`); and the viewport's GPU time must fit the frame as well.
  const seen = seenOf(r);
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
    (gpu > per || seenOf(r) > per + 2.5)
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
  // What the screen showed (DX12): late there with the work in time is pacing; in time there, the hand-over times'
  // spread and the page's frames did not reach the screen.
  if (r.shown && Number.isFinite(r.shown.p99)) {
    if (r.shown.p99 > per + 2.5)
      return {
        kind: "present",
        text: `the screen's pictures p99 ${ms1(r.shown.p99)} ms (${r.shown.repeats} of ${r.shown.refreshes} refreshes without a new one) with the work in time (GPU ${ms1(gpu)} ms, CPU ${ms1(cpu)} ms): pacing`,
      };
    return {
      kind: "none",
      text: `in time: GPU ${ms1(gpu)} ms p99 of ${ms1(per)} (${((100 * gpu) / per).toFixed(0)} %), the screen ${r.shown.repeats} of ${r.shown.refreshes} refreshes without a new picture${passText}`,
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

/**
 * Where each late present came from (`viewport_times` of one part of the camera path, the app): every present
 * interval over `over` ms (by default the verdict's bound: a refresh of `per` ms and 2.5 ms) is laid on the packet it showed and the one before, and the time it was
 * late by goes to the stage that grew most between the two: `page clock` (the page's frame began late: its
 * animation frame), `page work` (began on time, sent late), `transit` (sent on time, came to the viewport late),
 * `viewport` (came on time, presented late: the render thread; its own steps say where), `carried` (a picture of the
 * viewport's own clock), or `unknown` (no packet matched). `t`: `{ intervals, presentAt, transit, steps }` as
 * `NativeRenderer.times` gives them. Returns counts by cause and the worst cases.
 */
export function lateOf(t, per, over = per + 2.5) {
  const out = { late: 0, by: {}, worst: [] };
  const iv = t?.intervals ?? [];
  const at = t?.presentAt ?? [];
  const steps = t?.steps ?? [];
  // [seq, sent, took, recv, answered, via, bytes, began], wall ms, by arrival.
  const tr = (t?.transit ?? []).filter((x) => x[3] > 0).sort((a, b) => a[3] - b[3]);
  const n = Math.min(iv.length, at.length);
  /** The last packet that reached the viewport before `ms`. */
  const packetAt = (ms) => {
    let lo = 0;
    let hi = tr.length - 1;
    let best = null;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (tr[m][3] <= ms) {
        best = tr[m];
        lo = m + 1;
      } else hi = m - 1;
    }
    return best;
  };
  /** When present `k`'s batch was taken (its acquire, draw and present call before it): packets after it wait for the next. */
  const drawnFrom = (k) => {
    const s = steps[k];
    return s ? at[k] - (s[3] ?? 0) - (s[4] ?? 0) - (s[5] ?? 0) - 0.05 : at[k];
  };
  const stages = (p, ms) =>
    p && p[7] > 0 && p[1] > 0
      ? { began: p[7], work: p[1] - p[7], transit: p[3] - p[1], viewport: ms - p[3] }
      : null;
  for (let k = 1; k < n; k++) {
    if (!(iv[k] > over)) continue;
    out.late++;
    const s = steps[k] ?? null;
    let cause = "unknown";
    let parts = null;
    if (s && s[7] === 1) cause = "carried";
    else {
      const a = stages(packetAt(drawnFrom(k)), at[k]);
      const b = stages(packetAt(drawnFrom(k - 1)), at[k - 1]);
      if (a && b && a.began !== b.began) {
        parts = {
          "page clock": a.began - b.began - per,
          "page work": a.work - b.work,
          transit: a.transit - b.transit,
          viewport: a.viewport - b.viewport,
        };
        cause = Object.entries(parts).sort((x, y) => y[1] - x[1])[0][0];
      } else if (a && b) cause = "viewport";
    }
    out.by[cause] = (out.by[cause] ?? 0) + 1;
    out.worst.push({
      ms: Math.round(iv[k] * 10) / 10,
      // When it was presented (wall ms).
      at: at[k],
      cause,
      parts: parts && Object.fromEntries(Object.entries(parts).map(([x, v]) => [x, Math.round(v * 10) / 10])),
      // The present's own way: wake (ms before the present), messages, decode, acquire, draw, present call,
      // packets, carried, held for its beat.
      step: s && s.map((v) => Math.round(v * 100) / 100),
    });
  }
  out.worst = out.worst.sort((a, b) => b.ms - a.ms).slice(0, 12);
  return out;
}

/**
 * What the screen showed (`viewport_times` "shown", DX12: DXGI's frame statistics read after each present, as
 * [present number, refresh it was shown at, refresh at reading]): the time between two pictures shown, in refreshes
 * of `per` ms, the refreshes that showed no new picture (repeats) and the pictures never shown (a newer one came in
 * the same refresh). Between two samples `n` presents apart over `k` refreshes, min(n, k) refreshes showed a new
 * picture. Null without samples (Vulkan, another OS).
 */
export function shownOf(samples, per) {
  const s = (samples ?? []).filter((x) => Array.isArray(x) && x[1] > 0).sort((a, b) => a[0] - b[0]);
  if (s.length < 2) return null;
  const iv = [];
  let repeats = 0;
  let dropped = 0;
  let refreshes = 0;
  for (let i = 1; i < s.length; i++) {
    const n = s[i][0] - s[i - 1][0];
    const k = s[i][1] - s[i - 1][1];
    if (n <= 0 || k < 0) continue;
    refreshes += k;
    const shown = Math.min(n, k);
    repeats += k - shown;
    dropped += n - shown;
    // The refreshes between the pictures shown, spread over them (exact where the samples are a present apart).
    for (let j = 0; j < shown; j++) iv.push((k / shown) * per);
  }
  const q = (p) => {
    const v = [...iv].sort((a, b) => a - b);
    return v.length ? v[Math.min(v.length - 1, Math.floor(v.length * p))] : null;
  };
  return {
    n: iv.length,
    p50: q(0.5),
    p99: q(0.99),
    max: iv.length ? Math.max(...iv) : null,
    refreshes,
    repeats,
    dropped,
  };
}

/** The most a frame's GPU work, one submit, may take (ms): Windows resets the card past ~2 s (TDR), and a frame of
 *  a quarter second is a freeze the person sees. `tools/probe-capacity.mjs --max-frame-ms` changes it. */
export const HANG_MS = 250;

/**
 * A GPU hang in the app's log (the native viewport's lines, `HEAT3D_VIEWPORT_PROFILE`): the device lost (the card
 * was reset: Windows' ~2 s limit on GPU work, a TDR), or a frame's GPU time (`TOTAL`), a pass or a submit over
 * `limitMs`. The capacity ladder of 2026-12-14 lost the device in line heat at 5M rows and the figure overlay at
 * 20M with a 3.3 s submit, and drew a 4.2 s heat-sums build step at 700M without losing it.
 * Returns `{ lost, gpu, submit, acquire, pass, over, text }` (ms are the largest seen; `pass` the dearest pass at it).
 */
export function hangOf(log, limitMs = HANG_MS) {
  const s = String(log ?? "");
  const lost = /GPU device lost|Device is lost/.test(s);
  let gpu = 0;
  let pass = null;
  let submit = 0;
  let acquire = 0;
  for (const line of s.split(/\r?\n/)) {
    const gpuLine = line.includes("viewport profile gpu ms");
    const cpuLine = line.includes("viewport profile cpu ms");
    if (!gpuLine && !cpuLine) continue;
    for (const m of line.matchAll(/([A-Za-z][\w.+]*) [\d.]+\/[\d.]+\/([\d.]+)/g)) {
      const v = Number(m[2]);
      if (!Number.isFinite(v)) continue;
      if (gpuLine && m[1] === "TOTAL") gpu = Math.max(gpu, v);
      else if (gpuLine && !NOT_PASS.test(m[1]) && v > (pass?.ms ?? 0)) pass = { pass: m[1], ms: v };
      else if (cpuLine && m[1] === "submit") submit = Math.max(submit, v);
      else if (cpuLine && m[1] === "acquire") acquire = Math.max(acquire, v);
    }
  }
  const over = lost || gpu > limitMs || submit > limitMs || (pass?.ms ?? 0) > limitMs;
  const parts = [];
  if (lost) parts.push("GPU device lost (the card was reset)");
  if (gpu > limitMs) parts.push(`a frame's GPU work ${ms1(gpu)} ms`);
  if ((pass?.ms ?? 0) > limitMs) parts.push(`pass ${pass.pass} ${ms1(pass.ms)} ms`);
  if (submit > limitMs) parts.push(`a submit ${ms1(submit)} ms`);
  return {
    lost,
    gpu,
    submit,
    acquire,
    pass,
    over,
    text: over ? `${parts.join(", ")} (limit ${limitMs} ms)` : `longest frame GPU ${ms1(gpu)} ms, submit ${ms1(submit)} ms`,
  };
}
