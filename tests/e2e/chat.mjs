// The chat, with two players in separate browsers through a relay running locally (`npm run dev`
// in relay/): "/" opens the box and types nothing, the game's keys do nothing while typing, Return
// sends and does not also get out, the other player reads it in the log and over the speaker's
// head, HTML stays text, floods stop, /mute works, and squads write there too.
//
//   RELAY=ws://localhost:8787 node tests/e2e/chat.mjs
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launch } from './launch.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const out = join(here, 'out');
mkdirSync(out, { recursive: true });

const relayWs = process.env.RELAY ?? 'ws://localhost:8787';
if (!(await fetch(relayWs.replace(/^ws/, 'http') + '/').then((r) => r.ok, () => false))) {
  console.log('FAIL  relay not running: start it with `npm run dev` in relay/');
  process.exit(1);
}
process.env.VITE_RELAY_URL = relayWs;

const server = await createServer({ root, logLevel: 'error', server: { port: 5231, strictPort: false } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await launch();
let failed = false;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  ' + detail : ''}`);
  if (!ok) failed = true;
};

async function open(name, query) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await ctx.addInitScript((n) => localStorage.setItem('helisim.settings.v1', JSON.stringify({ callsign: n, quality: 'low', aircraft: 'rifleman' })), name);
  const page = await ctx.newPage(), errors = [];
  page.on('console', (m) => m.type() === 'error' && !/favicon/.test(m.location().url) && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}?${query}&quality=low&autostart=1&aircraft=rifleman`);
  await page.waitForFunction((online) => window.__game?.ready && (!online || window.__net()?.client.status === 'online'), query.includes('online'), { timeout: 90000 });
  await page.locator('canvas#view').focus();
  return { page, errors };
}
const lines = (p) => p.page.evaluate(() => [...document.querySelectorAll('.chat-line')].map((l) => ({ kind: l.classList[1], name: l.querySelector('b')?.textContent ?? '', text: l.querySelector('span').textContent })));
const has = (p, text, timeout = 4000) => p.page.waitForFunction((t) => [...document.querySelectorAll('.chat-line span')].some((s) => s.textContent === t), text, { timeout }).then(() => true, () => false);
const typing = (p) => p.page.evaluate(() => document.activeElement?.className === 'chat-input');
const state = (p) => p.page.evaluate(() => { const g = window.__game, b = g.foot.body; return { foot: !!b, x: b?.pos.x, z: b?.pos.z, mode: g.mode, mag: g.combat.hands?.mags[g.combat.hands.i], held: g.sim.actions.held.size }; });
const say = async (p, text) => {
  await p.page.keyboard.press('Slash');
  await p.page.keyboard.type(text);
  await p.page.keyboard.press('Enter');
};

try {
  const seed = 'mp-' + Math.random().toString(36).slice(2, 8);
  const [a, b] = await Promise.all([open('Alpha', `seed=${seed}&online=1`), open('Bravo', `seed=${seed}&online=1`)]);
  await Promise.all([a, b].map((p) => p.page.waitForFunction(() => window.__net().peers.size === 1, null, { timeout: 20000 })));
  check((await state(a)).foot, 'both players are in, on foot');

  await a.page.keyboard.press('Slash');
  await a.page.waitForTimeout(200);
  check(await typing(a), '/ opens the box');
  check((await a.page.inputValue('.chat-input')) === '', 'and the / is not typed');
  const before = await state(a);
  await a.page.keyboard.type('wwww rfg c1 <b>on my way</b> /');
  await a.page.keyboard.down('KeyW');
  await a.page.waitForTimeout(500);
  await a.page.keyboard.up('KeyW');
  const after = await state(a);
  check(Math.hypot(after.x - before.x, after.z - before.z) < 0.05 && after.mag === before.mag && after.mode === 'fly' && !after.held, 'typing does not move, shoot, reload or open the menu', JSON.stringify(after));
  await a.page.screenshot({ path: join(out, 'chat-1-typing.png') });
  await a.page.keyboard.press('Backspace');
  // Return held a little too long.
  await a.page.keyboard.down('Enter');
  await a.page.keyboard.down('Enter');
  await a.page.keyboard.down('Enter');
  await a.page.keyboard.up('Enter');
  const text = 'wwww rfg c1 <b>on my way</b> /';
  check(!(await typing(a)) && (await a.page.evaluate(() => document.activeElement === document.body || document.activeElement?.tagName === 'CANVAS')), 'Return closes the box and gives the keys back');
  check(await has(b, text), 'the other player reads it, tags and all as plain text', JSON.stringify((await lines(b)).at(-1)));
  check((await lines(b)).at(-1).name === 'Alpha' && (await lines(a)).at(-1).kind === 'me', 'with the name of who said it');
  check((await state(a)).foot, 'Return did not also get in or out');

  // Side by side: a bubble over the head.
  const at = await b.page.evaluate(() => { const c = window.__game.foot.body, f = { x: c.pos.x, y: c.pos.y, z: c.pos.z, yaw: window.__game.rig.aimYaw }; return f; });
  await a.page.evaluate(({ x, y, z, yaw }) => { const p = window.__game.foot.body.pos; p.x = x - Math.sin(yaw) * -6; p.z = z + Math.cos(yaw) * -6; p.y = y + 0.2; }, at);
  await a.page.waitForTimeout(900);
  // Turn Bravo to face Alpha.
  await b.page.evaluate(() => {
    const g = window.__game, q = [...window.__net().peers.values()][0], p = g.foot.body.pos;
    let best = 9, yaw = 0;
    const d = Math.atan2(q.x - p.x, -(q.z - p.z));
    for (const y of [d, -d, d + Math.PI, -d + Math.PI]) {
      const e = Math.abs(Math.sin(y) - Math.sin(d)) + Math.abs(Math.cos(y) - Math.cos(d));
      if (e < best) { best = e; yaw = y; }
    }
    g.rig.aimYaw = yaw;
    g.rig.aimPitch = 0;
  });
  await say(a, 'behind you');
  check(await has(b, 'behind you'), 'a second message arrives');
  await b.page.waitForTimeout(400);
  const bubble = await b.page.evaluate(() => { const e = document.querySelector('.chat-bubble span')?.getBoundingClientRect(); return e && { x: e.x, y: e.y, w: e.width, shown: e.width > 0 }; });
  check(!!bubble?.shown, 'and shows in a bubble over their head', JSON.stringify(bubble));
  await b.page.screenshot({ path: join(out, 'chat-2-bubble.png') });

  // Escape: closed, nothing sent, still playing.
  await a.page.keyboard.press('Slash');
  await a.page.keyboard.type('never mind');
  await a.page.keyboard.press('Escape');
  await a.page.waitForTimeout(300);
  check(!(await typing(a)) && (await state(a)).mode === 'fly' && !(await lines(b)).some((l) => l.text === 'never mind'), 'Escape closes the box without sending or opening the menu');
  await a.page.evaluate(() => (document.querySelector('.chat-input').value = ''));

  await b.page.waitForTimeout(100);
  await say(b, '/mute alpha');
  check((await lines(b)).at(-1).kind === 'note', '/mute is answered, not sent', (await lines(b)).at(-1).text);
  await a.page.waitForTimeout(1600);
  await say(a, 'can you hear me');
  check(!(await has(b, 'can you hear me', 1200)), 'a muted player is not read');
  await say(b, '/unmute Alpha');
  await a.page.waitForTimeout(8000);
  for (let i = 0; i < 8; i++) await say(a, `m${i}`);
  await a.page.waitForTimeout(600);
  const got = (await lines(b)).filter((l) => /^m\d$/.test(l.text)).length;
  check(got >= 4 && got <= 7 && (await lines(a)).some((l) => /Too many/.test(l.text)), 'a flood stops, and says so', `${got} of 8 arrived`);

  const solo = await open('Solo', 'seed=chat-solo');
  await solo.page.keyboard.press('Slash');
  await solo.page.waitForTimeout(300);
  check(!(await typing(solo)) && /multiplayer/.test((await lines(solo)).at(-1)?.text ?? ''), 'alone, / says the chat is for multiplayer');
  await solo.page.evaluate(() => {
    const g = window.__game, q = g.squads.squads.find((s) => s.team === 0) ?? g.squads.add(0, g.foot.body.pos.x + 3, g.foot.body.pos.z - 12, 0);
    g.transport.tell({ type: 'attacking', name: 'the depot', squad: q.id });
    g.transport.tell({ type: 'captured', name: 'the depot', squad: 0 });
  });
  await solo.page.waitForTimeout(400);
  const last = (await lines(solo)).at(-1);
  check(last.kind === 'squad' && last.text === 'Attacking the depot.', 'a squad writes what it is doing; nobody speaks for a player alone', JSON.stringify(last));
  check(!(await solo.page.evaluate(() => 'radio' in window.__audio)), 'and no voice reads it out');
  await solo.page.screenshot({ path: join(out, 'chat-3-squad.png') });
  for (const p of [a, b, solo]) check(!p.errors.length, 'no errors in the console', p.errors.slice(0, 3).join(' | '));
} catch (e) {
  check(false, 'ran to the end', String(e));
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
