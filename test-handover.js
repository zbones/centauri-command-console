// Self-test for the handover hand. Starts a SECOND copy of Centauri on a spare port (the real one is not touched),
// checks the page has the hand button and its code, then takes a screenshot (test-handover.png).
// It does NOT run a real handover (that would write to Sessions.md).   Run:  node test-handover.js
'use strict';
const { spawn, execFileSync } = require('child_process');
const path = require('path'), fs = require('fs');
const PORT = 4797, URL = `http://127.0.0.1:${PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = ['C:\Program Files\Google\Chrome\Application\chrome.exe', 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'].find(f => fs.existsSync(f)) || '';
(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, 'server.js')], { env: { ...process.env, CENTAURI_TEST_PORT: String(PORT), CENTAURI_CHILD: '' }, windowsHide: true });
  let ok = true;
  const check = (name, pass, extra = '') => { if (!pass) ok = false; console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
  try {
    let html = '';
    for (let i = 0; i < 80 && !html; i++) { try { html = await (await fetch(URL + '/')).text(); } catch { await sleep(250); } }
    check('page has the hand button', /id="handoverBtn"/.test(html));
    const js = await (await fetch(URL + '/app.js')).text();
    check('app.js has the handover code', /HANDOVER_MSG/.test(js) && /claude\.handover/.test(js));
    const css = await (await fetch(URL + '/style.css')).text();
    check('style has the yellow look', /\.mini\.handover\.active/.test(css));
    if (EDGE) {
      const png = path.join(__dirname, 'test-handover.png');
      try { fs.unlinkSync(png); } catch {}
      try { execFileSync(EDGE, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--screenshot=${png}`, '--window-size=1600,900',
        '--virtual-time-budget=6000', `--user-data-dir=${path.join(require('os').tmpdir(), 'centauri-handover-test')}`, URL + '/'], { timeout: 60000, stdio: 'ignore' }); } catch {}
      check('screenshot taken', fs.existsSync(png), png);
    }
  } catch (e) { check('test ran', false, e.message); }
  srv.kill(); await sleep(500);
  console.log(ok ? '\nALL PASSED' : '\nSOME FAILED'); process.exit(ok ? 0 : 1);
})();
