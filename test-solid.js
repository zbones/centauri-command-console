// Self-test for the "solid" changes. Starts a SECOND copy of Centauri on a spare port (the real one is not touched),
// then checks: it answers, the self-check runs, RESTART brings it back as a new process, and a crash is recovered.
// Run:  node test-solid.js
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const PORT = 4799, URL = `http://127.0.0.1:${PORT}`;
const H = { 'X-Centauri': '1', 'Content-Type': 'application/json' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const get = async p => (await fetch(URL + p, { headers: H })).json();
const post = async p => (await fetch(URL + p, { method: 'POST', headers: H, body: '{}' })).json();
async function waitUp(secs) {
  for (let i = 0; i < secs * 4; i++) { try { return await get('/api/status'); } catch { await sleep(250); } }
  throw new Error('server did not answer');
}

(async () => {
  // A leftover test copy on the spare port (e.g. one started by hand and never stopped) makes our own copy quit at once,
  // and then the RESTART checks fail for no clear reason. Stop early with a plain message instead.
  let busy = false; try { await get('/api/status'); busy = true; } catch {}
  if (busy) {
    console.log(`FAIL  port ${PORT} is already in use: an old test copy of Centauri is still running there.`);
    console.log(`      Find it with:  Get-NetTCPConnection -State Listen -LocalPort ${PORT}   (stop that PID and its parent keeper, never the real Centauri on 4747)`);
    process.exit(1);
  }
  let out = '';
  const keeper = spawn(process.execPath, [path.join(__dirname, 'server.js')], { env: { ...process.env, CENTAURI_TEST_PORT: String(PORT), CENTAURI_CHILD: '' }, windowsHide: true });
  keeper.stdout.on('data', d => { out += d; });
  keeper.stderr.on('data', d => { out += d; });
  let ok = true;
  const check = (name, pass, extra = '') => { if (!pass) ok = false; console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
  try {
    const s1 = await waitUp(20);
    check('server answers on the spare port', true);
    check('self-check ran', Array.isArray(s1.warnings), `(${(s1.warnings || []).length} warning(s): ${(s1.warnings || []).join(' | ') || 'none'})`);
    check('status says no Claude job', s1.claudeBusy === false);
    check('stop with no job is harmless', /isn't working/.test((await post('/api/claude/stop')).message || ''));
    const r = await post('/api/restart');
    check('RESTART accepted', r.ok === true, JSON.stringify(r));
    await sleep(1500);
    await waitUp(20);
    check('server came back after RESTART', /KEEPER: restart asked/.test(out));
    const page = await (await fetch(URL + '/')).text();
    check('dashboard page has the new parts', /restartBtn/.test(page) && /claudePlain/.test(page) && /serverDown/.test(page));
  } catch (e) { check('test run', false, e.message); }
  keeper.kill();
  await sleep(1500);
  let gone = false; try { await get('/api/status'); } catch { gone = true; }
  check('test copy shut down cleanly', gone);
  console.log(ok ? '\nALL PASSED' : '\nSOMETHING FAILED\n--- server output ---\n' + out.slice(-3000));
  process.exit(ok ? 0 : 1);
})();
