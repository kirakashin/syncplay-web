// E2E: two Chrome tabs (separate contexts) join the same room on the real Syncplay server
// through the local bridge, open the same local MKV and check play/seek/pause sync + tracks.
// usage: SP_PASSWORD=... node sync-test.cjs <video file> [url]
const { chromium } = require('playwright-core');

const FILE = process.argv[2];
const URL_BASE = process.argv[3] || 'http://localhost:5173/';
const ROOM = 'e2e-' + Math.random().toString(36).slice(2, 7);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function makeUser(browser, name) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 760 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') errors.push(`[${name}] ${m.type()}: ${m.text()}`.slice(0, 300));
  });
  page.on('pageerror', (e) => errors.push(`[${name}] pageerror: ${e.message}`));
  await page.goto(URL_BASE + '?room=' + ROOM);
  await page.fill('#j-name', name);
  await page.fill('#j-room', ROOM);
  await page.fill('#j-pass', process.env.SP_PASSWORD || '');
  await page.click('#join-form button[value=ok]');
  await page.waitForFunction(() => document.querySelector('#conn')?.classList.contains('conn-connected'), null, { timeout: 15000 });
  return { ctx, page, errors, name };
}

async function openFile(u) {
  await u.page.setInputFiles('#file-input', FILE);
  await u.page.waitForSelector('#tracks-dlg[open]', { timeout: 60000 });
  const tracks = await u.page.evaluate(() => window.spw.player.tracks.map((t) => `${t.kind}#${t.id} ${t.label}`));
  await u.page.click('#tracks-form button[value=ok]');
  await u.page.waitForFunction(() => window.spw.player.hasFile, null, { timeout: 60000 });
  return tracks;
}

const state = (u) =>
  u.page.evaluate(() => ({
    pos: +window.spw.player.getPosition().toFixed(2),
    paused: window.spw.player.isPaused(),
    audio: window.spw.player.selectedAudio(),
    sub: window.spw.player.selectedSubtitle(),
    info: document.querySelector('#file-info').textContent,
  }));

(async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--enable-gpu', '--ignore-gpu-blocklist'],
  });
  const results = [];
  const check = (name, ok, detail) => {
    results.push(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail ?? ''}`);
    console.log(results[results.length - 1]);
  };
  try {
    console.log('room', ROOM, 'file', FILE);
    const A = await makeUser(browser, 'alice');
    const B = await makeUser(browser, 'bob');
    check('both connected', true);

    const tracks = await openFile(A);
    console.log('tracks:\n  ' + tracks.join('\n  '));
    await openFile(B);
    await sleep(1500);
    console.log('A', await state(A));
    console.log('B', await state(B));

    // users see each other's file
    const seen = await A.page.evaluate(() => [...document.querySelectorAll('#users li:not(.other-room)')].map((l) => l.textContent));
    check('user list', seen.length === 2, JSON.stringify(seen));

    // play: alice presses play -> she becomes ready (bob isn't), bob presses play -> unpauses all
    await A.page.keyboard.press('Space');
    await sleep(800);
    await B.page.keyboard.press('Space');
    await sleep(6000);
    let a = await state(A), b = await state(B);
    console.log('after play A', a, 'B', b);
    check('both playing', !a.paused && !b.paused);
    check('position advances', a.pos > 3, `A=${a.pos}`);
    check('in sync after play', Math.abs(a.pos - b.pos) < 0.6, `diff=${(a.pos - b.pos).toFixed(2)}`);

    // seek by bob
    await B.page.evaluate(() => window.spw.client.requestSeek(300));
    await sleep(4000);
    a = await state(A); b = await state(B);
    console.log('after seek A', a, 'B', b);
    check('seek propagated', a.pos > 300 && a.pos < 310, `A=${a.pos}`);
    check('in sync after seek', Math.abs(a.pos - b.pos) < 0.6, `diff=${(a.pos - b.pos).toFixed(2)}`);

    // pause by alice
    await A.page.keyboard.press('Space');
    await sleep(2500);
    a = await state(A); b = await state(B);
    console.log('after pause A', a, 'B', b);
    check('pause propagated', a.paused && b.paused);
    check('same position on pause', Math.abs(a.pos - b.pos) < 0.3, `diff=${(a.pos - b.pos).toFixed(2)}`);

    // on-the-fly track switching on bob
    const audios = await B.page.evaluate(() => window.spw.player.tracks.filter((t) => t.kind === 'audio' && t.supported).map((t) => t.id));
    if (audios.length > 1) {
      await B.page.selectOption('#audio-sel', String(audios[1]));
      await sleep(1500);
      b = await state(B);
      check('audio switched', b.audio === audios[1], `audio=${b.audio}`);
    }
    const subs = await B.page.evaluate(() => window.spw.player.tracks.filter((t) => t.kind === 'subtitle').map((t) => t.id));
    if (subs.length) {
      await B.page.selectOption('#sub-sel', String(subs[subs.length - 1]));
      await sleep(1000);
      b = await state(B);
      check('subtitle switched', b.sub === subs[subs.length - 1], `sub=${b.sub}`);
    }

    // resume, let it play 5 more s, check drift
    await B.page.keyboard.press('Space');
    await sleep(5000);
    a = await state(A); b = await state(B);
    check('resume + sync', !a.paused && !b.paused && Math.abs(a.pos - b.pos) < 0.6, `A=${a.pos} B=${b.pos}`);

    await A.page.screenshot({ path: __dirname + '/shot-alice.png' });
    const stats = await A.page.evaluate(() => {
      const s = window.spw.player.stats();
      return { mse: s?.mse, isolated: window.crossOriginIsolated, webcodecs: 'VideoDecoder' in window };
    });
    console.log('stats', stats);
    const errs = [...A.errors, ...B.errors];
    console.log(`console errors/warnings: ${errs.length}`);
    for (const e of errs.slice(0, 25)) console.log('  ' + e);
  } catch (e) {
    console.error('TEST CRASH', e);
  } finally {
    await browser.close();
    console.log('\n' + results.join('\n'));
  }
})();
