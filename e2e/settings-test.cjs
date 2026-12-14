// First-join dialog, rename, room change, and auto-reconnect when the bridge goes away and comes back.
// Runs its own local bridge (needs the web dev server on localhost:5173) so real users on prod are never kicked:
//   SYNCPLAY_HOST=<syncplay server> SP_PASSWORD=... node settings-test.cjs
const { chromium } = require('playwright-core');
const URL = process.env.URL || 'http://localhost:5173/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { spawn } = require('child_process');
let bridge = null;
const startBridge = () => {
  bridge = spawn(process.execPath, [__dirname + '/../bridge/server.js'], { env: { ...process.env, SYNCPLAY_HOST: process.env.SYNCPLAY_HOST || '127.0.0.1' }, stdio: 'ignore' });
};
startBridge();
const sp = (a) => {
  if (a.startsWith('off')) { bridge.kill(); return 'local bridge stopped'; }
  if (!bridge || bridge.killed) startBridge();
  return 'local bridge started';
};
(async () => {
  const b = await chromium.launch({ channel: 'chrome', headless: true });
  const p = await (await b.newContext()).newPage();
  const ok = (n, c, d = '') => console.log(`${c ? 'PASS' : 'FAIL'} ${n} ${d}`);
  try {
    await p.goto(URL);
    await p.waitForSelector('#join-dlg[open]');
    ok('first visit: room empty', (await p.inputValue('#j-room')) === '', `"${await p.inputValue('#j-room')}"`);
    await p.fill('#j-name', 'carol'); await p.fill('#j-room', 'e2e-settings'); await p.fill('#j-pass', process.env.SP_PASSWORD || '');
    await p.click('#j-ok');
    await p.waitForFunction(() => document.querySelector('#conn').classList.contains('conn-connected'));
    ok('joined', true);
    await p.click('#me');
    ok('edit dialog title', (await p.textContent('#j-title')) === 'Имя и комната');
    await p.fill('#j-name', 'carol2'); await p.click('#j-ok');
    await p.waitForFunction(() => document.querySelector('#me-name').textContent === 'carol2' && document.querySelector('#conn').classList.contains('conn-connected'));
    let users = [];
    for (let i = 0; i < 20; i++) {
      await sleep(500);
      users = await p.evaluate(() => [...window.spw.client.users.keys()]);
      if (!users.includes('carol')) { console.log(`  old name gone after ${(i + 1) * 0.5}s`); break; }
    }
    ok('renamed', users.includes('carol2') && !users.includes('carol'), JSON.stringify(users));
    await p.click('#room-btn'); await p.fill('#j-room', 'e2e-settings-2'); await p.click('#j-ok');
    await p.waitForFunction(() => document.querySelector('#room-name').textContent === 'e2e-settings-2');
    ok('room changed', true, new globalThis.URL(p.url()).search);
    console.log(sp('off web'));
    await sleep(15000);
    const st = await p.evaluate(() => ({ conn: document.querySelector('#conn').className, n: [...document.querySelectorAll('#messages .m-error')].filter(e => e.textContent.includes('Отключено')).length, last: [...document.querySelectorAll('#messages .m-error')].pop()?.textContent }));
    ok('disconnected, one notice', st.conn.includes('disconnected') && st.n === 1, JSON.stringify(st));
    console.log(sp('on web'));
    await p.waitForFunction(() => document.querySelector('#conn').classList.contains('conn-connected'), null, { timeout: 20000 });
    ok('auto reconnected after sp on', true);
    ok('same room after reconnect', (await p.textContent('#room-name')) === 'e2e-settings-2');
  } catch (e) { console.log('FAIL crash', e.message); sp('on'); }
  await b.close();
  if (bridge) bridge.kill();
})();
