// Centauri SECRET box: a Claude Code PreToolUse hook (Centauri plugs it in with --settings).
// Before each step Claude takes:
//  - Bash / PowerShell commands that contain a stand-in like [SECRET:router-code] get the real value swapped in,
//    and the command is wrapped so its output goes through secret-redact.js (the value comes back as the stand-in).
//    Claude's own copy of the command keeps the stand-in; only the command that actually runs has the value.
//  - Anything that would read the saved secrets file (data/secrets.json) is refused.
'use strict';
const OWNER = require('./owner.js');
const path = require('path');
const { FILE, load, restore, hasStandIn } = require('./secrets.js');

const fwd = p => p.replace(/\\/g, '/');
const NODE = fwd(process.execPath), REDACT = fwd(path.join(__dirname, 'secret-redact.js'));

function decide(j) {
  const tool = String(j.tool_name || ''), input = j.tool_input || {};
  const text = JSON.stringify(input);
  const deny = why => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } });

  // Keep Claude away from the secrets file itself.
  const fileName = path.basename(FILE).toLowerCase();
  const target = fwd(String(input.file_path || input.path || input.notebook_path || '')).toLowerCase();
  const secretsDir = fwd(path.dirname(FILE)).toLowerCase();
  if ((/^(Read|Grep|Glob|NotebookEdit|Write|Edit)$/.test(tool) && target && (target.endsWith('/' + fileName) || (/^(Grep|Glob)$/.test(tool) && secretsDir.startsWith(target.replace(/\/$/, '')) && target.length > 3)))
    || (/^(Bash|PowerShell)$/.test(tool) && String(input.command || '').toLowerCase().includes(fileName))) {
    return deny(`${fileName} holds ${OWNER}'s saved secrets and is off limits. Use the stand-in [SECRET:name] in a command instead; Centauri puts the real value in when the command runs.`);
  }

  if (!/^(Bash|PowerShell)$/.test(tool) || !hasStandIn(input.command)) return null;
  const all = load();
  const r = restore(String(input.command), all);
  if (r.missing.length) {
    const have = Object.keys(all);
    return deny(`No saved secret called ${r.missing.join(', ')}. ${have.length ? `Saved ones: ${have.join(', ')}.` : 'None are saved yet.'} Ask ${OWNER} for it with the mcp__centauri__secret tool.`);
  }
  const command = tool === 'Bash'
    ? `{ ${r.text}\n} 2>&1 | "${NODE}" "${REDACT}"; exit \${PIPESTATUS[0]}`
    : `& {\n${r.text}\n} 2>&1 | ForEach-Object { "$_" } | & '${NODE.replace(/'/g, "''")}' '${REDACT.replace(/'/g, "''")}'`;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { ...input, command } } };
}

let buf = '';
if (require.main === module) process.stdin.setEncoding('utf8');
if (require.main === module) process.stdin.on('data', d => { buf += d; });
if (require.main === module) process.stdin.on('end', () => {
  let out = null;
  try { out = decide(JSON.parse(buf)); }
  catch (e) {
    // Fail closed: if anything breaks while a stand-in is involved, don't run the command half-swapped.
    if (/\[SECRET:/.test(buf)) out = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `Centauri's secret helper failed (${e.message}).` } };
  }
  if (out) process.stdout.write(JSON.stringify(out));
  process.exit(0);
});

module.exports = { decide };
