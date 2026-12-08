// Centauri "safe list": decides which of Claude's permission questions go through without bothering the owner.
//
// Two levels (config.json "autoAllow": "loose" | "careful" | false):
//
// LOOSE (you choose it in Setup: "everything short of spending money"):
//   everything goes through by itself, including the internet, the home network (router, other computers, ssh),
//   downloads, installs, git push / pull, stopping programs, screenshots, writing files anywhere normal.
//   Still a pop-up:
//   - spending money: buying / paying words, starting or creating RunPod pods, paid AI services' web addresses
//   - a saved secret ([SECRET:name]) sent to an internet address (home network is fine)
//   - deleting, emptying, moving or renaming files (backups don't cover everything, e.g. LoRAs on D:)
//   - git that throws work away (reset --hard, clean, checkout ., --force, --amend ...)
//   - shutting down / logging off, stopping Centauri itself (node), registry, services, firewall, disks
//   - code hidden in base64 / -EncodedCommand, or a web download run straight away (curl | sh, iex irm)
//   - sending email; places where keys and passwords live; LOCAL ONLY projects
//   - writing into Windows / Program Files (Mac: /System, /Library, /Applications ...), or into .claude / .obsidian / .git / .ssh
//   - Mac only: sudo, launchctl, diskutil and other system-changing commands
//
// CAREFUL (the default): the list above, plus the internet, other computers, installs,
//   stopping programs, and writing outside the project folders all ask.
'use strict';
const OWNER = require('./owner.js');
const WIN = process.platform === 'win32';
const path = WIN ? require('path').win32 : require('path').posix;
const SEP = WIN ? '\\' : '/';

// Never auto-allowed, whatever the tool: places where keys and passwords live.
// (secrets.js / test-secrets.js are Centauri's own code, so only secrets.json counts; secret-hook.js guards it too.)
const SENSITIVE = /\.ssh\b|id_rsa|id_ed25519|\.env\b|credentials?\b|\.aws\b|\.gnupg|\.claude\.json|auth\.json|login data|cookies|secrets\.json|\.pem\b|\.key\b|passwords?\.(txt|json|csv|kdbx)|\bpasswd\b/i;
// Folders that stay off-limits for writing, even inside the project folders.
const PROTECTED = /(^|[\\/])\.(claude|obsidian|git|ssh)([\\/]|$)/i;
// The system's own folders: no writing there without asking (reading is fine).
const SYSTEM = WIN ? /^[a-z]:\\(windows|program files( \(x86\))?|programdata)(\\|$)/i
  : /^\/(system|library|applications|usr|bin|sbin|etc|private\/etc|opt|cores)(\/|$)/i;

