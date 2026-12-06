// Self-test for mid-job notes + Claude's question pop-up. Starts a SECOND copy of Centauri on a spare port
// (the real one is not touched) and runs two tiny real Claude jobs on Haiku (TALK mode, no file changes).
// Run:  node test-notes.js
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const PORT = 4798, URL = `http://127.0.0.1:${PORT}`;
const H = { 'X-Centauri': '1', 'Content-Type': 'application/json' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const get = async p => (await fetch(URL + p, { headers: H })).json();
const post = async (p, b = {}) => (await fetch(URL + p, { method: 'POST', headers: H, body: JSON.stringify(b) })).json();
async function waitUp(secs) {
  for (let i = 0; i < secs * 4; i++) { try { return await get('/api/status'); } catch { await sleep(250); } }
  throw new Error('server did not answer');
}
// Runs one Claude job through the streaming route; onStatus sees each status line.
async function job(message, onStatus = () => {}, mode = 'talk') {
  const r = await fetch(URL + '/api/claude-stream', { method: 'POST', headers: H, body: JSON.stringify({ message, mode, model: 'claude-haiku-5-5' }) });
  const reader = r.body.getReader(), dec = new TextDecoder();
  let buf = '', res = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let j; try { j = JSON.parse(line); } catch { continue; }
      if (j.status) onStatus(j.status.text);
      if (j.done) res = j;
      if (j.error) throw new Error(j.error);
    }
  }
  return res;
}

(async () => {
  const keeper = spawn(process.execPath, [path.join(__dirname, 'server.js')], { env: { ...process.env, CENTAURI_TEST_PORT: String(PORT), CENTAURI_CHILD: '' }, windowsHide: true });
  let ok = true;
  const check = (name, pass, extra = '') => { if (!pass) ok = false; console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
  try {
    await waitUp(20);
    check('note with no job is sent as a normal message later', (await post('/api/claude/note', { text: 'hi' })).queued === false);

    // 1) Question pop-up, in both switch positions: Claude asks, we answer through the same route the dashboard uses.
    for (const [mode, pick] of [['talk', 'Blue'], ['build', 'Red']]) {
      let asked = null, finished = false;
      const answerer = (async () => {
        for (let i = 0; i < 240 && !asked && !finished; i++) {
          const list = await get('/api/asks').catch(() => []);
          const q = list.find(a => a.kind === 'question');
          if (q) { asked = q; await post('/api/asks/answer', { id: q.id, choice: 'answer', text: pick }); }
          else await sleep(500);
        }
      })();
      const r1 = await job('This is a test of the Centauri question pop-up. Call the mcp__centauri__question tool once, asking "Which color?" with options ["Red", "Blue"]. Then reply with only the color I picked, in capitals.', undefined, mode);
      finished = true; await answerer;
      check(`${mode.toUpperCase()}: Claude showed a question pop-up`, !!asked, asked ? `"${asked.detail}" options: ${asked.options.join(', ')}` : '');
      check(`${mode.toUpperCase()}: Claude got the answer`, new RegExp(pick.toUpperCase()).test(r1 && r1.text || ''), JSON.stringify((r1 && r1.text || '').slice(0, 120)));
    }

    // 2) Mid-job note: sent right after Claude starts; it should arrive after one of its steps.
    let sent = false, got = false;
    const r2 = await job('This is a test of Centauri mid-job notes. Use the Glob tool three separate times, one call per message (patterns: "*.md", then "Daily/*.md", then "Projects/*.md"). '
      + 'Then reply with one line: the secret word from any message from the owner you received, or NONE.', async s => {
      if (/^Step 1/.test(s) && !sent) { sent = true; await post('/api/claude/note', { text: 'The secret word is PINEAPPLE.' }); }
      if (/got your note/.test(s)) got = true;
    });
    check('note was queued during the job', sent);
    check('status line said "Claude got your note"', got);
    check('Claude read the note', /PINEAPPLE/i.test(r2 && r2.text || ''), JSON.stringify((r2 && r2.text || '').slice(0, 120)));
    check('nothing left over', r2 && Array.isArray(r2.leftover) && r2.leftover.length === 0);
  } catch (e) { ok = false; console.log('FAIL  ' + e.message); }
  try { keeper.kill(); } catch {}
  spawn('taskkill.exe', ['/PID', String(keeper.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
  console.log(ok ? '\nALL PASSED' : '\nSOME FAILED');
  setTimeout(() => process.exit(ok ? 0 : 1), 500);
})();
