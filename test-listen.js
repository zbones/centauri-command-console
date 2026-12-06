// Self-test for the LISTEN box and the thumbs box. Starts a SECOND copy of Centauri on a spare port (the real one is
// not touched), makes a short test tone, runs one tiny real Claude job on Haiku (BUILD mode, no file changes) that puts the tone in the
// LISTEN box, then checks the box, playing the file, picking, a screenshot (test-listen.png) and closing.
// It does NOT save a real rating (that would write to the vault's Report Card).   Run:  node test-listen.js
'use strict';
const { spawn, execFileSync } = require('child_process');
const path = require('path'), fs = require('fs'), os = require('os');
const PORT = 4796, URL = `http://127.0.0.1:${PORT}`;
const H = { 'X-Centauri': '1', 'Content-Type': 'application/json' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const get = async p => (await fetch(URL + p, { headers: H })).json();
const post = async (p, b = {}) => { const r = await fetch(URL + p, { method: 'POST', headers: H, body: JSON.stringify(b) }); return { status: r.status, ...(await r.json()) }; };
const EDGE = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find(f => fs.existsSync(f)) || '';

// One second of a quiet 440 Hz beep as a .wav file.
function makeTone(file) {
  const rate = 16000, n = rate, data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 6000), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([h, data]));
}

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, 'server.js')], { env: { ...process.env, CENTAURI_TEST_PORT: String(PORT), CENTAURI_CHILD: '' }, windowsHide: true });
  let ok = true;
  const check = (name, pass, extra = '') => { if (!pass) ok = false; console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
  const tone = path.join(os.tmpdir(), 'centauri-test-tone.wav');
  makeTone(tone);
  try {
    for (let i = 0; i < 80; i++) { try { await get('/api/status'); break; } catch { await sleep(250); } }
    const html = await (await fetch(URL + '/')).text();
    check('page has the LISTEN box', /id="listenBox"/.test(html) && /id="listenTell"/.test(html) && /id="listenNone"/.test(html));
    const js = await (await fetch(URL + '/app.js')).text();
    check('app.js has the thumbs box', /function makeRate/.test(js) && /\/api\/rate/.test(js));
    check('a bad rating is refused (nothing written)', (await post('/api/rate', { thumb: 'meh' })).status === 500);
    check('listen tool refuses callers without the token', (await post('/api/ask/claude-listen', { files: [tone] })).status === 500);
    check('no file can be played before a list exists', (await fetch(URL + '/listen/0')).status === 404);

    // A real (tiny) Claude job puts the tone in the box through the listen tool.
    const r = await fetch(URL + '/api/claude-stream', { method: 'POST', headers: H, body: JSON.stringify({ mode: 'build', model: 'claude-haiku-5-5',
      message: `Self-test: call the mcp__centauri__listen tool once with files [{"path": ${JSON.stringify(tone)}, "label": "Test tone"}] and note "Self-test beep". Then reply with just: done` }) });
    const text = await r.text();
    check('Claude job finished', /"done":true/.test(text), text.slice(-700));
    const box = await get('/api/listen');
    check('LISTEN box got the file', box.files && box.files.length === 1 && box.files[0].label === 'Test tone', JSON.stringify(box).slice(0, 200));
    const a = await fetch(URL + '/listen/0', { headers: { Range: 'bytes=0-99' } });
    check('the file plays (served as audio, skipping works)', a.status === 206 && /audio\/wav/.test(a.headers.get('content-type')));
    check('only listed files can be played', (await fetch(URL + '/listen/1')).status === 404);
    const p = await post('/api/listen/pick', { id: box.id, n: 0 });
    check('picking works', p.label === 'Test tone' && p.path === tone);

    if (EDGE) {
      const png = path.join(__dirname, 'test-listen.png');
      try { fs.unlinkSync(png); } catch {}
      try { execFileSync(EDGE, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--screenshot=${png}`, '--window-size=1600,900',
        '--virtual-time-budget=6000', `--user-data-dir=${path.join(os.tmpdir(), 'centauri-listen-test')}`, URL + '/'], { timeout: 60000, stdio: 'ignore' }); } catch {}
      check('screenshot taken', fs.existsSync(png), png);
    }
    await post('/api/listen/close');
    check('closing empties the box', !(await get('/api/listen')).id);
  } catch (e) { check('test ran', false, e.message); }
  srv.kill(); await sleep(500);
  try { fs.unlinkSync(tone); } catch {}
  console.log(ok ? '\nALL PASSED' : '\nSOME FAILED'); process.exit(ok ? 0 : 1);
})();
