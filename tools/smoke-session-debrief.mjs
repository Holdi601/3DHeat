/**
 * The mission planner's fog of war and debrief in a session, two real
 * browsers on a local `3dheat serve`, the member over an impaired line
 * (tools/net-impair.mjs: delay, jitter, loss, a line that drops):
 *
 *  - the host opens a made-up DCS mission under fog of war and plays blue;
 *    the member picks red in the panel, as a user does;
 *  - the member's page never receives blue's units: its plan and every
 *    WebSocket frame it was sent are searched for their names;
 *  - after the round both load the round's replay; the host shows
 *    everything (after-action view) and compares;
 *  - the member sees the same comparison; a match the member corrects by
 *    hand (once the host lets them change the plan's settings), and the plan
 *    start the host moves, reach the other side, also across a dropped line.
 *
 *   node tools/smoke-session-debrief.mjs [--impair 150,60,0.03]
 *
 * Needs the dev server (APP, default http://127.0.0.1:5291/) and the server
 * binary (HEAT3D_SERVE_BIN). Software GL: a correctness test.
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { impair } from './net-impair.mjs';

const APP = process.env.APP ?? 'http://127.0.0.1:5291/';
const BIN = process.env.HEAT3D_SERVE_BIN ?? ['H:/3DHeat-app/current/3dheat.exe', 'E:/cargo-targets/3dheat/release/3dheat.exe'].find(existsSync);
if (!BIN) throw new Error('no 3dheat binary: set HEAT3D_SERVE_BIN');
const arg = (name, dflt) => (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : dflt);
const [DELAY, JITTER, LOSS] = arg('impair', '150,60,0.03').split(',').map(Number);
const PORT = Number(process.env.SESSION_PORT ?? 7700 + Math.floor(Math.random() * 90));
const SERVER = `http://127.0.0.1:${PORT}`;
const TOKEN = randomBytes(32).toString('hex');
const PASSWORD = 'debrief smoke password 1234';
const BLUE_SECRETS = ['Viper 1-1', 'Viper 1-2', 'Reserve 1', 'Fly the route', 'AAA reported', 'Bullseye (Blue)'];

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(
  BIN,
  ['serve', '--plain-http', '--port', String(PORT), '--test-cost', '--host-token', TOKEN, '--password-env', 'HEAT3D_SMOKE_PW', '--allow-origin', new URL(APP).origin, '--max-per-addr', '16', '--state-dir', mkdtempSync(join(tmpdir(), 'heat3d-debrief-smoke-')), '--name', 'Debrief'],
  { env: { ...process.env, HEAT3D_SMOKE_PW: PASSWORD }, stdio: ['ignore', 'pipe', 'pipe'] },
);
server.stderr.on('data', () => {});
for (let i = 0; i < 100; i++) {
  try {
    if ((await fetch(`${SERVER}/session.json`)).ok) break;
  } catch {
    /* not up yet */
  }
  await wait(100);
}
const proxy = await impair({ target: `127.0.0.1:${PORT}`, delay: DELAY, jitter: JITTER, loss: LOSS, seed: 7 });
const MEMBER_SERVER = `http://127.0.0.1:${proxy.port}`;

const browsers = [];
const errors = [];
async function open(label, url, hash = '') {
  // Each viewer its own browser: two software-GL pages in one browser grow its GPU process.
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2'] });
  browsers.push(browser);
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  const page = await ctx.newPage();
  for (const r of ['figure-pack', 'model-pack', 'unit-catalogs']) await ctx.route(`**/__heat3d/${r}*`, (x) => x.fulfill({ status: 204, body: '' }));
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/WebSocket connection to .* failed|Failed to load resource|ERR_CONNECTION|net::/.test(m.text())) errors.push(`${label}: ${m.text()}`);
  });
  // Every frame the page is sent, as text (protobuf strings are UTF-8 in the bytes).
  const frames = [];
  page.on('websocket', (ws) => ws.on('framereceived', (f) => frames.push(typeof f.payload === 'string' ? f.payload : Buffer.from(f.payload).toString('latin1'))));
  await page.goto(`${APP}?backend=webgl2&session=${encodeURIComponent(url)}${hash}`, { waitUntil: 'commit', timeout: 180_000 });
  await page.waitForFunction(() => !!window.__heat3dSession && !!window.__3dheat_engine && !!window.__3dheat, null, { timeout: 600_000 });
  return { label, page, frames };
}
const S = (v, fn, arg) => v.page.evaluate(fn, arg);
async function until(v, pred, arg, ms = 20_000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await S(v, pred, arg);
    if (last) return last;
    await wait(200);
  }
  return last;
}
const plan = (v) =>
  S(v, async () => {
    const { usePlanStore } = await window.__3dheat.modules['state/planStore']();
    const st = usePlanStore.getState();
    return { plan: st.plan, full: st.full };
  });

