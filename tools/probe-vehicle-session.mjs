/**
 * The Vehicles tab's hit analysis as it is used, in the desktop app: a real match loaded and playing underneath, then
 * paused, then a session hosted with one member in a browser, then many matches loaded; at each step the page's frame
 * intervals, the viewport's present intervals, the bytes sent to the viewport a frame and, for a slow step, where the
 * page's time went (a CPU profile). It names what slows a step down; the frame probe without a match is
 * `probe-vehicle-heat.mjs`.
 *
 *   node tools/probe-vehicle-session.mjs --exe <3dheat-app.exe> --match <file> --many <folder> [--vehicle <id>]
 *        [--seconds 8] [--steps play,pause,host,packs,many] [--packs warthunder,wows] [--out <folder>] [--port 5391] [--strict]
 *
 * The app's page has to be a development build (`npx vite build --mode development` into `web/` beside the exe): the
 * probe drives it through its hooks. The recordings stay local. Hidden window; hold the GPU lock (agent rules).
 * `--strict` fails (exit 1) when a step's page frames are over p99 `--p99 <ms>` (33) or the presents fall under 30 a second.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';
import { chromium } from 'playwright';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const EXE = arg('exe', '');
const MATCH = path.resolve(arg('match', ''));
const MANY = arg('many', '');
const VEHICLE = arg('vehicle', 'germ_pzkpfw_vi_ausf_h1_tiger');
const SECONDS = Number(arg('seconds', '8'));
const STEPS = new Set(arg('steps', 'play,pause,host,many').split(','));
const OUT = path.resolve(arg('out', path.join(process.env.TEMP ?? '.', 'probe-vehicle-session')));
const PORT = Number(arg('port', '5391'));
const CDP = Number(arg('cdp-port', '9343'));
const P99 = Number(arg('p99', '33'));
const STRICT = process.argv.includes('--strict');
/** An error of a measured run stays here: the page finds no report address to send it to. */
const NO_REPORTS = '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.now();
const log = (s) => console.log(`[${((Date.now() - T0) / 1000).toFixed(0)} s] ${s}`);
mkdirSync(OUT, { recursive: true });

// A session server already on this PC would be joined by the app instead of its own: never somebody's session.
const open = await new Promise((r) => {
  const c = connect(7878, '127.0.0.1');
  c.once('connect', () => (c.destroy(), r(true)));
  c.once('error', () => r(false));
});
if (open) {
  console.log('a session server runs on this PC (7878): not measured beside it');
  process.exit(2);
}

/** The app's page over the DevTools port, without the network events (a match's bytes would go through them). */
async function quietCdp(port) {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise((ok, fail) => ((ws.onopen = ok), (ws.onerror = fail)));
  const t = {
    send(m) {
      if (m.method === 'Network.enable' || m.method === 'Network.disable') {
        queueMicrotask(() => t.onmessage?.({ id: m.id, ...(m.sessionId ? { sessionId: m.sessionId } : {}), result: {} }));
        return;
      }
      ws.send(JSON.stringify(m));
    },
    close: () => ws.close(),
  };
  ws.onmessage = (e) => t.onmessage?.(JSON.parse(e.data));
  ws.onclose = () => t.onclose?.();
  return t;
}

