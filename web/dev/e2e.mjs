// Plays the whole flow in a real browser and exits non-zero on failure.
//   node dev/e2e.mjs                         own mock server + dev server
//   node dev/e2e.mjs --node ./p2pnode        own Go node (path to a built ./cmd/node) + dev server
//   node dev/e2e.mjs --url http://host:port  something already running
// Options: --out DIR (screenshots), --hands N, --size 1440x900, --scene 3d
import { spawn, execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map((a) => { const [k, ...v] = a.trim().split(' '); return [k, v.join(' ') || true]; }));
const web = resolve(import.meta.dirname, '..');
const out = args.out ? resolve(args.out) : null;
const [width, height] = (args.size ?? '1440x900').split('x').map(Number);
const wantHands = Number(args.hands ?? 3);
if (out) mkdirSync(out, { recursive: true });

let playwright;
for (const root of [web, execSync('npm root -g').toString().trim()]) { try { playwright = createRequire(join(root, 'x.js'))('playwright'); break; } catch { /* next */ } }
if (!playwright) { console.error('playwright is not installed'); process.exit(2); }

const cleanup = []; let ownerCodeFile = null;
let url = args.url;
if (!url) {
  const tmp = mkdtempSync(join(tmpdir(), 'p2p-e2e-'));
  cleanup.push(() => rmSync(tmp, { recursive: true, force: true }));
  if (args.node) ownerCodeFile = join(tmp, 'chain/owner.code');
  const port = 18650 + Math.floor(Math.random() * 200);
  const child = args.node
    ? spawn(resolve(args.node), ['-http', `127.0.0.1:${port}`, '-data', join(tmp, 'chain'), '-bots', '6', '-tx-rate', '100'], { stdio: 'ignore' })
    : spawn(process.execPath, [join(web, 'dev/mock/server.mjs'), String(port)], { stdio: ['ignore', 'ignore', 'inherit'] });
  cleanup.push(() => child.kill());
  for (let i = 0; ; i++) { try { await fetch(`http://127.0.0.1:${port}/api/status`); break; } catch (e) { if (i > 50) throw e; await new Promise((r) => setTimeout(r, 100)); } }
  process.env.P2P_NODE = `127.0.0.1:${port}`;
  process.env.P2P_VITE_CACHE ??= join(tmp, 'vite');
  const vite = await import('vite');
  const server = await vite.createServer({ root: web, logLevel: 'error', server: { host: '127.0.0.1', port: port + 1000, hmr: false } });
  await server.listen();
  cleanup.unshift(() => server.close());
  url = server.resolvedUrls.local[0];
}
url = url.replace(/\/$/, '');

const browser = await playwright.chromium.launch({ channel: process.env.P2P_BROWSER || undefined }); // P2P_BROWSER=chrome uses the installed Chrome
cleanup.unshift(() => browser.close());
const context = await browser.newContext({ viewport: { width, height }, permissions: ['clipboard-read', 'clipboard-write'] });
const page = await context.newPage();
const problems = [];
let offline = false;
page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !offline && !/status of 40\d|WebSocket/.test(m.text())) problems.push(`console: ${m.text()}`); });

let cut = false; const links = new Set();
await page.routeWebSocket(/\/ws$/, (ws) => { if (cut) { ws.close(); return; } ws.connectToServer(); links.add(ws); });

