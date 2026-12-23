// Plays the whole flow in a real browser and exits non-zero on failure.
//   node dev/e2e.mjs                         own mock server + dev server
//   node dev/e2e.mjs --node ./p2pnode        own Go node (path to a built ./cmd/node) + dev server
//   node dev/e2e.mjs --url http://host:port  something already running
// Options: --out DIR (screenshots), --hands N, --size 1440x900, --scene 3d
import { spawn, execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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

const cleanup = [];
let url = args.url;
if (!url) {
  const tmp = mkdtempSync(join(tmpdir(), 'p2p-e2e-'));
  cleanup.push(() => rmSync(tmp, { recursive: true, force: true }));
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

const browser = await playwright.chromium.launch();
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

async function run() {
  await page.goto(`${url}/${args.scene === '3d' ? '' : '?scene=2d'}`);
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

  await page.locator('.trow', { hasText: 'Velvet' }).getByRole('button', { name: 'Join' }).click();
  await page.getByRole('dialog').waitFor();
  await page.locator('.seat-map button:not(.taken)').first().click();
  await page.waitForTimeout(400);
  await shot('03-buyin');
  await btn('Sit down').click();
  await page.locator('.me-stack').waitFor({ timeout: 15_000 });
  check(amount(await page.locator('.me-stack').textContent()) > 0, 'seated with chips');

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
  if (problems.length) throw new Error(problems.join('\n'));
}

let code = 0;
try { await run(); step('PASS'); } catch (e) { code = 1; console.error('FAIL', e.message, '\n', problems.join('\n')); await shot('99-failure').catch(() => undefined); }
for (const f of cleanup) await Promise.resolve(f()).catch?.(() => undefined);
process.exit(code);
