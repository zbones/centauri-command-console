// Centauri Setup: asks a few plain questions and writes config.json (this computer's own settings).
// Run it with Setup.cmd (Windows) or Setup.command (Mac) by double-clicking, or:  node setup.js
// Run it again any time to change your answers. Nothing here installs anything or touches the internet.
//
// For testing or scripts, every question has a flag:
//   node setup.js --yes --name Sam --vault "C:\\notes" --backups "C:\\notes-backups" --safe careful --phone no
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const readline = require('readline');
const { execFileSync } = require('child_process');

const ROOT = __dirname;
const CONFIG = path.join(ROOT, 'config.json');
const args = process.argv.slice(2);
const flag = n => { const i = args.indexOf('--' + n); return i >= 0 ? (args[i + 1] || '') : null; };
const YES = args.includes('--yes');

let existing = {};
try { existing = JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch {}

const rl = YES ? null : readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q, def) => new Promise(resolve => {
  if (YES) return resolve(def);
  rl.question(`${q}${def ? ` [${def}]` : ''}: `, a => resolve((a || '').trim() || def || ''));
});
const say = (...a) => console.log(...a);

const WIN = process.platform === 'win32';
const START_FILE = WIN ? 'Start Centauri.cmd' : 'Start Centauri.command';

function findClaude() {
  const home = os.homedir();
  const tries = WIN
    ? [path.join(home, '.local', 'bin', 'claude.exe'), path.join(home, 'AppData', 'Roaming', 'npm', 'claude.cmd'), path.join(home, 'AppData', 'Local', 'Programs', 'claude', 'claude.exe')]
    : [path.join(home, '.local', 'bin', 'claude'), path.join(home, '.claude', 'local', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'];
  for (const t of tries) if (fs.existsSync(t)) return t;
  try { return execFileSync(WIN ? 'where' : 'which', ['claude'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/).find(Boolean) || ''; } catch { return ''; }
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b);
    else if (!fs.existsSync(b)) fs.copyFileSync(a, b);          // never overwrite a note that is already there
  }
}

(async () => {
  say('');
  say('  CENTAURI SETUP');
  say('  A few questions. Press Enter to accept the answer in [brackets].');
  say('');

  const major = +process.versions.node.split('.')[0];
  if (major < 22) { say(`  Node ${process.versions.node} is too old. Centauri needs Node 22 or newer (https://nodejs.org). Setup stopped.`); process.exit(1); }

  const name = flag('name') ?? await ask('1. What should Centauri call you?', existing.ownerName || (os.userInfo().username || 'friend'));

  const docs = path.join(os.homedir(), 'Documents');
  const vault = path.resolve(flag('vault') ?? await ask('2. Where should your notes live? (a folder; it is made for you if it does not exist)', existing.vault || path.join(docs, 'Centauri Notes')));
  const backups = path.resolve(flag('backups') ?? await ask('3. Where should backups of your notes go?', existing.backupsDir || path.join(docs, 'Centauri Backups')));

  say('');
  say('  4. The safe list decides which things Claude may do without asking you first.');
  say('     careful = it asks before installing things, using the internet, or writing files outside your notes and this folder.');
  say('     loose   = it only asks before spending money, deleting files, or other risky things.');
  let safe = (flag('safe') ?? await ask('   careful or loose?', existing.autoAllow === 'loose' ? 'loose' : 'careful')).toLowerCase();
  if (safe !== 'loose') safe = 'careful';

  say('');
  say('  5. The phone page lets your phone use Centauri through Tailscale (a private network). It is OFF unless you say yes.');
  const phoneAns = (flag('phone') ?? await ask('   Turn the phone page on? (yes or no)', existing.phoneEnabled ? 'yes' : 'no')).toLowerCase();
  const phoneEnabled = /^y/.test(phoneAns);
  let pairCode = existing.phonePairCode || '';
  if (phoneEnabled && (!pairCode || pairCode.length < 8)) pairCode = crypto.randomBytes(5).toString('hex');   // 10 letters and numbers
  if (!phoneEnabled) pairCode = '';

  const claudeExe = existing.claudeExe || findClaude();

  const cfg = {
    ...existing,
    ownerName: name,
    port: existing.port || 4747,
    vault, vaultName: path.basename(vault),
    backupsDir: backups,
    claudeExe,
    autoAllow: safe,
    phoneEnabled, phonePairCode: pairCode, phoneHosts: existing.phoneHosts || [],
    // Optional add-ons. Off until you turn them on (see docs/recipes). Each one needs its own program installed first.
    hermesEnabled: existing.hermesEnabled === true,
    comfyEnabled: existing.comfyEnabled === true,
    voiceEnabled: existing.voiceEnabled === true,
    launchers: existing.launchers || [],
  };

  // The starter notes folder: only added to, never overwritten.
  const first = !fs.existsSync(vault) || fs.readdirSync(vault).filter(f => !f.startsWith('.')).length === 0;
  copyDir(path.join(ROOT, 'starter-vault'), vault);
  fs.mkdirSync(backups, { recursive: true });
  fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
  fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 2) + '\n');

  say('');
  say(`  Saved ${CONFIG}`);
  say(first ? `  Made your notes folder with a few starter notes: ${vault}` : `  Your notes folder was already there; only missing starter notes were added: ${vault}`);
  if (!claudeExe) {
    say('');
    say('  I could not find Claude Code on this computer. Install it first (https://claude.com/claude-code),');
    say('  log in once by typing  claude  in a terminal, then run Setup again. Centauri needs it for the Claude panel.');
  } else {
    say(`  Claude Code found: ${claudeExe}`);
  }
  if (phoneEnabled) {
    say('');
    say(`  PHONE PAIRING CODE: ${pairCode}`);
    say('  Type it on your phone the first time it asks. It is also saved in config.json. Keep it to yourself.');
  }
  say('');
  say(`  Next: double-click "${START_FILE}".`);
  say('');
  if (rl) rl.close();
})().catch(e => { console.error('Setup problem:', e.message); process.exit(1); });
