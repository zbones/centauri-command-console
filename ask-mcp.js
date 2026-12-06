// Centauri permission bridge for Claude (a tiny MCP server, no dependencies).
// Centauri starts Claude with --permission-prompt-tool mcp__centauri__ask, so whenever Claude needs
// permission it calls the "ask" tool below instead of being refused. This passes the question to
// Centauri, which shows a pop-up box; the owner clicks ALLOW / ALWAYS / DENY, and the answer goes back to Claude.
'use strict';
const OWNER = require('./owner.js');

const PORT = process.env.CENTAURI_PORT;
const TOKEN = process.env.CENTAURI_ASK_TOKEN;

function reply(id, result) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n'); }
function fail(id, message) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32603, message } }) + '\n'); }

async function ask(args) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/ask/claude`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Centauri': '1', 'X-Ask-Token': TOKEN || '' },
      body: JSON.stringify({ tool_name: args.tool_name, input: args.input || {} }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `Centauri error ${r.status}`);
    return j.allow
      ? { behavior: 'allow', updatedInput: args.input || {} }
      : { behavior: 'deny', message: j.message || '' + OWNER + ' said no.' };
  } catch (e) {
    return { behavior: 'deny', message: `Couldn't ask ${OWNER} (Centauri didn't answer: ${e.message}).` };
  }
}

// Claude asks the owner a question (not permission): a pop-up with the question, a few choices and a typing box.
async function question(args) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/ask/claude-question`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Centauri': '1', 'X-Ask-Token': TOKEN || '' },
      body: JSON.stringify({ question: args.question, options: args.options || [] }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `Centauri error ${r.status}`);
    return j.answer != null ? `${OWNER} answered: ${j.answer}` : (j.message || 'No answer from ' + OWNER + '.');
  } catch (e) {
    return `Couldn't ask ${OWNER} (Centauri didn't answer: ${e.message}). Use your best judgment.`;
  }
}

// Claude puts audio files in the LISTEN box (lower right of the dashboard). Returns right away; the owner's pick comes later as a message.
async function listen(args) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/ask/claude-listen`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Centauri': '1', 'X-Ask-Token': TOKEN || '' },
      body: JSON.stringify({ files: args.files || [], note: args.note || '' }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `Centauri error ${r.status}`);
    return `Shown in the LISTEN box: ${j.shown} file(s).` + (j.skipped.length ? ` Skipped: ${j.skipped.join('; ')}.` : '')
      + ' ' + OWNER + ' plays them, ticks one and presses CHOOSE SELECTED (or NONE = make new ones); the answer arrives as a message starting "LISTEN pick" (as a mid-job note if you are still working). Don\'t wait for it.';
  } catch (e) {
    return `Couldn't fill the LISTEN box (${e.message}). List the files in your reply instead.`;
  }
}

// Claude needs a password or key: the owner types it into a dots-only SECRET box; Claude gets only the stand-in.
async function secret(args) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/ask/claude-secret`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Centauri': '1', 'X-Ask-Token': TOKEN || '' },
      body: JSON.stringify({ name: args.name, reason: args.reason || '', ask_again: !!args.ask_again }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `Centauri error ${r.status}`);
    if (!j.standIn) return j.message || '' + OWNER + ' did not give the secret.';
    return `${j.already ? 'Already saved' : 'Saved'}. Use ${j.standIn} wherever the value goes in a Bash or PowerShell command; Centauri swaps in the real value `
      + `when the command runs, and anything the command prints shows the stand-in again. You never see the value, so don't ask ${OWNER} to type or paste it in chat. `
      + 'Only commands get the real value: a stand-in written into a file, a web page or a message stays as plain text.';
  } catch (e) {
    return `Couldn't open the SECRET box (${e.message}). Don't ask ${OWNER} to paste the secret in chat; tell ${OWNER} what you needed instead.`;
  }
}

// Claude fills the LAYOUT panel: a picture plus text / logo / outline / tick-box items. Returns right away; DONE comes later as a message.
async function layout(args) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/ask/claude-layout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Centauri': '1', 'X-Ask-Token': TOKEN || '' },
      body: JSON.stringify(args || {}),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `Centauri error ${r.status}`);
    return `Opened in the LAYOUT panel (size ${j.size || 'picture'}, ${j.items} item(s)). ${OWNER} moves things and presses DONE; `
      + 'that arrives later as a message starting "LAYOUT done" with the exact numbers, ticked boxes and the saved folder. Do not wait for it.';
  } catch (e) { return `Couldn't open the LAYOUT panel (${e.message}).`; }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    handle(m);
  }
});