const data = path.join(OUT, 'app-data');
rmSync(data, { recursive: true, force: true });
const app = spawn(EXE, [], {
  env: {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP} "${NO_REPORTS}"`,
    WEBVIEW2_USER_DATA_FOLDER: path.join(data, 'webview2'),
    HEAT3D_HIDDEN_WINDOW: '1',
    HEAT3D_NO_UPDATE: '1',
    HEAT3D_SESSION_PORT: String(PORT),
    HEAT3D_DATA_DIR: path.join(data, 'data'),
    APPDATA: path.join(data, 'appdata'),
  },
  stdio: 'ignore',
});
let browser = null, member = null, failed = 0;
const rows = [];
try {
  for (const until = Date.now() + 120_000; !browser && Date.now() < until;) {
    try {
      browser = await chromium.connectOverCDP(await quietCdp(CDP));
    } catch {
      await sleep(250);
    }
  }
  let page = null;
  for (let i = 0; i < 600 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost|127\.0\.0\.1/.test(p.url())) ?? null;
    if (!page) await sleep(100);
  }
  page.on('pageerror', (e) => log(`page error: ${String(e).slice(0, 200)}`));
  await page.waitForFunction(() => !!globalThis.__3dheat_engine && !!globalThis.__3dheat && !!globalThis.__heat3dSession, null, { timeout: 180_000 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  for (let i = 0; i < 40; i++) {
    if (await page.locator('.dialog-scrim').count()) {
      await page.evaluate(() => document.querySelector('.dialog-scrim .dialog-head button')?.click());
      break;
    }
    await sleep(250);
  }
  // Every byte sent to the app besides the frames' channel (meshes, rows, textures).
  await page.evaluate(() => {
    const t = globalThis.__TAURI_INTERNALS__;
    const sent = (globalThis.__sent = { bytes: 0, calls: 0, by: {} });
    const was = t.invoke.bind(t);
    const count = (cmd, args) => {
      const n = args instanceof ArrayBuffer ? args.byteLength : ArrayBuffer.isView(args) ? args.byteLength : 0;
      sent.bytes += n;
      sent.calls++;
      sent.by[cmd] = (sent.by[cmd] ?? 0) + n;
    };
    try {
      t.invoke = (cmd, args, o) => (count(cmd, args), was(cmd, args, o));
    } catch {
      sent.calls = -1;
    }
    const i = document.createElement('input');
    Object.assign(i, { type: 'file', multiple: true, id: 'vhp-files' });
    i.style.display = 'none';
    document.body.append(i);
  });
  log('app up');

  const top = (profile) => {
    const self = new Map();
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    profile.samples.forEach((id, k) => {
      const f = byId.get(id).callFrame;
      const key = `${f.functionName || '(anonymous)'} ${f.url.split('/').pop()}:${f.lineNumber + 1}`;
      self.set(key, (self.get(key) ?? 0) + profile.timeDeltas[k] / 1000);
    });
    const total = [...self.values()].reduce((a, b) => a + b, 0);
    return [...self].filter(([k]) => !k.startsWith('(idle)')).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, ms]) => `${((100 * ms) / total).toFixed(0)}% ${k}`);
  };

  /** One step measured: page frames, presents, bytes; `during` runs meanwhile. */
  async function measure(name, during) {
    await cdp.send('Profiler.start');
    const running = page.evaluate(async (secs) => {
      const e = globalThis.__3dheat_engine, sent = globalThis.__sent;
      const native = e.renderer;
      await native?.times?.();
      const b0 = sent.bytes, by0 = { ...sent.by }, d0 = e.live.frames;
      const dts = [];
      const t0 = performance.now();
      let last = t0;
      while (performance.now() - t0 < secs * 1000) {
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        dts.push(now - last);
        last = now;
        e.invalidate?.(1);
      }
      const wall = last - t0;
      const n = await native?.times?.();
      const q = (l, p) => (l.length ? [...l].sort((a, b) => a - b)[Math.min(l.length - 1, Math.floor(l.length * p))] : NaN);
      const frameBytes = (n?.transit ?? []).reduce((a, x) => a + (x[6] || 0), 0);
      const by = Object.entries(sent.by).map(([k, v]) => [k, v - (by0[k] ?? 0)]).filter(([, v]) => v > 1e5).sort((a, b) => b[1] - a[1]).slice(0, 4);
      return {
        page: [q(dts, 0.5), q(dts, 0.99), Math.max(...dts)], frames: dts.length, drawn: ((e.live.frames - d0) * 1000) / wall,
        present: n?.intervals?.length ? [q(n.intervals, 0.5), q(n.intervals, 0.99), Math.max(...n.intervals)] : null, presents: ((n?.intervals?.length ?? 0) * 1000) / wall,
        coreCpu: n?.cpu?.length ? q(n.cpu, 0.5) : null, frameKB: frameBytes / 1024 / Math.max(1, n?.packets ?? dts.length), otherMBs: (sent.bytes - b0) / 1e6 / (wall / 1000), by,
      };
    }, SECONDS);
    if (during) await during();
    const r = await running;
    const { profile } = await cdp.send('Profiler.stop');
    const f = (l) => (l ? l.map((x) => x.toFixed(1)).join('/') : '-');
    log(`${name}: page ${f(r.page)} ms (${r.drawn.toFixed(1)} drawn/s); presents ${f(r.present)} ms (${r.presents.toFixed(1)}/s), core ${r.coreCpu?.toFixed(1) ?? '-'} ms; ${r.frameKB.toFixed(0)} KB a frame, ${r.otherMBs.toFixed(1)} MB/s besides${r.by.length ? ` (${r.by.map(([k, v]) => `${k} ${(v / 1e6).toFixed(1)} MB`).join(', ')})` : ''}`);
    if (r.page[1] > 25) for (const l of top(profile)) console.log(`      ${l}`);
    if (r.page[0] > 40) writeFileSync(path.join(OUT, `${name.replace(/\W+/g, '-')}.cpuprofile`), JSON.stringify(profile));
    const ok = r.page[1] <= P99 && r.presents >= 30;
    if (STRICT && !ok) failed++;
    rows.push({ name, ...r });
    return r;
  }

  // As a person loads: dropped on the view of the Heatmap tab, Load pressed on the card.
  const load = async (files) => {
    await tab('heat');
    await sleep(500);
    await page.setInputFiles('#vhp-files', files);
    const before = await page.evaluate(() => {
      const dt = new DataTransfer();
      for (const f of document.querySelector('#vhp-files').files) dt.items.add(f);
      const stage = document.querySelector('.stage');
      stage.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      stage.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      globalThis.__before = globalThis.__3dheat.useStore.getState().dataset;
      return !!globalThis.__before;
    });
    const go = page.getByTestId('load-card-go');
    await page.waitForFunction(() => { const b = document.querySelector('[data-testid=load-card-go]'); return b && !b.disabled; }, null, { timeout: 180_000 }).catch(async (e) => {
      log(`no load card: ${await page.evaluate(() => document.querySelector('.load-card')?.innerText ?? document.body.innerText.slice(0, 400)).catch(() => '?')}`);
      throw e;
    });
    log(`card${before ? ' (over the last load)' : ''}: ${(await page.locator('.load-card').innerText()).replace(/\s+/g, ' ').slice(0, 260)}`);
    const t0 = Date.now();
    await go.click();
    await page.waitForFunction(() => { const s = globalThis.__3dheat.useStore.getState(); return s.dataset && s.dataset !== globalThis.__before && !s.load.active; }, null, { timeout: 420_000 });
    log(`${files.length} matches loaded in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    await tab('match');
    await sleep(3000);
    await page.evaluate(() => {
      const st = globalThis.__3dheat.useStore, d = st.getState().dataset;
      st.getState().seek(d.timeRange[0] + (d.timeRange[1] - d.timeRange[0]) * 0.4);
      st.getState().patchTimeline({ playing: true, speed: 1 });
    });
    const now = await page.evaluate(() => { const s = globalThis.__3dheat.useStore.getState(); return { mode: s.mode, rows: s.dataset.count, playing: s.timeline.playing, level: s.level?.name ?? null }; });
    log(`shown: ${JSON.stringify(now)}`);
  };
  const tab = (name) => page.evaluate(async (n) => (await globalThis.__3dheat.modules['state/raceStore']()).useRaceStore.getState().setTab(n), name);
  const playing = (on) => page.evaluate((p) => globalThis.__3dheat.useStore.getState().patchTimeline({ playing: p }), on);
  const many = MANY ? readdirSync(MANY).filter((f) => f.endsWith('.3dheat')).sort().map((f) => path.join(MANY, f)) : [MATCH];
  const openHits = async () => {
    await page.evaluate(async () => {
      globalThis.__vhc = await globalThis.__3dheat.modules['vehicle/mass/client']();
      globalThis.__vh = globalThis.__vhc.useHitMass;
    });
    await page.setInputFiles('#vhp-files', many);
    const n = await page.evaluate(async (id) => {
      const { loadHits, patchHits } = globalThis.__vhc, st = globalThis.__vh;
      void loadHits([...document.querySelector('#vhp-files').files]);
      for (let k = 0; k < 6000 && !(st.getState().stats && !st.getState().stats.running && st.getState().result && !st.getState().platesPending); k++) await new Promise((r) => setTimeout(r, 100));
      // The vehicle asked for where these matches have it, else the one they hit most.
      if (!st.getState().facets?.vehicles.some((v) => v.id === id)) id = st.getState().vehicle;
      patchHits({ vehicle: id });
      for (let k = 0; k < 600 && !(st.getState().vehicle === id && st.getState().platesKey && st.getState().result?.key?.startsWith(id)); k++) await new Promise((r) => setTimeout(r, 100));
      return { hits: st.getState().result?.hits, vehicle: st.getState().vehicle, all: st.getState().stats?.hits };
    }, VEHICLE);
    log(`hit analysis: ${n.all} hits of ${many.length} matches, ${n.hits} on ${n.vehicle}`);
    await sleep(2000);
  };
  // A range changed ten times a second for the step's time, as a hand on a filter does.
  const dragging = async () => {
    await page.evaluate(async (secs) => {
      const { patchFilter, holdFilter } = globalThis.__vhc;
      const st = globalThis.__vh;
      let steps = 0;
      const un = st.subscribe((s, p) => s.result !== p.result && steps++);
      holdFilter?.(true);
      const t0 = performance.now();
      while (performance.now() - t0 < secs * 1000 - 500) {
        const u = ((performance.now() - t0) / 1000) % 4;
        patchFilter({ distance: [null, 200 + 400 * (u < 2 ? u : 4 - u)] });
        await new Promise((r) => setTimeout(r, 60));
      }
      patchFilter({ distance: undefined });
      holdFilter?.(false);
      un();
      globalThis.__steps = steps / secs;
    }, SECONDS);
    log(`   the view answered ${(await page.evaluate(() => globalThis.__steps)).toFixed(1)} times a second while the filter was dragged`);
  };

  await load([MATCH]);
  await sleep(12_000);
  log(`level: ${await page.evaluate(() => globalThis.__3dheat.useStore.getState().level?.name ?? 'none')}`);
  await measure('1 match playing, Match tab');
  if (STEPS.has('play') || STEPS.has('pause')) {
    await tab('vehicle');
    await sleep(3000);
    await measure('1 match playing, Vehicles tab');
    await openHits();
    await measure('1 match playing, hit analysis');
    await playing(false);
    await sleep(500);
    await measure('1 match paused, hit analysis');
    await playing(true);
    await measure('1 match playing, hit analysis, filter dragged', dragging);
  } else {
    await tab('vehicle');
    await openHits();
  }
  const step = async (name, run) => {
    if (!STEPS.has(name)) return;
    await run().catch((e) => {
      failed++;
      log(`step ${name} stopped: ${String(e?.message ?? e).slice(0, 400)}`);
    });
  };
  /** The app's own session, a member of it in a browser (the page the app's server hands out); null when it is not up. */
  const joinMember = async () => {
    const up = await page.waitForFunction(() => globalThis.__heat3dSession.store.getState().state === 'joined' && globalThis.__heat3dSession.store.getState().role === 'host', null, { timeout: 60_000 }).then(() => true, () => false);
    log(`the app's own session: ${up ? 'joined as its host' : 'NOT up'}`);
    if (!up) return null;
    await page.evaluate(() => globalThis.__heat3dSession.client.invite('viewer', 5, 3_600_000, 'probe'));
    const token = await (await page.waitForFunction(() => globalThis.__heat3dSession.store.getState().lastInvite?.token, null, { timeout: 20_000 })).jsonValue();
    member = await chromium.launch({ channel: 'chromium', args: ['--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2', NO_REPORTS] });
    const mp = await (await member.newContext({ viewport: { width: 1000, height: 700 }, ignoreHTTPSErrors: true })).newPage();
    // The app's server speaks HTTPS to everybody but its own window.
    const at = (await page.evaluate(() => globalThis.__heat3dSession.client.serverUrl())).replace(/^(http|ws):/, 'https:');
    await mp.goto(`${at.replace(/\/ws$/, '').replace(/\/$/, '')}/#invite=${token}`, { waitUntil: 'commit', timeout: 60_000 });
    await mp.waitForFunction(() => !!window.__heat3dSession?.client?.engine, null, { timeout: 180_000 });
    await mp.evaluate((invite) => window.__heat3dSession.client.join({ url: window.location.origin, name: 'Member', password: '', invite }), token);
    for (let k = 0; k < 60; k++) {
      const st = await mp.evaluate(() => window.__heat3dSession.store.getState().state);
      if (st === 'joined') break;
      // In the waiting room: the host lets it in.
      await page.evaluate(() => { const s = globalThis.__heat3dSession; for (const w of s.store.getState().waiting ?? []) s.client.admin('admit', w.id); });
      if (k === 59) throw new Error(`the member did not get in: ${JSON.stringify(await mp.evaluate(() => { const s = window.__heat3dSession.store.getState(); return [s.state, s.error, window.location.href.slice(0, 40)]; }))}`);
      await sleep(500);
    }
    log('a member joined');
    return mp;
  };
  await step('host', async () => {
    const mp = await joinMember();
    if (!mp) return;
    await measure('hosting, member just joined');
    // What the member is offered it takes, as the friend did.
    const said = await mp.evaluate(async () => {
      const out = [];
      for (let k = 0; k < 20; k++) {
        for (const b of document.querySelectorAll('button')) if (/^(yes|download|load|get|ja)\b/i.test(b.textContent.trim()) && b.offsetParent && !b.disabled && !b.dataset.probed) {
          b.dataset.probed = '1';
          out.push(b.textContent.trim().slice(0, 40));
          b.click();
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      return out;
    });
    log(`the member pressed: ${said.join(' | ') || 'nothing offered'}`);
    await measure('hosting, member downloading (a)');
    await measure('hosting, member downloading (b)');
    await measure('hosting, filter dragged', dragging);
    const look = await mp.evaluate(() => ({ tab: document.querySelector('[role=tab][aria-selected=true]')?.textContent ?? '', text: document.body.innerText.slice(0, 200).replace(/\s+/g, ' ') }));
    log(`the member sees: ${JSON.stringify(look)}`);
    await mp.screenshot({ path: path.join(OUT, 'member.png') }).catch(() => {});
    await member.close();
    member = null;
  });
  // The host shares whole model packs (`--packs`, by game) with the member, who fetches every file of them: read,
  // hashed and sent by the app while it plays.
  await step('packs', async () => {
    const mp = await joinMember();
    if (!mp) return;
    const frames = (secs) => mp.evaluate(async (secs) => {
      const dts = [], t0 = performance.now();
      for (let last = t0; performance.now() - t0 < secs * 1000;) {
        await new Promise((r) => requestAnimationFrame(r));
        dts.push(performance.now() - last);
        last = performance.now();
      }
      dts.sort((a, b) => a - b);
      return [dts[dts.length >> 1], dts[Math.floor(dts.length * 0.99)], dts[dts.length - 1]].map((x) => x.toFixed(1)).join('/');
    }, secs);
    const share = page.evaluate(async (games) => {
      const c = globalThis.__heat3dSession.client, at = new URL(c.serverUrl(), location.href).origin, out = [];
      const call = async (body) => {
        const r = await fetch(`${at}/__heat3d/share`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${c.hostToken()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
        return r.ok ? r.json() : { error: `${r.status} ${await r.text()}` };
      };
      const items = (await call())?.items ?? [];
      out.push(`${items.length} items on offer`);
      for (const g of games) {
        const it = items.find((i) => i.kind === 'model-pack' && i.game === g);
        const t0 = performance.now();
        const r = it ? await call({ path: it.path, rights: true, allow_extracted: true, confidential_ok: false }) : { error: 'no such pack' };
        out.push(`${g}: ${r.item ? `${r.item.files} files, ${(r.item.size / 1e9).toFixed(2)} GB, read and hashed in ${((performance.now() - t0) / 1000).toFixed(1)} s` : r.error}`);
        globalThis.__shared = out;
      }
      // As the host's window does after Allow all: its list read again, the room following it.
      await globalThis.__heat3dSession.room?.useShareIndex?.setState?.({ index: await call(), at: Date.now() });
      return out;
    }, arg('packs', 'warthunder,wows').split(','));
    await measure('hosting, whole packs read and hashed for the share');
    await measure('hosting, whole packs read and hashed for the share (b)');
    log(`shared: ${(await share).join(' | ')}`);
    const [ok, no] = [/^(yes|download|load|get|ja)\b/i, /^(no|not now|nein)\b/i];
    const said = await mp.evaluate(async ([y]) => {
      const out = [];
      for (let k = 0; k < 10; k++) {
        for (const b of document.querySelectorAll('button')) if (new RegExp(y, 'i').test(b.textContent.trim()) && b.offsetParent && !b.disabled && !b.dataset.probed) (b.dataset.probed = '1'), out.push(b.textContent.trim().slice(0, 40)), b.click();
        await new Promise((r) => setTimeout(r, 300));
      }
      return out;
    }, [ok.source, no.source]);
    log(`the member pressed: ${said.join(' | ') || 'nothing offered'}`);
    // Every file of the packs asked for, six at a time as a browser does, on top of what the member's page fetches itself.
    await mp.evaluate(async () => {
      const auth = { Authorization: `Bearer ${window.__heat3dSession.client.token()}` };
      const got = (window.__got = { files: 0, bytes: 0, failed: 0, stop: false });
      const { items } = await (await fetch('/api/shared', { headers: auth })).json();
      const list = [];
      for (const i of items) if (i.kind === 'model-pack') list.push(...(await (await fetch(`/a/${i.manifest}`, { headers: auth })).json()).files.map((f) => f.hash));
      const next = async () => {
        for (let h; !got.stop && (h = list.shift());) {
          const r = await fetch(`/a/${h}`, { headers: auth }).then((r) => (r.ok ? r.arrayBuffer() : null), () => null);
          if (r) (got.files++, (got.bytes += r.byteLength));
          else got.failed++;
        }
      };
      for (let k = 0; k < 6; k++) void next();
    });
    for (const k of ['a', 'b', 'c']) {
      const was = await mp.evaluate(() => window.__got.bytes);
      let theirs = '';
      await measure(`hosting, member fetching whole packs (${k})`, async () => (theirs = await frames(SECONDS - 1)));
      const got = await mp.evaluate(() => ({ ...window.__got }));
      log(`   the member's own frames ${theirs} ms; it has ${got.files} files, ${(got.bytes / 1e9).toFixed(2)} GB (${((got.bytes - was) / 1e6 / SECONDS).toFixed(0)} MB/s), ${got.failed} failed`);
    }
    await measure('hosting, member fetching whole packs, filter dragged', dragging);
    await mp.evaluate(() => (window.__got.stop = true));
    await member.close();
    member = null;
  });
  await step('many', async () => {
    await tab('match');
    await load(many);
    await sleep(15_000);
    await measure(`${many.length} matches playing, Match tab`);
    await tab('vehicle');
    await openHits();
    await measure(`${many.length} matches playing, hit analysis`);
    await playing(false);
    await sleep(500);
    await measure(`${many.length} matches paused, hit analysis`);
    await playing(true);
    await measure(`${many.length} matches playing, filter dragged`, dragging);
  });
  writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(rows, null, 1));
} catch (e) {
  console.log(`STOPPED: ${String(e?.stack ?? e).slice(0, 1200)}`);
  failed++;
} finally {
  await member?.close().catch(() => {});
  await browser?.close().catch(() => {});
  app.kill();
}
process.exit(failed ? 1 : 0);