const t0 = Date.now();
const step = (s) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s  ${s}`);
const shot = async (name) => { if (out) await page.screenshot({ path: join(out, `${name}.png`) }); };
const check = (ok, what) => { if (!ok) throw new Error(what); step(`ok  ${what}`); };
const btn = (name, root = page) => root.getByRole('button', { name, exact: false });
const amount = (s) => Number(String(s).replace(/[^\d.]/g, ''));
const name = `Tess_${Math.random().toString(36).slice(2, 7)}`;
const password = 'correct horse battery';

// On an own Go node the game has no owner yet: someone signs up too early, then the owner arrives.
async function ownerSetup() {
  const open = async () => { const p = await (await browser.newContext({ viewport: { width, height } })).newPage(); p.on('pageerror', (e) => problems.push(`owner page error: ${e.message}`)); await p.goto(`${url}/?scene=2d`); await p.getByLabel('Player name').waitFor({ timeout: 60_000 }); return p; };
  const [early, own] = await Promise.all([open(), open()]);
  const fill = async (p, who) => { await p.getByLabel('Player name').fill(who); await p.getByLabel('Password', { exact: true }).fill(password); };
  const wallet = (p, re) => p.waitForFunction((r) => new RegExp(r).test(document.querySelector('.acct b')?.textContent ?? ''), re, { timeout: 20_000 });
  await fill(early, 'Early_Bird'); await btn('Create account', early).click();
  await early.locator('.toast', { hasText: 'has not opened the game' }).waitFor({ timeout: 15_000 });
  check((await (await fetch(`${url}/api/tables`)).json()).tables.every((t) => t.seated === 0), 'no chips and no bots before there is an owner');
  await fill(own, 'The_Owner');
  await own.getByLabel('Email').fill('Sandisamp@gmail.com');
  await own.getByLabel('Owner setup code').fill('AAAAA-AAAAA-AAAAA-AAAAA'); await btn('Create account', own).click();
  await own.getByText('do not match').waitFor();
  await own.getByLabel('Owner setup code').fill(readFileSync(ownerCodeFile, 'utf8').trim());
  if (out) await own.screenshot({ path: join(out, '00-owner-signup.png') });
  await btn('Create account', own).click();
  await wallet(own, '^8[45],\\d{3},\\d{3}'); // 90M less 10 bots with 500K each
  check(true, 'the owner signed up with email and code and holds the pool');
  await wallet(early, '^10,000$');
  check(true, 'the early player got starting chips from the owner without doing anything');
  await btn('Account, balance', own).click();
  const row = own.locator('.people li', { hasText: 'Early_Bird' }); await row.waitFor({ timeout: 10_000 });
  await row.getByRole('button', { name: 'Give' }).click();
  await own.getByRole('dialog').getByLabel('Amount').fill('1234567'); await btn('Continue', own).click();
  await own.getByRole('dialog').getByRole('button', { name: 'Send' }).click();
  await wallet(early, '^1,244,567$');
  if (out) await own.screenshot({ path: join(out, '00-owner-account.png') });
  check(true, 'the owner gave a player 1,234,567');
  const rich = (await (await fetch(`${url}/api/richlist`)).json()).accounts;
  check(rich.filter((a) => a.isBot).length === 10, '10 bots were funded');
  const late = await open(); await late.getByLabel('Email').fill('sandisamp@gmail.com'); await late.getByText('already exists').waitFor();
  check(true, 'nobody can become a second owner');
  for (const p of [early, own, late]) await p.context().close();
}

async function run() {
  if (ownerCodeFile) await ownerSetup();
  await page.goto(`${url}/?scene=${args.scene === '3d' ? '3d' : '2d'}`);
  await page.getByLabel('Player name').waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1000);
  await shot('01-welcome');
  await page.getByLabel('Player name').fill(name);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await btn('Create account').click();
  await page.getByRole('heading', { name: 'Tables' }).waitFor();
  await page.waitForFunction(() => /10,000/.test(document.querySelector('.acct b')?.textContent ?? ''), null, { timeout: 20_000 });
  await page.waitForFunction((n) => document.querySelector('.acct-who')?.textContent === n, name);
  await page.waitForFunction(() => !document.querySelector('.setup'));
  check(true, 'account created, faucet paid, name set');
  await page.waitForTimeout(600);
  await shot('02-lobby');

  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  check(!/p2pchip\.tab/.test(stored) && /"ct/.test(stored.replaceAll('\\', '')), 'only an encrypted key is stored');

  await page.locator('.trow', { hasText: 'Velvet' }).locator('.watch').click();
  await page.locator('.table-title', { hasText: 'Velvet' }).waitFor();
  await page.waitForTimeout(1500); await shot('02b-watching');
  check(await page.locator('.me-stack').count() === 0 && await page.locator('.view-switch').isVisible(), 'watching a table without a seat');
  if (args.toggle !== 'off') {
    await page.locator('.view-switch').click(); // 3D and back while a game is running; back again before 3D has loaded
    await page.locator('.view-switch', { hasText: 'Loading 3D' }).waitFor({ timeout: 5000 });
    await page.locator('.view-switch').click();
    await page.locator('.view-switch', { hasText: '3D table' }).waitFor({ timeout: 10_000 });
    check(await page.locator('.stage canvas').count() === 1, 'changing back to 2D while 3D is loading');
    await page.locator('.view-switch').click();
    await page.locator('.view-switch', { hasText: '2D table' }).waitFor({ timeout: 90_000 }); await page.waitForTimeout(1500); await shot('02c-3d');
    await page.locator('.view-switch').click();
    await page.locator('.view-switch', { hasText: '3D table' }).waitFor({ timeout: 20_000 }); await page.waitForTimeout(800); await shot('02d-2d-again');
    check(await page.locator('.stage canvas').count() === 1, 'switched to 3D and back to 2D in the middle of a game');
  }
  await btn('Back to the lobby').click();
  await page.locator('.trow', { hasText: 'Velvet' }).getByRole('button', { name: 'Join' }).click();
  await page.getByRole('dialog').waitFor();
  await page.locator('.seat-map button:not(.taken)').first().click();
  await page.waitForTimeout(400);
  await shot('03-buyin');
  await btn('Sit down').click();
  await page.locator('.me-stack').waitFor({ timeout: 15_000 });
  check(amount(await page.locator('.me-stack').textContent()) > 0, 'seated with chips');

  await btn('Help and odds').click();
  await page.locator('.ranks li').nth(9).waitFor();
  await page.locator('.odds-stats').waitFor({ timeout: 60_000 }); await page.waitForTimeout(400); await shot('03b-help');
  const odds = (await page.locator('.odds-stats dd').allTextContents()).map(amount);
  check(Math.abs(odds.reduce((a, b) => a + b, 0) - 100) <= 2, `help shows hand ranks and my chances: ${odds.join(' / ')}`);
  await btn('Close').click();

  let played = 0, turns = 0, verified = false, lastBanner = '', raised = false, shotTurn = false, shotWait = false;
  const end = Date.now() + 40_000 + wantHands * 45_000;
  while (played < wantHands && Date.now() < end) {
    const s = await page.evaluate(() => ({
      turn: !!document.querySelector('.dock.turn .c-fold:not(:disabled)'), label: document.querySelector('.me-hand:not(.dimmer)')?.textContent ?? '',
      call: document.querySelector('.c-call')?.textContent ?? '', banner: document.querySelector('.banner-main')?.textContent ?? '', verified: !!document.querySelector('.fair.verified'), pre: !!document.querySelector('.pre'),
    }));
    verified ||= s.verified;
    if (s.banner && s.banner !== lastBanner) { played++; step(`hand over: ${s.banner}`); await page.waitForTimeout(350); await shot(`07-result-${played}`); }
    lastBanner = s.banner;
    if (s.pre && !s.turn && !shotWait) { shotWait = true; await shot('05-waiting'); }
    if (s.turn) {
      if (!shotTurn) { shotTurn = true; await page.waitForTimeout(500); await shot('04-my-turn'); }
      const decision = await page.locator('.dock.turn .c-fold').elementHandle({ timeout: 1000 }).catch(() => null);
      if (!decision) continue;
      await page.waitForTimeout(260); // keys are ignored for the first moment of a turn
      const cost = amount(s.call.match(/[\d,.]+/)?.[0] ?? 0);
      if (!raised && await page.locator('.c-raise').count()) {
        raised = true;
        await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
        await page.waitForTimeout(250); await shot('06-raise');
        await page.keyboard.press('Enter');
      } else if (cost > 400) await page.keyboard.press('f');
      else if (turns % 2) await page.keyboard.press('c'); else await page.locator('.c-call').click({ timeout: 2000 }).catch(() => undefined);
      turns++;
      await page.waitForFunction((el) => !el.isConnected || el.disabled, decision, { timeout: 8000 });
      continue;
    }
    await page.waitForTimeout(120);
  }
  check(played >= wantHands, `${played} hands finished`);
  check(turns > 0, `${turns} decisions made`);
  check(verified, 'hole cards matched their on-chain commitments');

  await btn('Fair dealing').click(); await page.waitForTimeout(450); await shot('08-fairness');
  await btn('Hand history').click(); await page.waitForTimeout(450); await shot('09-history');
  check(await page.locator('.hand .strong').count() > 0, 'history names a winner');
  await btn('The chain').click(); await page.locator('.blocks li').first().waitFor(); await page.waitForTimeout(700); await shot('10-chain');
  check(await page.locator('.blocks p').count() > 0, 'explorer lists transactions');
  await btn('Close').click();

  // Losing the connection and coming back.
  offline = true; cut = true;
  for (const ws of links) await ws.close().catch(() => undefined);
  await page.getByText('Reconnecting').waitFor({ timeout: 5000 }); await page.waitForTimeout(400); await shot('11-reconnecting');
  cut = false;
  await page.getByText('Reconnecting').waitFor({ state: 'detached', timeout: 25_000 }); offline = false;
  await btn('The chain').click();
  const height = () => page.locator('.stats dd').first().textContent();
  const before = await height();
  await page.waitForFunction((h) => document.querySelector('.stats dd')?.textContent !== h, before, { timeout: 15_000 });
  await btn('Close').click();
  check(await page.locator('.me-stack').count() === 1, 'reconnected and blocks keep arriving');

  await btn('Stand up').click();
  await page.locator('.toast', { hasText: 'You gave up your seat' }).waitFor({ timeout: 90_000 });
  check(await page.locator('.me-stack').count() === 0 && await page.locator('.table-title').count() === 1, 'standing up frees the seat and keeps me watching');
  await shot('11a-stood-up');
  await page.locator('.dock .btn', { hasText: /seat|sit|join/i }).first().click();
  await btn('Sit down').click(); await page.locator('.me-stack').waitFor({ timeout: 15_000 });

  await btn('Leave table').click(); await page.waitForTimeout(350); await shot('11b-leave');
  await page.getByRole('dialog').getByRole('button', { name: 'Leave table' }).click();
  await page.getByRole('heading', { name: 'Tables' }).waitFor({ timeout: 90_000 });
  check(true, 'left the table');

  await btn('Account, balance').click();
  await btn('Send').click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Player name or address').fill(`p2p${'0'.repeat(48)}`);
  await dlg.getByLabel('Amount').fill('12.5');
  await btn('Continue').click();
  await dlg.getByText('checksum').waitFor();
  check(true, 'a mistyped address is refused');
  const other = await page.evaluate(async () => { const r = await (await fetch('/api/richlist')).json(); const me = document.querySelector('.addr code').textContent; return r.accounts.find((a) => a.name && a.address !== me); });
  await dlg.getByLabel('Player name or address').fill(other.name);
  await btn('Continue').click();
  await page.getByRole('heading', { name: 'Confirm transfer' }).waitFor(); await page.waitForTimeout(300); await shot('12-transfer');
  await dlg.getByRole('button', { name: 'Send' }).click();
  await page.locator('.toast.good', { hasText: 'Sent 12.5' }).waitFor({ timeout: 15_000 });
  check(true, `transfer to ${other.name} confirmed`);

  await btn('Save recovery key').click();
  await dlg.getByLabel('Password', { exact: true }).fill('nope nope'); await btn('Show key').click();
  await dlg.getByText('does not open').waitFor();
  await dlg.getByLabel('Password', { exact: true }).fill(password); await btn('Show key').click();
  await page.locator('.key-grid').waitFor();
  await page.waitForTimeout(300); await shot('13-recovery');
  const key = (await page.locator('.key-grid span').allTextContents()).join('');
  check(key.length === 72, 'recovery key shown after the password');
  await btn('I have saved it').click();
  const address = await page.locator('.addr code').textContent();
  await shot('14-account');

  await page.reload();
  await page.getByLabel('Password', { exact: true }).waitFor({ timeout: 60_000 }); await page.waitForTimeout(1000); await shot('15-unlock');
  await page.getByLabel('Password', { exact: true }).fill(password); await btn('Unlock').click();
  await page.getByRole('heading', { name: 'Tables' }).waitFor();
  check(true, 'unlocked after a reload');
  await btn('Settings').click(); await page.waitForTimeout(400); await shot('16-settings');
  await btn('Lock account').click();
  await btn('Use a different account').click(); await page.getByRole('checkbox', { name: 'recovery key' }).check(); await btn('Remove account').click();
  await btn('I have a recovery key').click();
  await page.getByLabel('Recovery key').fill(key.slice(0, 71) + (key[71] === '0' ? '1' : '0'));
  await page.getByText('typo').waitFor();
  await page.getByLabel('Recovery key').fill(key); await page.getByLabel('New password').fill('another password');
  await btn('Import account').click();
  await page.getByRole('heading', { name: 'Tables' }).waitFor();
  await page.waitForFunction((n) => document.querySelector('.acct-who')?.textContent === n, name);
  await btn('Account, balance').click();
  check(await page.locator('.addr code').textContent() === address, 'the recovery key restores the same account and name');
  await btn('Close').click();

  await btn('Open a table').click(); await page.getByLabel('Table name').fill('Side Room'); await page.waitForTimeout(300); await shot('17-create-table');
  await dlg.getByRole('button', { name: 'Open table' }).click();
  await page.locator('.table-title', { hasText: 'Side Room' }).waitFor({ timeout: 15_000 });
  await page.locator('.sit').first().waitFor(); await page.waitForTimeout(600); await shot('18-empty-table');
  check(true, 'opened a new table');
  await btn('Back to the lobby').click();
  await page.getByRole('heading', { name: 'Tables' }).waitFor();

  await btn('Open a table').click(); await page.getByLabel('Table name').fill('Back Room');
  await dlg.locator('.toggle', { hasText: 'Private room' }).click();
  await dlg.getByLabel('Room password').fill('short'); await dlg.getByText('At least 8').waitFor();
  check(await btn('Open room', dlg).isDisabled(), 'short room passwords are refused');
  await dlg.getByLabel('Room password').fill('friday & friends'); await page.waitForTimeout(300); await shot('19-create-private');
  await btn('Open room', dlg).click();
  await page.getByRole('heading', { name: 'Invite players' }).waitFor({ timeout: 20_000 }); await page.waitForTimeout(400); await shot('20-invite');
  const link = await dlg.locator('.share code').first().textContent();
  await btn('Done', dlg).click();
  await page.locator('.sit').first().click(); await btn('Sit down').click();
  await page.locator('.me-stack').waitFor({ timeout: 15_000 });
  check(true, 'opened a private room and sat down');

  // A guest on a phone: first without the password, then with the link.
  const guestCtx = await browser.newContext({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true }); const guest = await guestCtx.newPage();
  guest.on('pageerror', (e) => problems.push(`guest page error: ${e.message}`));
  const posted = []; guest.on('request', (r) => posted.push(r.url() + (r.postData() ?? '')));
  guest.on('websocket', (ws) => ws.on('framesent', (f) => posted.push(String(f.payload))));
  await guest.goto(`${url}/?scene=2d`);
  await guest.getByLabel('Player name').fill(`Gus_${Math.random().toString(36).slice(2, 7)}`); await guest.getByLabel('Password', { exact: true }).fill(password);
  await btn('Create account', guest).click();
  await guest.waitForFunction(() => /10,000/.test(document.querySelector('.acct b')?.textContent ?? ''), null, { timeout: 20_000 });
  const gdlg = guest.getByRole('dialog');
  await guest.locator('.trow', { hasText: 'Back Room' }).locator('.watch').click();
  await gdlg.getByLabel('Room password').fill('friday and friends'); await btn('Enter', gdlg).click();
  await gdlg.getByText('not right').waitFor({ timeout: 10_000 });
  if (out) await guest.screenshot({ path: join(out, '21-wrong-password.png') });
  check(await guest.locator('.table-title').count() === 0, 'a wrong room password is refused');
  await btn('Close', gdlg).click();
  await guest.evaluate((h) => { location.hash = h; }, new URL(link).hash);
  await guest.locator('.table-title', { hasText: 'Back Room' }).waitFor({ timeout: 15_000 });
  check(!guest.url().includes('key='), 'the invitation link opens the room and leaves the address bar');
  await guest.locator('.sit').first().click(); await btn('Sit down', guest).click();
  await guest.locator('.me-stack').waitFor({ timeout: 15_000 });
  await Promise.all([page, guest].map((p) => p.locator('.me-hand:not(.dimmer), .dock.turn').first().waitFor({ timeout: 30_000 })));
  await shot('22-private-game');
  check(!posted.some((x) => /friday/i.test(decodeURIComponent(x.replaceAll('%', '%25'))) || x.includes('friday')), 'two people play in the private room; the password was never sent');
  for (const [w, h] of [[390, 664], [750, 342], [390, 664]]) { // turn the phone in the middle of the hand
    await guest.setViewportSize({ width: w, height: h }); await guest.waitForTimeout(500);
    if (out) await guest.screenshot({ path: join(out, `23-phone-${w}.png`) });
    const cut = await guest.evaluate(() => [...document.querySelectorAll('.topbar button, .dock, .dock button, .plate, .pot')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.left < 0 || r.top < 0 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1); }).map((e) => e.className));
    check(cut.length === 0, `phone at ${w}x${h}: everything is on the screen ${cut}`);
  }
  if (args.node) { // the private game has its own complete history; the mock keeps none
    for (let i = 0; i < 40 && !(await page.locator('.dock.turn .c-fold:not(:disabled)').count()) && !(await guest.locator('.dock.turn .c-fold:not(:disabled)').count()); i++) await page.waitForTimeout(500);
    await page.waitForTimeout(400);
    const host = await page.locator('.dock.turn .c-fold').count() > 0;
    await (host ? page.locator('.dock.turn .c-fold').click() : guest.locator('.dock.turn .c-fold').tap());
    await page.locator('.topbar').getByRole('button', { name: 'Hand history' }).click();
    await page.locator('.hand p', { hasText: 'folds' }).first().waitFor({ timeout: 15_000 });
    await page.locator('.hand p', { hasText: 'Result:' }).first().waitFor({ timeout: 15_000 });
    const text = await page.locator('.hands').textContent();
    check(/opened the room/.test(text) && (text.match(/sits down/g) ?? []).length === 2 && /small blind/.test(text) && !/Doc_|Marlowe|Vesper/.test(text), 'the private game has its own full history');
    await page.waitForTimeout(300); await shot('24-room-history');
    const [file] = await Promise.all([page.waitForEvent('download'), btn('Save as text').click()]);
    check(/Hand 1\n.*Dealt in/s.test(readFileSync(await file.path(), 'utf8')), 'the history can be saved as a text file');
    await btn('All private games').click(); await page.locator('.games li', { hasText: 'Back Room' }).waitFor(); await shot('25-private-games');
    check(await page.locator('.games li').count() === 1, 'only private games are listed');
    await btn('Close').click();
  }
  await btn('Menu', guest).tap(); await btn('Stand up', guest).tap();
  await guestCtx.close();
  if (problems.length) throw new Error(problems.join('\n'));
}

let code = 0;
try { await run(); step('PASS'); } catch (e) { code = 1; console.error('FAIL', e.message, '\n', problems.join('\n')); await shot('99-failure').catch(() => undefined); }
for (const f of cleanup) await Promise.resolve(f()).catch?.(() => undefined);
process.exit(code);
