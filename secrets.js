// Centauri SECRET box: shared helpers (used by server.js, secret-hook.js and secret-redact.js).
// the owner types a password or key into a dots-only box; it is saved in data/secrets.json (outside the vault, so
// Syncthing never copies it, and data/ is ignored by git). Claude only ever sees a stand-in like
// [SECRET:router-code]; secret-hook.js swaps the real value into a command just before it runs, and
// secret-redact.js turns the value back into the stand-in in anything the command prints.
// It stops keys reaching the chat by accident; it is not a lock against a model trying to leak one.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const FILE = process.env.CENTAURI_SECRETS_FILE || path.join(__dirname, 'data', 'secrets.json');   // tests use their own file
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const STAND_IN = /\[SECRET:([A-Za-z0-9._-]{1,40})\]/g;

function cleanName(name) {
  const n = String(name == null ? '' : name).trim().toLowerCase().replace(/\s+/g, '-');
  if (!NAME_RE.test(n)) throw new Error('Secret names use letters, numbers, dots, dashes (max 40), e.g. router-code');
  return n;
}
const standIn = name => `[SECRET:${name}]`;

function load(file = FILE) {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; }
}
function save(all, file = FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  lockFile(file);
}
// The system's own file protection: only your account may open the saved secrets (other accounts on the computer are
// locked out; an administrator still can). Not encryption. Best effort: if it fails, the file is still saved.
// Windows: icacls. Mac: owner-only file permissions (600).
function lockFile(file) {
  if (process.platform !== 'win32') { try { fs.chmodSync(file, 0o600); } catch {} return; }
  if (!process.env.USERNAME) return;
  try { execFileSync('icacls', [file, '/inheritance:r', '/grant:r', `${process.env.USERNAME}:F`], { stdio: 'ignore', windowsHide: true, timeout: 10000 }); } catch {}
}

// Real values -> stand-ins, longest first (so a value that contains another is caught whole).
// Values under 4 characters are not hidden: they would blank out ordinary words.
function redact(text, all) {
  let out = String(text);
  const list = Object.entries(all).filter(([, s]) => s && typeof s.value === 'string' && s.value.length >= 4)
    .sort((a, b) => b[1].value.length - a[1].value.length);
  for (const [name, s] of list) out = out.split(s.value).join(standIn(name));
  return out;
}
// Stand-ins -> real values. Returns { text, used, missing }.
function restore(text, all) {
  const used = new Set(), missing = new Set();
  const out = String(text).replace(STAND_IN, (m, raw) => {
    const n = raw.toLowerCase();
    if (all[n] && typeof all[n].value === 'string') { used.add(n); return all[n].value; }
    missing.add(n); return m;
  });
  return { text: out, used: [...used], missing: [...missing] };
}
const hasStandIn = text => { STAND_IN.lastIndex = 0; const r = STAND_IN.test(String(text)); STAND_IN.lastIndex = 0; return r; };

module.exports = { FILE, cleanName, standIn, load, save, redact, restore, hasStandIn };