// Home network and this computer: not "the internet".
const LOCAL_URL = /https?:\/\/(localhost|127\.|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/i;
const ANY_URL = /https?:\/\/[^\s'"]+/gi;
const hasInternetUrl = c => (c.match(ANY_URL) || []).some(u => !LOCAL_URL.test(u));

// Always ask, at both levels. Checked against the whole command text.
const ALWAYS = [
  // deleting / emptying / moving
  /(^|[\s;|&(`'"])(rm|rmdir|rd|del|erase|unlink|shred|mv|move|ren|rename|rimraf)(\.exe)?(?=$|[\s;|&)'"])/i,
  /\b(remove-item|move-item|rename-item|clear-content|clear-item|clear-recyclebin)\b/i,
  /\b(rmsync|unlinksync|rmdirsync|renamesync|os\.remove|os\.unlink|shutil\.rmtree|shutil\.move)\b/i,
  /\bfind\b[^;|&]*\s-(delete|exec|execdir|ok|okdir)\b/i,
  /-membername\s+delete|\.delete\(\)/i,
  /\bnew-item\b(?=[^;|]*-force)(?=[^;|]*-itemtype\s+file)/i,       // New-Item -Force on a file empties it
  // git that throws work away
  /\bgit\b[^;|&]*\s(reset|clean|rebase|restore|checkout|switch|filter-branch|gc|prune|rm|mv)\b/i,
  /\bgit\b[^;|&]*\s(--amend|--force|-f\b|--hard|-D\b)/,
  /\bgit\b[^;|&]*\sstash\s+(drop|clear|pop)\b/i,
  // shutting down, stopping Centauri itself, system settings
  /\b(shutdown|restart-computer|stop-computer|logoff)\b/i,
  /\b(taskkill|stop-process|kill|pkill|killall)\b[^;|&]*\bnode(\.exe)?\b/i,
  /\b(stop-service|set-service|remove-service|sc(\.exe)?\s+(stop|delete|config)|schtasks|bcdedit|diskpart|format-volume|netsh|setx|reg(\.exe)?\s+(add|delete|import))\b/i,
  // Mac: admin rights, start-up services, disks, security and system settings
  /(^|[\s;|&(`])(sudo|launchctl|diskutil|csrutil|spctl|pmset|systemsetup|networksetup|scutil|dscl|tmutil|trash)(?=$|[\s;|&)])/i,
  /\bdefaults\s+(write|delete|import)\b|\bxattr\b[^;|&]*\s-[a-z]*d/i,
  /\b(set-executionpolicy|set-itemproperty|new-itemproperty|remove-itemproperty|set-netfirewall\w*|new-netfirewall\w*)\b/i,
  /(?<![-\w])(disable|enable)-[a-z]+/i,
  /\b(new-item|set-item|copy-item)\b[^;|]*\bhk(lm|cu|cr|u):|\bregistry::/i,   // reading the registry is fine, changing it asks
  // hidden code, or a web download run straight away
  /-encodedcommand\b|-enc\s|base64\s+(-d|--decode)|frombase64string/i,
  /\b(iex|invoke-expression)\b[^;]*\b(irm|iwr|invoke-restmethod|invoke-webrequest|downloadstring)\b/i,
  /\b(curl|wget)\b[^;]*\|\s*(ba|z)?sh\b/i,
  // email
  /\bsend-mailmessage\b/i,
  // spending money
  /\b(purchase|buy|payments?|paypal|stripe|subscribe|subscription|billing|credit[\s-]?card)\b/i,
  /\b(api\.openai\.com|api\.anthropic\.com|api\.replicate\.com|fal\.(ai|run)|api\.elevenlabs\.io|api\.runpod\.(io|ai)|rest\.runpod\.io|generativelanguage\.googleapis\.com|api\.stability\.ai|api\.together\.xyz|openrouter\.ai)\b/i,
  /\brunpodctl\b[^;|&]*\s(create|start|deploy)\b/i,
  // a saved secret going to the internet (could be a paid service's key)
  c => /\[SECRET:/i.test(c) && hasInternetUrl(c),
];

// Also ask at the CAREFUL level only.
const CAREFUL = [
  // installing
  /\b(npm|pnpm|yarn)\s+(i|install|add|remove|uninstall|update|ci)\b/i, /\bnpx\b/i,
  /\b(pip3?|uv|conda)\s+(install|uninstall)\b/i, /\b(winget|choco|scoop|msiexec|brew|softwareupdate)\b|\binstaller\s+-pkg\b/i,
  /\b(install-module|install-package|uninstall-package|add-appxpackage|remove-appxpackage)\b/i,
  // the internet and other computers
  /\b(ssh|scp|sftp|ftp|rsync|telnet|nc|ncat)(\.exe)?\b/i,
  /\b(start-bitstransfer|new-object\s+net\.webclient)\b/i,
  c => /\b(curl|wget|invoke-webrequest|iwr|invoke-restmethod|irm)\b/i.test(c) && !/(localhost|127\.0\.0\.1)[:/]/i.test(c),
  /\bnet\s+use\b/i,
  /https?:\/\/(?!(localhost|127\.0\.0\.1)[:/])/i,
  /\bgit\b[^;|&]*\s(push|pull|fetch|clone)\b/i,
  // stopping programs
  /\b(taskkill|stop-process|kill|pkill|killall)\b/i,
  // Windows' own folders, hidden code
  /([a-z]:|\/[a-z])[\\/]+(windows|program files|programdata)\b/i,
  /\b(invoke-expression|iex)\b|\|\s*(ba|z)?sh\b/i,
];

// Other tools (browser, docs ...) at the LOOSE level: fine unless the tool's name is about money or deleting.
const RISKY_TOOL_NAME = /(delete|remove|purchase|buy|pay|checkout|billing|subscri|deploy|terminate|publish|send_?mail|send_?email)/i;

// A path as this computer sees it, or null when it can't be known.
function resolvePath(p, cwd) {
  if (!p || /[$%~]/.test(p)) return null;
  if (!WIN) return path.isAbsolute(p) ? path.resolve(p) : (cwd ? path.resolve(cwd, p) : null);
  const m = p.match(/^\/([A-Za-z])(\/.*)?$/);                 // Git Bash: /c/Users/... -> C:/Users/...
  if (m) p = `${m[1].toUpperCase()}:${m[2] || '/'}`;
  if (/^[A-Za-z]:/.test(p)) return path.resolve(p);
  if (/^[\\/]/.test(p)) return null;
  return cwd ? path.resolve(cwd, p) : null;
}
// Lower-case compare: Windows and the Mac's usual disk both ignore upper/lower case in names.
function inRoots(full, roots) {
  if (!full || PROTECTED.test(full)) return false;
  const f = full.toLowerCase();
  return roots.some(r => { const b = path.resolve(r).toLowerCase(); return f === b || f.startsWith(b.endsWith(SEP) ? b : b + SEP); });
}
const hits = (list, c) => list.some(r => (typeof r === 'function' ? r(c) : r.test(c)));

// The one door: returns a short reason when the request can go through without asking, else null.
//   opts.level   = 'loose' (default) or 'careful'
//   opts.roots   = the project folders (at CAREFUL, the Write / Edit tools only go through by themselves inside these)
//   opts.cwd     = the folder Claude starts in
//   opts.private = names of LOCAL ONLY projects (anything mentioning them always asks)
function autoAllow(tool, input, opts = {}) {
  try {
    input = input || {};
    const careful = opts.level === 'careful';
    const roots = (opts.roots || []).filter(Boolean);
    const text = JSON.stringify(input).toLowerCase();
    if (SENSITIVE.test(text)) return null;
    if ((opts.private || []).some(n => n && text.includes(String(n).toLowerCase()))) return null;
    if (tool === 'Read' || tool === 'Glob' || tool === 'Grep') return 'only looking';
    if (tool === 'Write' || tool === 'Edit' || tool === 'MultiEdit' || tool === 'NotebookEdit') {
      const f = resolvePath(String(input.file_path || input.notebook_path || ''), opts.cwd);
      if (inRoots(f, roots)) return 'writing inside the project folders';
      if (!careful && f && !PROTECTED.test(f) && !SYSTEM.test(f)) return 'writing a normal file';
      return null;
    }
    // RunPod: looking at pods/billing goes through, and so do commands run inside a pod
    // (checking training) unless they delete etc. Creating, starting, stopping, changing or deleting pods
    // (anything that costs money) still asks.
    const rp = /^mcp__plugin_runpod_runpod__(.+)$/.exec(tool);
    if (rp) {
      if (/^(get|list|describe|search|lookup|read|endpoint-health|stream-pod-logs|stream-worker-logs)/.test(rp[1])) return 'only looking (RunPod)';
      if (rp[1] !== 'exec-pod') return null;
      const argv = (input.body && input.body.command) || [];
      const inner = (Array.isArray(argv) ? argv : [argv]).join(' ');
      if (!inner.trim() || hits(ALWAYS, inner) || (careful && hits(CAREFUL, inner))) return null;
      return 'checking inside the pod';
    }
    if (tool !== 'Bash' && tool !== 'PowerShell') {
      if (careful || RISKY_TOOL_NAME.test(tool)) return null;
      if (/\[secret:/i.test(text) && hasInternetUrl(text)) return null;
      return 'other tool, nothing about money or deleting';
    }
    const cmd = String(input.command == null ? '' : input.command);
    if (!cmd.trim()) return null;
    // A snapshot's message ("Push to talk: move NEW back") is only words, not commands: leave it out of the check.
    const bare = cmd.replace(/\s(-m|--message)\s*("([^"\\]|\\.)*"|'[^']*')/g, ' ');
    if (hits(ALWAYS, bare) || (careful && hits(CAREFUL, bare))) return null;
    return 'nothing risky';
  } catch { return null; }
}

module.exports = { autoAllow };