async function handle(m) {
  if (m.id === undefined) return;                                   // notifications need no answer
  if (m.method === 'initialize') {
    return reply(m.id, {
      protocolVersion: (m.params && m.params.protocolVersion) || '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'centauri', version: '1.0.0' },
    });
  }
  if (m.method === 'tools/list') {
    return reply(m.id, { tools: [{
      name: 'ask',
      description: 'Internal: Centauri uses this for permission checks. Do not call it yourself.',
      inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name'] },
    }, {
      name: 'question',
      description: 'Ask ' + OWNER + ' a question in the middle of a job and wait for the answer. Shows a pop-up in Centauri (laptop and phone) with your question, '
        + 'the choices as buttons, and a box where ' + OWNER + ' can type something else. Waits up to 10 minutes. Keep the question short and plain (' + OWNER + ' is not a programmer).',
      inputSchema: { type: 'object', properties: {
        question: { type: 'string', description: 'The question, in plain words.' },
        options: { type: 'array', items: { type: 'string' }, description: '2-4 short answer choices (optional). Put your recommended one first.' },
      }, required: ['question'] },
    }, {
      name: 'listen',
      description: 'Put 1-6 audio files (wav, mp3, ogg, flac, m4a, opus) in the LISTEN box in the lower right of Centauri, so ' + OWNER + ' can play each one '
        + 'and tick the one ' + OWNER + ' likes. Replaces whatever list was there. Returns right away; ' + OWNER + '\'s pick arrives later as a message starting "LISTEN pick".',
      inputSchema: { type: 'object', properties: {
        files: { type: 'array', items: { type: 'object', properties: {
          path: { type: 'string', description: 'Full path to the audio file, e.g. C:\\Users\\you\\Music\\take1.wav' },
          label: { type: 'string', description: 'Short name ' + OWNER + ' sees, e.g. "Voice A: nasal, fast"' },
        }, required: ['path'] }, description: '1-6 files, in the order ' + OWNER + ' should hear them.' },
        note: { type: 'string', description: 'One short line above the list, e.g. "Which girlfriend voice is best?"' },
      }, required: ['files'] },
    }, {
      name: 'secret',
      description: 'Get a password, API key or access code from ' + OWNER + ' WITHOUT seeing it. Use this instead of asking ' + OWNER + ' to paste a secret in chat. '
        + 'Opens a SECRET box in Centauri where ' + OWNER + ' types it (shown as dots); it is saved on this computer and you get a stand-in like [SECRET:router-code]. '
        + 'Put the stand-in in a Bash or PowerShell command and the real value is used when it runs. If that name is already saved, '
        + 'it returns the stand-in right away without bothering ' + OWNER + '. Waits up to 10 minutes.',
      inputSchema: { type: 'object', properties: {
        name: { type: 'string', description: 'Short name, lowercase with dashes, e.g. "router-code", "service-key".' },
        reason: { type: 'string', description: 'One plain line ' + OWNER + ' sees: what it is and where to find it, e.g. "The Device Access Code on the sticker on the router".' },
        ask_again: { type: 'boolean', description: 'true = ask ' + OWNER + ' even if it is already saved (the saved one was wrong).' },
      }, required: ['name', 'reason'] },
    }, {
      name: 'layout',
      description: 'Open a picture in the Centauri LAYOUT panel with items on it, so ' + OWNER + ' can move/size/tilt them or tick boxes, then press DONE. '
        + 'Use it to show a poster or banner text layout, drop simple outline shapes for planning a picture, or put tick boxes next to numbers on a sheet '
        + '(e.g. a font sample sheet) so ' + OWNER + ' can pick by ticking. Replaces what is in the panel. All positions are in pixels of the canvas: x, y = CENTER of the item. '
        + 'Canvas = the size preset (8x10 = 2400x3000, 4x6 = 1200x1800, wall = 1800x840; picture covers it, centered) or "picture" = the own pixels of the picture.',
      inputSchema: { type: 'object', properties: {
        picture: { type: 'string', description: 'Full path to the background picture (optional for a blank canvas with a size).' },
        size: { type: 'string', enum: ['8x10', '4x6', 'wall', 'picture'], description: 'Canvas size. Default: picture.' },
        note: { type: 'string', description: 'One short line shown above the canvas, e.g. "Tick the fonts you want installed".' },
        pages: { type: 'array', description: 'Optional: a SET of layouts ' + OWNER + ' flips through with arrows (e.g. 7 day ads); DONE saves every page. '
          + 'Each page = { name, picture, size, items } (same fields as above). When given, picture/size/items above are ignored.', items: { type: 'object' } },
        items: { type: 'array', description: 'Layers, back to front.', items: { type: 'object', properties: {
          type: { type: 'string', enum: ['text', 'image', 'shape', 'check'], description: 'text; image = a logo picture (path); shape = outline; check = tick box ' + OWNER + ' clicks.' },
          name: { type: 'string', description: 'Layer name ' + OWNER + ' sees, e.g. "Title".' },
          x: { type: 'number' }, y: { type: 'number' },
          text: { type: 'string', description: 'text items: the words (\n for a new line). check items: the label reported back, e.g. "12".' },
          font: { type: 'string', description: 'Installed font family, e.g. "Times New Roman", "Bodoni MT", "Monotype Corsiva".' },
          size: { type: 'number', description: 'text: font size in px. check: box size in px (default 30).' },
          color: { type: 'string', description: '#rrggbb' }, bold: { type: 'boolean' }, italic: { type: 'boolean' },
          rotate: { type: 'number', description: 'Tilt in degrees, + = clockwise.' },
          w: { type: 'number' }, h: { type: 'number', description: 'image/shape size in px.' },
          path: { type: 'string', description: 'image items: full path to the png.' },
          shape: { type: 'string', description: 'shape items: "rect", "ellipse", or an SVG path d string drawn in a 100x100 box (e.g. a person outline).' },
          checked: { type: 'boolean' }, locked: { type: 'boolean', description: 'true = ' + OWNER + ' cannot drag it (tick boxes are still clickable).' },
        } } },
      } },
    }] });
  }
  if (m.method === 'tools/call') {
    const p = m.params || {};
    if (p.name === 'question') {
      const text = await question(p.arguments || {});
      return reply(m.id, { content: [{ type: 'text', text }] });
    }
    if (p.name === 'secret') return reply(m.id, { content: [{ type: 'text', text: await secret(p.arguments || {}) }] });
    if (p.name === 'layout') return reply(m.id, { content: [{ type: 'text', text: await layout(p.arguments || {}) }] });
    if (p.name === 'listen') return reply(m.id, { content: [{ type: 'text', text: await listen(p.arguments || {}) }] });
    const res = await ask(p.arguments || {});
    return reply(m.id, { content: [{ type: 'text', text: JSON.stringify(res) }] });
  }
  if (m.method === 'ping') return reply(m.id, {});
  fail(m.id, `Unknown method ${m.method}`);
}