try {
  const host = await open('host', SERVER, `#host=${TOKEN}`);
  await until(host, () => window.__heat3dSession.store.getState().state === 'joined');
  const member = await open('member', MEMBER_SERVER);
  await S(member, ({ url, password }) => window.__heat3dSession.client.join({ url, name: 'Red player', password }), { url: MEMBER_SERVER, password: PASSWORD });
  const id = await until(member, () => window.__heat3dSession.store.getState().me);
  await S(host, ({ id }) => window.__heat3dSession.client.admin('admit', id, { role: 'draw' }), { id });
  check('the member joined over the impaired line', !!(await until(member, () => window.__heat3dSession.store.getState().state === 'joined')));

  // ------------------------------------------------------------ the mission under fog of war
  for (const v of [host, member]) await v.page.getByRole('tab', { name: /^Tactics/ }).click();
  const bytes = await S(host, async () => [...(await import('/src/tactics/fixtures/fogMission.ts')).fogMiz()]);
  const t0 = Date.now();
  await host.page.locator('input[type=file][accept*=".miz"]').first().setInputFiles({ name: 'fog.miz', mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });
  const ask = host.page.locator('.dialog', { hasText: 'Which side do you play?' });
  await ask.waitFor({ timeout: 60_000 });
  await ask.getByRole('button', { name: /Blue/ }).first().click();
  await host.page.locator('.dialog .dialog-head button').first().click({ timeout: 5000 }).catch(() => {});
  // The member: the mission arrives, the member picks red in the panel.
  await until(member, async () => {
    const { usePlanStore } = await window.__3dheat.modules['state/planStore']();
    return !!usePlanStore.getState().plan.fog?.on;
  });
  await S(member, () => window.__3dheat.modules['ui/shell/shellStore']().then((m) => m.useShell.getState().setTask('plan', 'plan')));
  const side = member.page.locator('label.field', { hasText: 'You play' }).locator('select');
  await side.waitFor({ timeout: 20_000 });
  await side.selectOption({ label: 'Red' });
  const red = await until(member, async () => {
    const { usePlanStore } = await window.__3dheat.modules['state/planStore']();
    const p = usePlanStore.getState().plan;
    return p.figures.some((f) => f.label === 'Red CAP 1') ? p.figures.map((f) => f.label) : null;
  });
  check('the member sees the mission as red: its own units', !!red, `${Date.now() - t0} ms; ${(red || []).join(', ')}`);
  {
    const { plan: p, full } = await plan(member);
    const text = JSON.stringify(full ?? p) + (await member.page.locator('body').innerText());
    const leaked = BLUE_SECRETS.filter((x) => text.includes(x));
    check("blue's units, briefing and markers are not in the member's plan nor page", !leaked.length, leaked.join(', '));
    const inFrames = BLUE_SECRETS.filter((x) => member.frames.some((f) => f.includes(x)));
    check(`nor in any of the ${member.frames.length} WebSocket frames the member was sent`, !inFrames.length, inFrames.join(', '));
  }

  // ------------------------------------------------------------ after the round: replay, after-action view, compare
  for (const v of [host, member])
    await S(v, async () => {
      const { debriefReplay } = await import('/src/tactics/fixtures/debriefReplay.ts');
      window.__3dheat.useStore.getState().setDataset(debriefReplay());
    });
  await S(host, () => window.__3dheat.modules['ui/shell/shellStore']().then((m) => m.useShell.getState().setTask('plan', 'plan')));
  await host.page.getByRole('button', { name: 'Show everything (after the round)' }).last().click();
  await host.page.locator('.dialog button', { hasText: 'Show everything (after the round)' }).last().click();
  const t1 = Date.now();
  const revealed = await until(member, async () => {
    const { usePlanStore } = await window.__3dheat.modules['state/planStore']();
    return usePlanStore.getState().plan.figures.some((f) => f.label === 'Viper 1-1');
  });
  check('the after-action view reaches the member: blue is shown now', !!revealed, `${Date.now() - t1} ms`);
  await host.page.getByRole('button', { name: 'Compare with the replay' }).last().click();
  const t2 = Date.now();
  const hostSum = await until(host, async () => {
    const { useDebrief } = await window.__3dheat.modules['state/debriefStore']();
    const r = useDebrief.getState().result;
    return r ? r.units.filter((u) => u.unit).map((u) => `${u.label}:${u.verdict}`).sort() : null;
  });
  const settingsThere = await until(member, async () => {
    const { usePlanStore } = await window.__3dheat.modules['state/planStore']();
    return !!usePlanStore.getState().plan.debrief;
  });
  check("the debrief's settings reach the member", !!settingsThere, `${Date.now() - t2} ms`);
  await member.page.getByRole('button', { name: 'Show debrief' }).last().click();
  const memberSum = await until(member, async () => {
    const { useDebrief } = await window.__3dheat.modules['state/debriefStore']();
    const r = useDebrief.getState().result;
    return r ? r.units.filter((u) => u.unit).map((u) => `${u.label}:${u.verdict}`).sort() : null;
  });
  check('both see the same comparison', JSON.stringify(hostSum) === JSON.stringify(memberSum) && hostSum?.length === 3, `${JSON.stringify(hostSum)} | ${JSON.stringify(memberSum)}`);

  // ------------------------------------------------------------ corrections both ways, also across a dropped line
  // A member who may draw may not change the plan's own settings: the panel says so; the host lets them.
  const disabled = await member.page.locator('.debrief-table select').first().isDisabled();
  check("a drawing member's match lists are locked, the panel says why", disabled && (await member.page.getByText('Only the host, and members the host lets change').count()) > 0);
  await S(host, ({ id }) => window.__heat3dSession.client.admin('setRole', id, { role: 'elevated' }), { id });
  await until(member, () => window.__heat3dSession.store.getState().role === 'elevated');
  const row = member.page.locator('.debrief-table tr').filter({ has: member.page.locator('td:first-child', { hasText: /^Viper 1-1$/ }) });
  await row.locator('select').selectOption({ label: (await row.locator('select option').allInnerTexts()).find((o) => /Viper 1-2/.test(o)) });
  const t3 = Date.now();
  const handAtHost = await until(host, async () => {
    const { usePlanStore } = await window.__3dheat.modules['state/planStore']();
    const p = usePlanStore.getState().plan;
    const f = p.figures.find((x) => x.label === 'Viper 1-1');
    return p.debrief?.how?.[f.id] === 'hand' && /Viper 1-2/.test(p.debrief.units[f.id]);
  });
  check("the member's correction reaches the host", !!handAtHost, `${Date.now() - t3} ms`);
  proxy.drop(2500);
  await S(host, async () => {
    const { useDebrief } = await window.__3dheat.modules['state/debriefStore']();
    const { useStore } = window.__3dheat;
    useDebrief.getState().setOffset(useStore.getState().dataset.timeRange[0] + 12);
  });
  const t4 = Date.now();
  const offAtMember = await until(
    member,
    async () => {
      const { usePlanStore } = await window.__3dheat.modules['state/planStore']();
      const d = usePlanStore.getState().plan.debrief;
      return d && Math.abs(d.offset - window.__3dheat.useStore.getState().dataset.timeRange[0] - 12) < 1e-6;
    },
    undefined,
    40_000,
  );
  check('the plan start the host moved reaches the member across a dropped line', !!offAtMember, `${Date.now() - t4} ms after the drop began`);
  const [hd, md] = await Promise.all([host, member].map(async (v) => JSON.stringify((await plan(v)).plan.debrief)));
  check('host and member end with the same debrief settings', hd === md);
  console.log(`impaired line (${DELAY}±${JITTER} ms, loss ${LOSS}): ${JSON.stringify(proxy.stats)}`);
  check('no page errors', !errors.length, errors.slice(0, 4).join(' | '));
} finally {
  for (const b of browsers) await b.close().catch(() => {});
  await proxy.close();
  server.kill();
}
process.exit(failed ? 1 : 0);
