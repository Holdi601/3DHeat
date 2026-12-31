/**
 * People in vehicles, placed by the graphics card: the place shader itself (`gpuTracks/shader.ts`) run over a made-up
 * match (`testRiders.ts`), and every figure it writes compared with what the page's own arithmetic says
 * (`near.ts`, which the unit tests compare with the small matches' figures). On foot, getting in, riding, getting out;
 * an open truck and a closed van; figures at true size and three times that; the truck hidden; a player who is a
 * soldier, then a helicopter, then a truck. Then the arrows of the far view, by both shaders (WebGPU's and WebGL2's
 * `EVAL_GLSL_VS`): one for each thing where it is, as what it is then, and none for who sits in a vehicle.
 *
 *   node tools/check-gpu-riders.mjs [--port 5475] [--gpu]     (--gpu: on the graphics card, else in software)
 */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, GUARD_ARGS, guardedEnv } from './browser-guard.mjs';

const at = process.argv.indexOf('--port');
const PORT = at > 0 ? Number(process.argv[at + 1]) : 5475;
const OUT = path.join(tmpdir(), 'check-gpu-riders');
mkdirSync(OUT, { recursive: true });
const base = `http://127.0.0.1:${PORT}/`;
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { stdio: 'ignore', windowsHide: true, env: guardedEnv(OUT) });
process.on('exit', () => server.kill());
for (let i = 0; ; i++) {
  if (await fetch(`${base}src/render/gpuTracks/moreWords.ts`).then((r) => r.ok, () => false)) break;
  if (i > 300 || server.exitCode !== null) throw new Error('the dev server did not start');
  await new Promise((r) => setTimeout(r, 300));
}

