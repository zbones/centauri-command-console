// Self-test for SILENCE. Starts a second copy of Centauri on a spare port (the real one is not touched).
// Run:  node test-silence.js   (puts SILENCE back the way it was afterwards)
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const PORT = 4797, URL = `http://127.0.0.1:${PORT}`;
const H = { 'X-Centauri': '1', 'Content-Type': 'application/json' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const get = async p => (await fetch(URL + p, { headers: H })).json();
const post = async (p, b) => (await fetch(URL + p, { method: 'POST', headers: H, body: JSON.stringify(b) })).json();

(async () => {
  const keeper = spawn(process.execPath, [path.join(__dirname, 'server.js')], { env: { ...process.env, CENTAURI_TEST_PORT: String(PORT), CENTAURI_CHILD: '' }, windowsHide: true });
  let ok = true, before = false;
  const check = (name, pass, extra = '') => { if (!pass) ok = false; console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
  try {
    for (let i = 0; i < 80; i++) { try { before = (await get('/api/silence')).silenced; break; } catch { await sleep(250); } }
    check('SILENCE switches on', (await post('/api/silence', { on: true })).silenced === true);
    check('status shows it', (await get('/api/status')).silenced === true);
    check('no voice while silenced', (await post('/api/tts', { text: 'hello' })).silenced === true);
    check('SILENCE switches off', (await post('/api/silence', { on: false })).silenced === false);
    const page = await (await fetch(URL + '/')).text(), phone = await (await fetch(URL + '/phone.html')).text();
    check('button on the laptop page and the phone page', /silenceBtn/.test(page) && /id="silence"/.test(phone));
    await post('/api/silence', { on: before });
  } catch (e) { check('test run', false, e.message); }
  keeper.kill();
  await sleep(1500);
  console.log(ok ? '\nALL PASSED' : '\nSOMETHING FAILED');
  process.exit(ok ? 0 : 1);
})();
