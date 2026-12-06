// Centauri mid-job notes (a Claude Code hook, no dependencies).
// Centauri starts Claude with a PostToolUse hook that runs this after every step. It asks Centauri
// whether the owner typed a note while Claude was working; if so, the note is handed to Claude as extra
// context, so the owner can steer a long job without pressing STOP.
'use strict';
const OWNER = require('./owner.js');

const PORT = process.env.CENTAURI_PORT;
const TOKEN = process.env.CENTAURI_ASK_TOKEN;

process.stdin.resume();
process.stdin.on('data', () => {});            // Claude sends details about the step; not needed here
process.stdin.on('end', run);
setTimeout(run, 1500);                          // in case stdin never closes

let ran = false;
async function run() {
  if (ran) return; ran = true;
  if (!PORT || !TOKEN) return process.exit(0);
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 4000);
    const r = await fetch(`http://127.0.0.1:${PORT}/api/claude/notes-take`, {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', 'X-Centauri': '1', 'X-Ask-Token': TOKEN },
      body: '{}',
    });
    clearTimeout(t);
    const j = await r.json();
    const notes = (j && Array.isArray(j.notes)) ? j.notes : [];
    if (notes.length) {
      const text = notes.map(n => `Message from ${OWNER} (typed in Centauri while you were working): ${n}`).join('\n\n')
        + '\n\nRead this now and adjust what you are doing. Briefly acknowledge it in your final reply.';
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: text } }));
    }
  } catch {}
  process.exit(0);
}