const browser = await chromium.launch({
  channel: 'chromium',
  args: [...GUARD_ARGS, '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', ...(process.argv.includes('--gpu') ? [] : ['--enable-features=Vulkan', '--disable-vulkan-surface', '--use-webgpu-adapter=swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'])],
});
let failed = 0;
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('  page:', e.message));
  await page.routeWebSocket(/./, () => {});
  await page.route('**/blank.html', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto(`${base}blank.html`);
  const lines = await page.evaluate(async () => {
    const load = (f) => import(`/src/${f}.ts`);
    const { drives, match, vehicles } = await load('render/gpuTracks/testRiders');
    const { gpuTrackStore } = await load('render/gpuTracks/store');
    const { PLACE_WGSL } = await load('render/gpuTracks/shader');
    const { trackRuns, TRACKS_UNIFORM_BYTES, writeTracksUniform } = await load('render/gpuTracks/gpuLayout');
    const { nearFigures } = await load('render/gpuTracks/near');
    const { emptyPose, evaluateTrack } = await load('render/gpuTracks/evaluate');
    const { EVAL_GLSL_FS, EVAL_GLSL_VS } = await load('render/gpuTracks/glsl');
    vehicles();
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return ['FAIL no WebGPU in this browser'];
    const dev = await adapter.requestDevice({ requiredLimits: { maxStorageBuffersPerShaderStage: Math.min(10, adapter.limits.maxStorageBuffersPerShaderStage) } });
    const errors = [];
    dev.onuncapturederror = (e) => errors.push(e.error.message);
    const module = dev.createShaderModule({ code: PLACE_WGSL });
    for (const m of (await module.getCompilationInfo()).messages) if (m.type === 'error') errors.push(`${m.lineNum}: ${m.message}`);
    const pipe = await dev.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'place' } });
    const S = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    const buf = (data, usage = S) => {
      const b = dev.createBuffer({ size: Math.max(64, Math.ceil(data.byteLength / 4) * 4), usage });
      dev.queue.writeBuffer(b, 0, data.buffer, data.byteOffset, data.byteLength);
      return b;
    };
    const read = async (b) => {
      const to = dev.createBuffer({ size: b.size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const e = dev.createCommandEncoder();
      e.copyBufferToBuffer(b, 0, to, 0, b.size);
      dev.queue.submit([e.finish()]);
      await to.mapAsync(GPUMapMode.READ);
      return to.getMappedRange().slice(0);
    };
    /** The arrows WebGL2's pass writes for a store at a frame: x, z and the domain each. */
    const glDarts = (s, vs, fs) => {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl) throw new Error('no WebGL2 in this browser');
      const prog = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
        const sh = gl.createShader(type);
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) errors.push(`WebGL2: ${gl.getShaderInfoLog(sh)}`);
        gl.attachShader(prog, sh);
      }
      gl.transformFeedbackVaryings(prog, ['oOrigin', 'oForward', 'oUp', 'oTeam'], gl.INTERLEAVED_ATTRIBS);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) errors.push(`WebGL2: ${gl.getProgramInfoLog(prog)}`);
      gl.useProgram(prog);
      const W = 256;
      const texture = (unit, name, data, words) => {
        const [inner, format] = { 1: [gl.R32UI, gl.RED_INTEGER], 2: [gl.RG32UI, gl.RG_INTEGER], 4: [gl.RGBA32UI, gl.RGBA_INTEGER] }[words];
        const h = Math.max(1, Math.ceil(data.length / words / W));
        const full = new Uint32Array(W * h * words);
        full.set(data);
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
        gl.texImage2D(gl.TEXTURE_2D, 0, inner, W, h, 0, format, gl.UNSIGNED_INT, full);
        for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
        gl.uniform1i(gl.getUniformLocation(prog, name), unit);
      };
      texture(0, 'uTracks', s.trackData, 4);
      texture(1, 'uKeysA', s.keysA, 2);
      texture(2, 'uKeysB', s.keysB, 1);
      texture(3, 'uVis', Uint32Array.of(0xffffffff), 1);
      const u = (n) => gl.getUniformLocation(prog, n);
      gl.uniform1i(u('uW'), W);
      gl.uniform1i(u('uTrackCount'), s.tracks);
      const room = gl.createBuffer();
      gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, room);
      gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, s.tracks * 64, gl.STREAM_READ);
      gl.bindVertexArray(gl.createVertexArray());
      return (f, viewProj) => {
        gl.uniformMatrix4fv(u('uViewProj'), false, viewProj);
        gl.uniform4f(u('uCam'), 0, 100, 0, f.t);
        gl.uniform1f(u('uTLo'), f.t - Math.fround(f.t));
        gl.uniform4f(u('uPx'), f.focalPx, f.orthoPx, f.minPixels, f.stale);
        gl.uniform4f(u('uLod'), s.units, f.scale, f.fullPx, f.dartPx);
        gl.uniform4f(u('uOpt'), -1, 1, 0, 1);
        gl.uniform4f(u('uSym'), f.farMode, 36, 28, 0);
        gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, room);
        gl.enable(gl.RASTERIZER_DISCARD);
        gl.beginTransformFeedback(gl.POINTS);
        gl.drawArrays(gl.POINTS, 0, s.tracks);
        gl.endTransformFeedback();
        const e = gl.getError();
        if (e) errors.push(`WebGL2 error ${e}`);
        const d = new Float32Array(s.tracks * 16);
        gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, d);
        return Array.from({ length: s.tracks }, (_, i) => d.subarray(i * 16, i * 16 + 16)).filter((x) => x[3] > 0).map((x) => [x[0], x[2], ((-x[15] - 1000) >>> 16) & 15]);
      };
    };
    const out = [];
    const viewProj = Float32Array.of(1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1);
    for (const kind of ['madeup-open-truck', 'madeup-van', 'who drives']) {
      const s = gpuTrackStore(kind === 'who drives' ? drives() : match(kind), { maxKeys: 1 << 20 });
      const runs = trackRuns(s, 1e9);
      const words = new Uint32Array(s.trackData.length + s.keysAim.length);
      words.set(s.trackData);
      words.set(s.keysAim, s.trackData.length);
      const still = [buf(words), buf(s.keysA), buf(s.keysB), buf(runs.runsData)];
      const car = s.trackOf[0];
      const darts = glDarts(s, EVAL_GLSL_VS, EVAL_GLSL_FS);
      for (const [scale, hidden, far] of [[1, false, false], [3, false, false], [1, true, false], [1, false, true]])
        for (const t of [0.5, 1.7, 2, 2.4, 3.3, 5, 5.37, 6.2, 7.9, 8.2, 9.6, 11]) {
          const visible = hidden ? Uint32Array.of(~(1 << car) >>> 0) : null;
          const f = { store: s, t, focalPx: 0, orthoPx: 0.002, minPixels: 0, stale: 1e6, scale, fullPx: 40, dartPx: far ? 1e6 : 5, trailSeconds: 0, weapons: 0, visible, farMode: far ? 1 : 0 };
          const u = new ArrayBuffer(TRACKS_UNIFORM_BYTES);
          writeTracksUniform(u, f, viewProj, [0, 100, 0], { trailRoom: 1000, trailTolerance: 0.5, marks: false });
          const counts = buf(new Uint32Array(s.meshes.length + 2));
          const inst = dev.createBuffer({ size: runs.total * 64, usage: S });
          const all = [buf(new Uint8Array(u), GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST), still[0], still[1], still[2], still[3], counts, inst, buf(new Float32Array(16000)), buf(visible ?? Uint32Array.of(0xffffffff, 0)), buf(new Uint32Array(4))];
          const e = dev.createCommandEncoder();
          const p = e.beginComputePass();
          p.setPipeline(pipe);
          p.setBindGroup(0, dev.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: all.map((buffer, binding) => ({ binding, resource: { buffer } })) }));
          p.dispatchWorkgroups(Math.ceil(s.tracks / 64));
          p.end();
          dev.queue.submit([e.finish()]);
          const n = new Uint32Array(await read(counts));
          const data = new Float32Array(await read(inst));
          const rows = (mesh, d, from, k) => Array.from({ length: k }, (_, i) => [mesh, ...d.slice((from + i) * 16, (from + i + 1) * 16)]);
          const gpu = s.meshes.flatMap((_, m) => rows(m, data, runs.runFirst[m], n[m]));
          if (far) {
            // Every thing that sits nowhere: one arrow, where it is, saying what it is then.
            const pose = emptyPose();
            const want = [];
            for (let i = 0; i < s.tracks; i++) {
              evaluateTrack(s, i, t, 1e6, pose);
              if (pose.ride) continue;
              want.push([pose.x, pose.z, (s.trackData[pose.look + 15] >>> 16) & 15]);
            }
            const word = (v) => ((-v - 1000) >>> 16) & 15;
            const mine = gpu.filter((x) => x[0] < s.meshes.length).map((x) => [x[1], x[3], word(x[16])]);
            const theirs = darts(f, viewProj);
            const same = (l) => l.length === want.length && [...l].sort(byPlace).every((x, i) => x.every((v, k) => Math.abs(v - want[i][k]) < 0.05));
            const byPlace = (a, b) => Math.round((a[0] - b[0]) * 10) || Math.round((a[1] - b[1]) * 10);
            want.sort(byPlace);
            for (const [name, l] of [['WebGPU', mine], ['WebGL2', theirs]]) out.push(`${same(l) ? 'ok  ' : 'FAIL'} ${kind} at ${t} s, far off, ${name}: ${l.length} arrows for ${want.length}${same(l) ? '' : `; ${JSON.stringify([l, want])}`}`);
            continue;
          }
          const cpu = nearFigures(s, { ...f, viewProj, camera: [0, 100, 0], noWeapons: true }).flatMap((b) => rows(s.meshes.indexOf(b.mesh), b.data, 0, b.count));
          const order = (a, b) => a[0] - b[0] || Math.round((a[1] - b[1]) * 10) || Math.round((a[3] - b[3]) * 10);
          gpu.sort(order);
          cpu.sort(order);
          let worst = 0;
          let what = '';
          for (let i = 0; i < Math.min(gpu.length, cpu.length); i++)
            for (let k = 0; k < 17; k++) {
              // The stride's fraction and speed, and an aim nobody has, may differ in the last digit.
              const off = Math.abs(gpu[i][k] - cpu[i][k]) / (k > 11 || k === 9 ? 50 : 1);
              if (off > worst) [worst, what] = [off, `figure ${i} of mesh ${gpu[i][0]}, lane ${k}: ${gpu[i][k]} for ${cpu[i][k]}`];
            }
          const sit = (l) => l.filter((x) => s.meshes[x[0]].person && ((x[9] - 8388608) & 255) === 255).length;
          const want = kind === 'who drives' ? (hidden || t < 8 || t > 10.5 ? 0 : 2) : kind === 'madeup-van' || hidden || t < 2 || t > 8 ? 0 : 3;
          const ok = gpu.length === cpu.length && worst < 0.05 && sit(gpu) === want;
          out.push(`${ok ? 'ok  ' : 'FAIL'} ${kind} at ${t} s, size ${scale}${hidden ? ', vehicle hidden' : ''}: ${gpu.length} figures for ${cpu.length}, ${sit(gpu)} sitting for ${want}${ok ? '' : `; ${what}`}`);
        }
    }
    return [...errors.map((m) => `FAIL ${m}`), ...out];
  });
  for (const l of lines) {
    console.log(l);
    if (l.startsWith('FAIL')) failed++;
  }
} finally {
  await browser.close();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
