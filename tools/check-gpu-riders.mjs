/**
 * People in vehicles, placed by the graphics card: the place shader itself (`gpuTracks/shader.ts`) run over a made-up
 * match (`testRiders.ts`), and every figure it writes compared with what the page's own arithmetic says
 * (`near.ts`, which the unit tests compare with the small matches' figures). On foot, getting in, riding, getting out;
 * an open truck and a closed van; figures at true size and three times that; the truck hidden.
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
  if (await fetch(`${base}src/render/gpuTracks/rideWords.ts`).then((r) => r.ok, () => false)) break;
  if (i > 300 || server.exitCode !== null) throw new Error('the dev server did not start');
  await new Promise((r) => setTimeout(r, 300));
}

const browser = await chromium.launch({
  channel: 'chromium',
  args: [...GUARD_ARGS, '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', ...(process.argv.includes('--gpu') ? [] : ['--enable-features=Vulkan', '--disable-vulkan-surface', '--use-webgpu-adapter=swiftshader'])],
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
    const { match, vehicles } = await load('render/gpuTracks/testRiders');
    const { gpuTrackStore } = await load('render/gpuTracks/store');
    const { PLACE_WGSL } = await load('render/gpuTracks/shader');
    const { trackRuns, TRACKS_UNIFORM_BYTES, writeTracksUniform } = await load('render/gpuTracks/gpuLayout');
    const { nearFigures } = await load('render/gpuTracks/near');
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
    const out = [];
    const viewProj = Float32Array.of(1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1);
    for (const kind of ['madeup-open-truck', 'madeup-van']) {
      const s = gpuTrackStore(match(kind), { maxKeys: 1 << 20 });
      const runs = trackRuns(s, 1e9);
      const words = new Uint32Array(s.trackData.length + s.keysAim.length);
      words.set(s.trackData);
      words.set(s.keysAim, s.trackData.length);
      const still = [buf(words), buf(s.keysA), buf(s.keysB), buf(runs.runsData)];
      const car = s.trackOf[0];
      for (const [scale, hidden] of [[1, false], [3, false], [1, true]])
        for (const t of [0.5, 1.7, 2, 2.4, 5, 5.37, 7.9, 8.2, 11]) {
          const visible = hidden ? Uint32Array.of(~(1 << car) >>> 0) : null;
          const f = { store: s, t, focalPx: 0, orthoPx: 0.002, minPixels: 0, stale: 1e6, scale, fullPx: 40, dartPx: 5, trailSeconds: 0, weapons: 0, visible, farMode: 0 };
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
          const want = kind === 'madeup-van' || hidden || t < 2 || t > 8 ? 0 : 3;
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
