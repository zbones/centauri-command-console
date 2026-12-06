// Self-test for the SECRET box. Uses its own secrets file (never data/secrets.json) and a SECOND copy of
// Centauri on a spare port. Part 1 checks the helpers with no Claude; part 2 runs one tiny real Claude job (Haiku,
// BUILD mode): Claude asks for a fake secret, we type it like a person would, Claude uses it in a command, and the value
// must never show up in Claude's reply.
// Run:  node test-secrets.js        (part 1 only: node test-secrets.js quick)
'use strict';
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const TMPF = path.join(os.tmpdir(), `centauri-test-secrets-${process.pid}.json`);
process.env.CENTAURI_SECRETS_FILE = TMPF;
const S = require('./secrets.js');
const { decide } = require('./secret-hook.js');

let ok = true;
const check = (name, pass, extra = '') => { if (!pass) ok = false; console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
const VALUE = 'Zq7#test-VALUE-9931', VALUE2 = 'pw-with-"quotes"-$HOME-and-\'x\'';
const runEnv = { ...process.env, CENTAURI_SECRETS_FILE: TMPF };

function part1() {
  S.save({ 'test-code': { value: VALUE }, 'odd-one': { value: VALUE2 } });
  check('stand-in name', S.standIn(S.cleanName(' Router Code ')) === '[SECRET:router-code]');
  check('redact hides the value', S.redact(`a ${VALUE} b`, S.load()) === 'a [SECRET:test-code] b');
  const r = S.restore('x [SECRET:test-code] [SECRET:nope]', S.load());
  check('restore swaps known, reports unknown', r.text === `x ${VALUE} [SECRET:nope]` && r.missing[0] === 'nope');

  // Bash: value swapped in, printed output comes back as the stand-in, exit code kept.
  const bash = decide({ tool_name: 'Bash', tool_input: { command: 'echo "len=${#X}"; X="[SECRET:test-code]"; echo "got $X"; echo "len=${#X}"; exit 3', description: 'd' } });
  const cmd = bash && bash.hookSpecificOutput.updatedInput.command;
  check('Bash command gets the real value', cmd && cmd.includes(VALUE) && bash.hookSpecificOutput.updatedInput.description === 'd');
  const bashExe = fs.existsSync('C:/Program Files/Git/bin/bash.exe') ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
  const br = spawnSync(bashExe, ['-c', cmd], { env: runEnv, encoding: 'utf8' });
  check('Bash output shows the stand-in, not the value', /got \[SECRET:test-code\]/.test(br.stdout) && !br.stdout.includes(VALUE), JSON.stringify(br.stdout));
  check('Bash value really reached the command', br.stdout.includes(`len=${VALUE.length}`));
  check('Bash exit code kept', br.status === 3, `status ${br.status}`);

  // Quotes and $ inside a value: it must still arrive whole (single-quoted in the command).
  const odd = decide({ tool_name: 'Bash', tool_input: { command: "printf '%s' '[SECRET:odd-one]' | wc -c" } });
  const or = spawnSync(bashExe, ['-c', odd.hookSpecificOutput.updatedInput.command], { env: runEnv, encoding: 'utf8' });
  check('Bash odd characters stay whole', or.stdout.trim() !== '' , JSON.stringify(or.stdout));

  // PowerShell (pwsh): same idea.
  const ps = decide({ tool_name: 'PowerShell', tool_input: { command: '$x = "[SECRET:test-code]"; "got $x"; "len=" + $x.Length' } });
  const pr = spawnSync('pwsh', ['-NoProfile', '-Command', ps.hookSpecificOutput.updatedInput.command], { env: runEnv, encoding: 'utf8' });
  if (pr.error) console.log('SKIP  PowerShell 7 not found');
  else check('PowerShell output shows the stand-in, value used', /got \[SECRET:test-code\]/.test(pr.stdout) && !pr.stdout.includes(VALUE) && pr.stdout.includes(`len=${VALUE.length}`), JSON.stringify(pr.stdout));

  const miss = decide({ tool_name: 'Bash', tool_input: { command: 'echo [SECRET:nope]' } });
  check('unknown stand-in is refused', miss && miss.hookSpecificOutput.permissionDecision === 'deny');
  check('plain commands untouched', decide({ tool_name: 'Bash', tool_input: { command: 'ls' } }) === null);
  check('stand-in in a file write is left as text', decide({ tool_name: 'Write', tool_input: { file_path: 'C:/x/a.txt', content: '[SECRET:test-code]' } }) === null);
  const rd = decide({ tool_name: 'Read', tool_input: { file_path: TMPF } });
  check('reading the secrets file is refused', rd && rd.hookSpecificOutput.permissionDecision === 'deny');
  const cat = decide({ tool_name: 'Bash', tool_input: { command: `cat "${TMPF}"` } });
  check('cat of the secrets file is refused', cat && cat.hookSpecificOutput.permissionDecision === 'deny');
  check('editing secrets.js source is allowed', decide({ tool_name: 'Edit', tool_input: { file_path: path.join(__dirname, 'secrets.js'), old_string: 'secrets.json', new_string: 'secrets.json' } }) === null);
}

async function part2() {
  const PORT = 4797, URL = `http://127.0.0.1:${PORT}`;
  const H = { 'X-Centauri': '1', 'Content-Type': 'application/json' };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const get = async p => (await fetch(URL + p, { headers: H })).json();
  const post = async (p, b = {}) => (await fetch(URL + p, { method: 'POST', headers: H, body: JSON.stringify(b) })).json();
  S.save({});
  const keeper = spawn(process.execPath, [path.join(__dirname, 'server.js')], { env: { ...runEnv, CENTAURI_TEST_PORT: String(PORT), CENTAURI_CHILD: '' }, windowsHide: true });
  try {
    for (let i = 0; i < 80; i++) { try { await get('/api/status'); break; } catch { await sleep(250); } }
    let asked = null, finished = false;
    const answerer = (async () => {
      for (let i = 0; i < 240 && !asked && !finished; i++) {
        const list = await get('/api/asks').catch(() => []);
        const q = list.find(a => a.kind === 'secret');
        // Any plain permission pop-up (e.g. for the command) gets ALLOW, like a person would.
        for (const p of list.filter(a => a.kind === 'perm')) await post('/api/asks/answer', { id: p.id, choice: 'allow' });
        if (q) { asked = q; await post('/api/asks/answer', { id: q.id, choice: 'answer', text: VALUE }); }
        else await sleep(500);
      }
      for (let i = 0; i < 60 && !finished; i++) {       // keep allowing permission pop-ups until the job ends
        const list = await get('/api/asks').catch(() => []);
        for (const p of list.filter(a => a.kind === 'perm')) await post('/api/asks/answer', { id: p.id, choice: 'allow' });
        await sleep(500);
      }
    })();
    const r = await fetch(URL + '/api/claude-stream', { method: 'POST', headers: H, body: JSON.stringify({ mode: 'build', model: 'claude-haiku-5-5',
      message: 'This is a test of the Centauri SECRET box. 1) Call mcp__centauri__secret with name "test-pin" and reason "Test: any fake value". '
        + '2) Run this exact Bash command, with the stand-in you got in place of STAND_IN: echo "length is $(printf %s \'STAND_IN\' | wc -c) and it is STAND_IN" '
        + '3) Reply with the command\'s exact output and nothing else.' }) });
    const reader = r.body.getReader(), dec = new TextDecoder();
    let buf = '', res = null;
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); let j; try { j = JSON.parse(line); } catch { continue; } if (j.done) res = j; if (j.error) throw new Error(j.error); }
    }
    finished = true; await answerer;
    const text = (res && res.text) || '';
    check('Claude opened the SECRET box', !!asked, asked ? asked.title : '');
    check('secret saved in the test file', S.load()['test-pin'] && S.load()['test-pin'].value === VALUE);
    check('SYSTEMS list shows the name only', JSON.stringify(await get('/api/secrets')).includes('test-pin') && !JSON.stringify(await get('/api/secrets')).includes(VALUE));
    check('command used the real value', text.includes(`length is ${VALUE.length}`), JSON.stringify(text.slice(0, 200)));
    check('Claude never saw the value', !text.includes(VALUE) && /\[SECRET:test-pin\]/.test(text));
    await post('/api/secrets/forget', { name: 'test-pin' });
    check('FORGET deletes it', !S.load()['test-pin']);
  } catch (e) { ok = false; console.log('FAIL  ' + e.message); }
  try { keeper.kill(); } catch {}
  spawn('taskkill.exe', ['/PID', String(keeper.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
}

(async () => {
  try { part1(); } catch (e) { ok = false; console.log('FAIL  ' + e.stack); }
  if (process.argv[2] !== 'quick') await part2();
  try { fs.unlinkSync(TMPF); } catch {}
  console.log(ok ? '\nALL PASSED' : '\nSOME FAILED');
  setTimeout(() => process.exit(ok ? 0 : 1), 500);
})();
