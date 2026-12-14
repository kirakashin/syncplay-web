// open video (+ optional external sub chosen together), start with subs OFF, then enable subs on the fly
const { chromium } = require('playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const [video, sub] = process.argv.slice(2);
  const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const p = await (await b.newContext({ viewport: { width: 1280, height: 760 } })).newPage();
  const errs = []; p.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });
  await p.goto('' + (process.env.URL || 'http://localhost:5173/') + ''); await sleep(1500); await p.goto('' + (process.env.URL || 'http://localhost:5173/') + ''); await p.waitForLoadState('networkidle');
  await p.evaluate(() => { localStorage.setItem('spw.subLang', 'off'); document.querySelector('#join-dlg').close(); });
  await p.setInputFiles('#file-input', sub ? [video, sub] : [video]);
  await p.waitForSelector('#tracks-dlg[open]', { timeout: 60000 });
  console.log('dialog subs:', await p.evaluate(() => [...document.querySelectorAll('#t-subs label')].map(l => (l.querySelector('input').checked ? '[x] ' : '[ ] ') + l.textContent).join(' | ')));
  if (sub && process.env.SUBOFF) await p.check('#t-subs input[value="-2"]');
  await p.click('#tracks-form button[value=ok]');
  await p.waitForFunction(() => window.spw.player.hasFile, null, { timeout: 60000 });
  await p.evaluate(() => window.spw.player.setPaused(false));
  await sleep(1500);
  console.log('start sub:', await p.evaluate(() => window.spw.player.selectedSubtitle()));
  const target = await p.evaluate(() => { const t = window.spw.player.tracks.filter(t => t.kind === 'subtitle'); return t[t.length - 1].id; });
  await p.selectOption('#sub-sel', String(target));
  await p.evaluate(() => window.spw.player.seek(600));
  await sleep(4000);
  console.log('after enable sub:', await p.evaluate(() => window.spw.player.selectedSubtitle()), 'target', target);
  await p.screenshot({ path: __dirname + '/shot-subs.png' });
  console.log('errors:', errs);
  await b.close();
})();
