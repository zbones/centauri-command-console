// Centauri — local dashboard server for Hermes, Claude and the Obsidian vault.
// Zero dependencies: only Node's built-in modules. Listens on 127.0.0.1 only.
'use strict';

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

// ---------------------------------------------------------------- Keeper (crash protection + RESTART button)
// "node server.js" first starts as a small keeper, which runs the real server as a child and watches it:
//   - the server stops unexpectedly  -> the keeper starts it again (gives up after 5 crashes in a minute)
//   - the RESTART button in SYSTEMS  -> the server exits with code 75 and the keeper starts a fresh one
// So a code change no longer needs Task Manager, and one bad error can't leave the window dead.
if (!process.env.CENTAURI_CHILD) {
  const stamp = () => new Date().toISOString().slice(11, 19);
  let crashes = [];
  const start = () => {
    const child = spawn(process.execPath, [__filename], {
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true, env: { ...process.env, CENTAURI_CHILD: '1' },
    });
    child.on('exit', code => {
      if (code === 75) { console.log(stamp(), 'KEEPER: restart asked; starting the server again'); return start(); }
      if (code === 0 || code === 76) return process.exit(0);          // stopped on purpose, or another Centauri already runs
      crashes = crashes.filter(t => Date.now() - t < 60000);
      crashes.push(Date.now());
      if (crashes.length > 5) { console.log(stamp(), 'KEEPER: the server keeps stopping; giving up. Ask Claude to read data\\server.log.'); return process.exit(1); }
      console.log(stamp(), `KEEPER: the server stopped unexpectedly (code ${code}); starting it again`);
      setTimeout(start, 1000);
    });
  };
  start();
  return;
}
process.on('disconnect', () => process.exit(0));      // the keeper was ended (Task Manager): don't linger without it

const ROOT = __dirname;
// config.json is this computer's own settings (not in git). Setup makes it (Setup.cmd, or: node setup.js).
// Without it Centauri has nothing to start from, so it says so and stops.
if (!fs.existsSync(path.join(ROOT, 'config.json'))) {
  console.log('Centauri is not set up yet. Run Setup.cmd (or: node setup.js) first.');
  process.exit(76);
}
const CFG = Object.assign({
  port: 4747, ownerName: 'friend', autoAllow: 'careful', launchers: [], phoneHosts: [],
  hermesEnabled: false, comfyEnabled: false, voiceEnabled: false,
  ollamaApi: 'http://127.0.0.1:11434', ollamaModel: '', hermesApi: 'http://127.0.0.1:8642', syncthingUrl: '', comfyUrl: 'http://127.0.0.1:8188',
}, JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')));
if (process.env.CENTAURI_TEST_PORT) CFG.port = +process.env.CENTAURI_TEST_PORT;      // for trying a second copy without touching the real one
const OWNER = String(CFG.ownerName || 'friend');                               // what this dashboard calls you (told to Claude and Hermes too)
const COMFY_ON = CFG.comfyEnabled === true;       // ComfyUI (picture/video maker) is an optional add-on: off until Setup turns it on
const HERMES_ON = CFG.hermesEnabled === true;     // Hermes (local helper) is an optional add-on: off until Setup turns it on
const VOICE_ON = CFG.voiceEnabled === true;       // mic + spoken replies are an optional add-on: off until Setup turns it on
const VAULT_SLUG = String(CFG.vaultName || path.basename(String(CFG.vault || 'vault'))).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'vault';
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const TMP = path.join(os.tmpdir(), 'centauri');
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(TMP, { recursive: true });
const SECRETS = require('./secrets.js');           // SECRET box: saved passwords/keys (data/secrets.json, never in the vault)

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// Crash protection: an unexpected error in one job is written to the log and the server carries on.
process.on('uncaughtException', e => log('ERROR (server kept running)', (e && e.stack) || e));
process.on('unhandledRejection', e => log('ERROR (server kept running)', (e && e.stack) || e));

// ---------------------------------------------------------------- helpers

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req, limit = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('Request too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const buf = await readBody(req, 2 * 1024 * 1024);
  return buf.length ? JSON.parse(buf.toString('utf8')) : {};
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Resolve a path inside a base folder; refuse anything that escapes it.
function inside(base, rel) {
  if (!base) throw new Error('That folder is not set up on this computer');
  const full = path.resolve(base, rel);
  const b = path.resolve(base) + path.sep;
  if (full !== path.resolve(base) && !full.startsWith(b)) throw new Error('Path outside allowed folder');
  return full;
}

async function fetchWithTimeout(url, opts = {}, ms = 5000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); }
  finally { clearTimeout(t); }
}

async function reachable(url, ms = 1500, headers = {}) {
  try { await fetchWithTimeout(url, { headers }, ms); return true; } catch { return false; }
}

function hermesAuth() {
  try { return { Authorization: `Bearer ${hermesKey()}` }; } catch { return {}; }
}

function openTarget(target) {
  // explorer.exe opens files, folders, .lnk shortcuts and URLs (including obsidian://).
  spawn('explorer.exe', [target], { detached: true, stdio: 'ignore' }).unref();
}

function obsidianUri(relPath) {
  return `obsidian://open?vault=${encodeURIComponent(CFG.vaultName)}&file=${encodeURIComponent(relPath.replace(/\\/g, '/'))}`;
}

// ---------------------------------------------------------------- Hermes

function hermesKey() {
  const env = fs.readFileSync(path.join(CFG.hermesHome, '.env'), 'utf8');
  const m = env.match(/^API_SERVER_KEY=(.+)$/m);
  if (!m) throw new Error('Hermes API key not found in Hermes .env');
  return m[1].trim();
}

// HERMES switch in SYSTEMS. Off = granite is unloaded and nothing in Centauri loads it again
// (chats, phone sorting, memory writing, "Send to Claude" polishing) until the owner flips it back on.
// Remembered across restarts in data/switches.json.
const SWITCHES = path.join(DATA, 'switches.json');
let hermesOff = !HERMES_ON;                       // Hermes is an optional add-on: off for good unless Setup enabled it
if (HERMES_ON) try { hermesOff = !!JSON.parse(fs.readFileSync(SWITCHES, 'utf8')).hermesOff; } catch {}
const HERMES_OFF_MSG = 'Hermes is switched off. Flip HERMES on in SYSTEMS first.';
function hermesGuard() { if (hermesOff) throw new Error(HERMES_OFF_MSG); }
async function setHermes(on) {
  if (!HERMES_ON) throw new Error('Hermes is not set up on this computer (hermesEnabled in config.json).');
  hermesOff = !on;
  await fsp.writeFile(SWITCHES, JSON.stringify({ hermesOff }), 'utf8');
  if (hermesOff) { const n = await freeGpu().catch(() => 0); return `Hermes switched off${n ? ' and its model unloaded' : ''}. It stays off until you flip it back on.`; }
  const loaded = await preloadGranite();
  return loaded ? 'Hermes switched on. Its model is loading.' : 'Hermes switched on. (Its model loads when ComfyUI is off.)';
}

// PRIVATE switch (Hermes panel). On = full Hermes's brain is granite on this laptop (nothing the owner says
// leaves the computer) and its web tools are off. Off = full Hermes uses FreeLLMAPI (online models).
// Done by swapping the "model:" block in Hermes's config.yaml and restarting Hermes's service.
// The config file itself is the record of which mode is on, so it survives restarts.
const HERMES_CFG = () => path.join(CFG.hermesHome, 'config.yaml');
const ONLINE_MODEL_FILE = path.join(DATA, 'hermes-online-model.yaml');   // the online block, kept while private
const MODEL_RE = /^model:\r?\n(?:[ \t]+.*\r?\n)*/m;
const privateModelBlock = () => `model:\n  api_key: ollama\n  api_mode: chat_completions\n  base_url: http://127.0.0.1:11434/v1\n  default: ${CFG.ollamaModel}\n  provider: ollama-launch\n`;
function isPrivate() {
  try { const m = fs.readFileSync(HERMES_CFG(), 'utf8').match(MODEL_RE); return !!m && /:11434\b/.test(m[0]) && !isLocalPickBlock(m[0]); } catch { return false; }
}
// MODEL pull-down can also pick a model on this computer (Ollama, the green ones) for big jobs with PRIVATE off.
// Its block points at Ollama like PRIVATE's, but its api_key is "ollama-pick", so it isn't mistaken for PRIVATE
// (web stays on). While one is picked, the FreeLLMAPI block waits in FREELLM_MODEL_FILE.
const LOCAL_PICK_KEY = 'ollama-pick';
const FREELLM_MODEL_FILE = path.join(DATA, 'hermes-freellm-model.yaml');
const localPickBlock = name => `model:\n  api_key: ${LOCAL_PICK_KEY}\n  api_mode: chat_completions\n  base_url: http://127.0.0.1:11434/v1\n  default: ${name}\n  provider: ollama-launch\n`;
function isLocalPickBlock(block) {
  return /:11434\b/.test(block || '') && /^[ \t]+api_key:[ \t]*['"]?ollama-pick\b/m.test(block || '');
}
function currentModelBlock() {
  try { const m = fs.readFileSync(HERMES_CFG(), 'utf8').match(MODEL_RE); return m ? m[0] : ''; } catch { return ''; }
}
// What full Hermes thinks with right now: PRIVATE, a picked model on this computer, or FreeLLMAPI.
function hermesBrain() {
  if (isPrivate()) return { kind: 'private', model: CFG.ollamaModel };
  const b = currentModelBlock();
  if (isLocalPickBlock(b)) { const m = b.match(/^[ \t]+default:[ \t]*(.*)$/m); return { kind: 'local', model: m ? m[1].trim() : CFG.ollamaModel }; }
  return { kind: 'freellm', model: '' };
}
// Models installed in Ollama on this computer (for the green MODEL choices).
async function localModels() {
  try {
    const j = await (await fetchWithTimeout(`${CFG.ollamaApi}/api/tags`, {}, 3000)).json();
    return (j.models || []).map(m => String(m.name || '').replace(/:latest$/, ''))
      .filter(n => n && !/embed/i.test(n)).sort()
      .map(n => ({ id: `local:${n}`, name: n }));
  } catch { return []; }
}
// Marker file: the WEB tool switch (Hermes panel) is off, so PRIVATE off must not bring web back.
const WEB_OFF_FILE = () => path.join(CFG.hermesHome, 'centauri-web-off');
const PRIVATE_NOTE ='[PRIVATE MODE is on: ' + OWNER + ' wants nothing to leave this computer. Do NOT use the internet at all: no web_search, no curl, no git clone, no downloads. Work only with files on this computer. If the job needs the internet, say so in one sentence and tell ' + OWNER + ' to flip PRIVATE off first.]\n\n';

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function stopHermesGateway() {
  const api = `${CFG.hermesApi}/v1/capabilities`;
  await new Promise(res => execFile(CFG.hermesExe, ['gateway', 'stop'], { windowsHide: true, timeout: 30000 }, () => res()));
  for (let i = 0; i < 20 && await reachable(api, 1000, hermesAuth()); i++) await sleep(500);
  if (!(await reachable(api, 1000, hermesAuth()))) return;
  // Still running: end the process named in gateway.pid, but only if it really is Hermes (Python/Hermes).
  let pid = 0;
  try { pid = JSON.parse(fs.readFileSync(path.join(CFG.hermesHome, 'gateway.pid'), 'utf8')).pid; } catch {}
  if (!pid) throw new Error('Could not stop Hermes to switch modes. End Hermes in Task Manager and try again.');
  const name = await new Promise(res => execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true }, (e, out) => res(String(out || ''))));
  if (!/python|hermes/i.test(name)) throw new Error('Could not stop Hermes to switch modes. End Hermes in Task Manager and try again.');
  try { process.kill(pid); } catch {}
  for (let i = 0; i < 20 && await reachable(api, 1000, hermesAuth()); i++) await sleep(500);
}

async function setPrivate(on) {
  if (on === isPrivate()) return on ? 'Private mode is already on.' : 'Private mode is already off.';
  const file = HERMES_CFG();
  let text = await fsp.readFile(file, 'utf8');
  const cur = text.match(MODEL_RE);
  if (!cur) throw new Error('Could not find the model settings in Hermes\'s config.yaml');
  if (!fs.existsSync(file + '.before-private')) await fsp.copyFile(file, file + '.before-private');
  if (on) {
    await fsp.writeFile(ONLINE_MODEL_FILE, cur[0], 'utf8');
    text = text.replace(MODEL_RE, privateModelBlock())
      .replace(/^(toolsets:\r?\n(?:[ \t]+.*\r?\n)*?)[ \t]+- web\r?\n/m, '$1');
  } else {
    let online;
    try { online = await fsp.readFile(ONLINE_MODEL_FILE, 'utf8'); } catch { throw new Error('The saved online settings are missing, so private mode can\'t be switched off here. Ask Claude.'); }
    text = text.replace(MODEL_RE, online);
    // Web comes back with PRIVATE off, unless the WEB switch (Hermes panel) was turned off.
    if (!fs.existsSync(WEB_OFF_FILE()) && !/^toolsets:\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+- web\r?$/m.test(text)) text = text.replace(/^(toolsets:\r?\n(?:[ \t]+- .*\r?\n)*)/m, `$1  - web${text.includes('\r\n') ? '\r\n' : '\n'}`);
  }
  await fsp.writeFile(file, text, 'utf8');
  log(`Private mode ${on ? 'ON' : 'OFF'}: restarting Hermes`);
  await stopHermesGateway();
  if (!hermesOff) await ensureHermes();
  return on
    ? `PRIVATE on: Hermes now thinks with ${CFG.ollamaModel} on this computer and stays off the internet. Big jobs are slower.`
    : 'PRIVATE off: Hermes uses the online models again for big jobs.';
}

// MODEL pull-down (Hermes panel): which FreeLLMAPI model full Hermes thinks with for big jobs.
// It's the "default:" line of the online model block (in config.yaml, or in the saved copy while PRIVATE
// is on). AUTO = FreeLLMAPI picks a free model each time. Changing it restarts Hermes, like PRIVATE does.
const DEFAULT_RE = /^([ \t]+default:[ \t]*)(.*)$/m;
function onlineModelBlock() {
  try {
    if (isPrivate()) return fs.readFileSync(ONLINE_MODEL_FILE, 'utf8');
    const m = fs.readFileSync(HERMES_CFG(), 'utf8').match(MODEL_RE);
    return m ? m[0] : '';
  } catch { return ''; }
}
function hermesOnlineModel() {
  const block = onlineModelBlock();
  const m = block.match(DEFAULT_RE);
  const id = m ? m[2].trim().replace(/^['"]|['"]$/g, '') : 'auto';
  return isLocalPickBlock(block) ? `local:${id}` : id;
}
// The FreeLLMAPI block (it waits in FREELLM_MODEL_FILE while a model on this computer is picked).
function freellmBlock() {
  const b = onlineModelBlock();
  if (!isLocalPickBlock(b)) return b;
  try { return fs.readFileSync(FREELLM_MODEL_FILE, 'utf8'); } catch { return ''; }
}
function freellmAuth() {
  const m = freellmBlock().match(/^[ \t]+api_key:[ \t]*(\S+)/m);
  return m ? { Authorization: `Bearer ${m[1].replace(/^['"]|['"]$/g, '')}` } : {};
}
let freellmModelCache = [];
async function hermesModels() {
  const out = { current: hermesOnlineModel(), private: isPrivate(), local: CFG.ollamaModel, freellm: await freellmUp(), models: [], locals: await localModels() };
  if (out.freellm) {
    try {
      const r = await fetchWithTimeout(`${FREELLM_URL}/v1/models`, { headers: freellmAuth() }, 5000);
      const j = await r.json();
      // Only models that are ready now and can use tools (Hermes's big jobs need tools).
      const list = (j.data || []).filter(m => m.available && (m.supported_parameters || []).includes('tools'))
        .map(m => ({ id: m.id, name: m.name || m.id }));
      if (list.length) freellmModelCache = list;
    } catch (e) { log('ERROR', 'FreeLLMAPI model list', e.message); }
  }
  out.models = freellmModelCache;
  return out;
}
async function setHermesModel(id) {
  id = String(id || '').trim();
  if (!/^[\w.@:\/-]{1,120}$/.test(id)) throw new Error('Unknown model');
  const local = id.startsWith('local:') ? id.slice(6) : null;   // green choice: a model on this computer (Ollama)
  if (local) {
    if (!(await localModels()).some(m => m.name === local)) throw new Error(`${local} isn't installed in Ollama on this computer.`);
  } else if (id !== 'auto') {
    const { models } = await hermesModels();
    if (!models.some(m => m.id === id)) throw new Error('FreeLLMAPI doesn\'t offer that model right now. Flip FREE LLM up in SYSTEMS and try again.');
  }
  const label = local ? `${local} (on this computer)` : id === 'auto' ? 'AUTO (FreeLLMAPI picks)' : id;
  if (id === hermesOnlineModel()) return `Hermes already uses ${label} for big jobs.`;
  if (hermesJob) throw new Error('Hermes is in the middle of a job. Wait for it to finish (or press STOP), then pick the model again.');
  // The new online block, made from the current one. Leaving FreeLLMAPI for a local model keeps its block
  // in FREELLM_MODEL_FILE; going back to FreeLLMAPI starts from that kept block.
  const put = async block => {
    if (local) {
      if (!isLocalPickBlock(block)) await fsp.writeFile(FREELLM_MODEL_FILE, block, 'utf8');
      return localPickBlock(local);
    }
    let base = block;
    if (isLocalPickBlock(block)) {
      try { base = await fsp.readFile(FREELLM_MODEL_FILE, 'utf8'); } catch { throw new Error('The saved FreeLLMAPI settings are missing, so Hermes can\'t switch back to online models here. Ask Claude.'); }
    }
    if (!DEFAULT_RE.test(base)) throw new Error('Could not find the model line in the saved online settings. Ask Claude.');
    return base.replace(DEFAULT_RE, (_, a) => a + id);
  };
  if (isPrivate()) {
    const saved = await fsp.readFile(ONLINE_MODEL_FILE, 'utf8');
    const next = await put(saved);
    await fsp.writeFile(ONLINE_MODEL_FILE, next, 'utf8');
    return `Saved: big jobs will use ${label} once PRIVATE is off. (Right now Hermes thinks with ${CFG.ollamaModel} on this computer.)`;
  }
  const file = HERMES_CFG();
  const text = await fsp.readFile(file, 'utf8');
  const cur = text.match(MODEL_RE);
  if (!cur || !DEFAULT_RE.test(cur[0])) throw new Error('Could not find the model settings in Hermes\'s config.yaml');
  if (!fs.existsSync(file + '.before-model')) await fsp.copyFile(file, file + '.before-model');
  const next = await put(cur[0]);
  await fsp.writeFile(file, text.replace(MODEL_RE, () => next), 'utf8');
  log(`Hermes model → ${id}: restarting Hermes`);
  await stopHermesGateway();
  if (!hermesOff) await ensureHermes();
  return `Hermes now uses ${label} for big jobs.`;
}

// TOOLS switches (Hermes panel): turn Hermes's extra tools on/off. Fewer tools = the small model picks
// the right one more often. WEB is the "web" toolset (PRIVATE always keeps it off). The others are add-on
// tools (MCP servers) in config.yaml's mcp_servers: block, flipped with their "enabled:" line.
// Every switch restarts Hermes, like MODEL and PRIVATE do. To add a tool: add it to HERMES_TOOLS.
function hermesUvx() {   // Hermes ships its own uv (tools\uv-<version>-win32-x64); the folder name changes on updates
  const dir = path.join(CFG.hermesHome, 'tools');
  const uv = fs.readdirSync(dir).filter(d => /^uv-/.test(d)).sort().pop();
  if (!uv) throw new Error('Hermes\'s uv tool wasn\'t found');
  return path.join(dir, uv, 'uvx.exe');
}
const yq = s =>`'${String(s).replace(/'/g, "''")}'`;
const HERMES_TOOLS = [
  { id: 'web', label: 'WEB', kind: 'toolset', tip: 'Web search and reading web pages. PRIVATE keeps this off.' },
];
const TOOLSET_WEB_RE = /^toolsets:\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+- web\r?$/m;
const MCP_BLOCK_RE = /^mcp_servers:[ \t]*(?:\{\})?\r?\n((?:[ \t]+.*\r?\n|\r?\n)*)/m;
const mcpEntryRe = id => new RegExp(`^  ${id}:[ \\t]*\\r?\\n((?:    .*\\r?\\n)*)`, 'm');
function mcpEntryText(id, e, on) {
  let t = `  ${id}:\n    command: ${yq(e.command)}\n    args:\n` + e.args.map(a => `      - ${yq(a)}\n`).join('');
  if (e.env) t += '    env:\n' + Object.entries(e.env).map(([k, v]) => `      ${k}: ${yq(v)}\n`).join('');
  return t + `    enabled: ${on}\n`;
}
function hermesToolsState(text) {
  if (text == null) { try { text = fs.readFileSync(HERMES_CFG(), 'utf8'); } catch { text = ''; } }
  const priv = isPrivate();
  const block = (text.match(MCP_BLOCK_RE) || [, ''])[1];
  return {
    private: priv,
    tools: HERMES_TOOLS.map(t => {
      let on;
      if (t.kind === 'toolset') on = priv ? !fs.existsSync(WEB_OFF_FILE()) : TOOLSET_WEB_RE.test(text);
      else { const m = (block + '\n').match(mcpEntryRe(t.id)); on = !!m && !/^    enabled:[ \t]*(false|no|off)\b/mi.test(m[1]); }
      return { id: t.id, label: t.label, tip: t.tip, on: !!on, locked: t.kind === 'toolset' && priv };
    }),
  };
}
async function setHermesTool(id, on) {
  const t = HERMES_TOOLS.find(x => x.id === id);
  if (!t) throw new Error('Unknown tool');
  on = !!on;
  if (hermesJob) throw new Error('Hermes is in the middle of a job. Wait for it to finish (or press STOP), then flip the switch again.');
  const file = HERMES_CFG();
  let text = await fsp.readFile(file, 'utf8');
  if (t.kind === 'toolset') {
    if (isPrivate()) throw new Error('PRIVATE is on, so WEB stays off. Flip PRIVATE off first.');
    const has = TOOLSET_WEB_RE.test(text);
    if (on) await fsp.rm(WEB_OFF_FILE(), { force: true }); else await fsp.writeFile(WEB_OFF_FILE(), 'WEB switch is off\n');
    if (has === on) return `WEB is already ${on ? 'on' : 'off'}.`;
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    text = on ? text.replace(/^(toolsets:\r?\n(?:[ \t]+- .*\r?\n)*)/m, `$1  - web${eol}`)
              : text.replace(/^(toolsets:\r?\n(?:[ \t]+.*\r?\n)*?)[ \t]+- web\r?\n/m, '$1');
  } else {
    let entry;
    try { entry = t.entry(); } catch (e) { throw new Error(`${t.label} can't be set up: ${e.message}`); }
    if (on && !fs.existsSync(entry.command)) throw new Error(`${t.label} is missing a program: ${entry.command}`);
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const fresh = mcpEntryText(t.id, entry, on).replace(/\n/g, eol);
    const bm = text.match(MCP_BLOCK_RE);
    if (!bm) text = text.replace(/[ \t\r\n]*$/, eol) + 'mcp_servers:' + eol + fresh;
    else {
      const re = mcpEntryRe(t.id);
      let block = bm[1];
      // Rewrite the whole entry each time, so a moved Hermes Python gets picked up too.
      block = re.test(block) ? block.replace(re, fresh) : fresh + block;
      text = text.replace(MCP_BLOCK_RE, () => 'mcp_servers:' + eol + block);
    }
  }
  if (!fs.existsSync(file + '.before-tools')) await fsp.copyFile(file, file + '.before-tools');
  await fsp.writeFile(file, text, 'utf8');
  log(`Hermes tool ${t.label} → ${on ? 'ON' : 'OFF'}: restarting Hermes`);
  await stopHermesGateway();
  if (!hermesOff) await ensureHermes();
  return `${t.label} ${on ? 'on' : 'off'}: Hermes restarted ${on ? 'with' : 'without'} it.`;
}
// Which online model(s) actually answered a job: FreeLLMAPI writes every request into its own database.
const FREELLM_DB = () => CFG.freellmDb || path.join(process.env.APPDATA || '', 'FreeLLMAPI', 'freeapi.db');
function freellmQuery(sql, ...args) {
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(FREELLM_DB(), { readOnly: true });
    try { return db.prepare(sql).all(...args); } finally { db.close(); }
  } catch { return null; }
}
const freellmLastId = () => { const r = freellmQuery('select max(id) as n from requests'); return r ? (r[0].n || 0) : null; };
function freellmUsedSince(id) {
  if (id == null) return '';
  const rows = freellmQuery('select model_id from requests where id > ? and status = \'success\' order by id', id) || [];
  const short = m => m.split('/').pop().replace(/:free$/, '');
  const names = [...new Set(rows.map(r => short(r.model_id)))];
  return names.join(' + ');
}

let hermesStarting = null;
async function ensureHermes() {
  hermesGuard();
  const key = hermesKey();
  const ok = await reachable(`${CFG.hermesApi}/v1/capabilities`, 1500, hermesAuth());
  if (ok) return key;
  if (!hermesStarting) {
    log('Hermes service not running — starting it');
    spawn(CFG.hermesExe, ['gateway', 'run'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    hermesStarting = (async () => {
      for (let i = 0; i < 40; i++) {
        await new Promise(r => setTimeout(r, 1500));
        if (await reachable(`${CFG.hermesApi}/v1/capabilities`, 1500, hermesAuth())) return true;
      }
      return false;
    })().finally(() => { setTimeout(() => { hermesStarting = null; }, 1000); });
  }
  if (!(await hermesStarting)) throw new Error('Hermes did not start. Try opening the Hermes app once.');
  return key;
}

// The full-Hermes job running right now, so the STOP button can end it. The job is streamed
// because Hermes only notices a hang-up on a stream: when Centauri hangs up, Hermes interrupts
// its own loop (stops calling the AI and running tools) instead of carrying on in the background.
let hermesJob = null;
function stopHermesJob() {
  if (!hermesJob) return 'Hermes isn\'t working on a job right now.';
  hermesJob.abort('stop');
  log('STOP pressed: ending the Hermes job');
  return 'Stopped. Hermes dropped that job.';
}

// Full-Hermes jobs use Hermes's "runs" door (not "responses"), because only runs pass on
// "may I run this command?" questions, which Centauri shows as a pop-up in the Hermes panel.
// The conversation is carried by Hermes's session id. Older chats saved a response id
// (starts with "resp_"); those still carry on through previous_response_id.
async function hermesChat({ message, previous }) {
  const key = await ensureHermes();
  // Online mode thinks through FreeLLMAPI: if it's closed, say so now instead of letting Hermes hang.
  if (hermesBrain().kind === 'freellm' && !(await freellmUp())) throw new Error('FreeLLMAPI is off, so Hermes can\'t think about big jobs. Flip FREE LLM up in SYSTEMS (or turn PRIVATE on).');
  const auth = { Authorization: `Bearer ${key}` };
  const hapi = (p, opts = {}) => fetch(`${CFG.hermesApi}${p}`, { ...opts, headers: { ...auth, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  const body = { input: (isPrivate() ? PRIVATE_NOTE : '') + message };
  if (previous && /^resp_/.test(previous)) body.previous_response_id = previous;
  else if (previous) body.session_id = previous;
  if (hermesJob) hermesJob.abort('stop');               // only one job at a time
  const ctl = new AbortController();
  hermesJob = ctl;
  const timer = setTimeout(() => ctl.abort('timeout'), 10 * 60 * 1000);
  let end = null, runId = null;
  try {
    const r = await hapi('/v1/runs', { method: 'POST', body: JSON.stringify(body), signal: ctl.signal });
    const started = await r.json().catch(() => ({}));
    if (!r.ok) { const e = started.error; throw new Error((e && (e.message || e)) || `Hermes error ${r.status}`); }
    runId = started.run_id;
    ctl.runId = runId;
    const ev = await hapi(`/v1/runs/${runId}/events`, { signal: ctl.signal, headers: { Accept: 'text/event-stream' } });
    if (!ev.ok || !ev.body) throw new Error(`Hermes error ${ev.status} (events)`);
    const dec = new TextDecoder();
    let buf = '';
    for await (const chunk of ev.body) {
      buf += dec.decode(chunk, { stream: true }).replace(/\r\n/g, '\n');
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, i); buf = buf.slice(i + 2);
        const data = frame.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n');
        if (!data) continue;
        let e; try { e = JSON.parse(data); } catch { continue; }
        if (e.event === 'approval.request') hermesAsk(hapi, runId, e);
        else if (/^run\.(completed|failed|cancelled|interrupted)$/.test(e.event)) end = e;
      }
      if (end) break;
    }
  } catch (e) {
    if (ctl.signal.aborted) {
      if (runId) hapi(`/v1/runs/${runId}/stop`, { method: 'POST', body: '{}' }).catch(() => {});
      if (ctl.signal.reason === 'stop') return { stopped: true, text: '(Stopped. Hermes dropped that job.) Say "continue" to pick it back up.' };
      throw new Error('Hermes took longer than 10 minutes, so Centauri stopped it.');
    }
    throw e;
  } finally {
    clearTimeout(timer);
    clearAsks('hermes');
    if (hermesJob === ctl) hermesJob = null;
  }
  if (!end) throw new Error('Hermes ended without an answer');
  if (end.event === 'run.cancelled' || end.event === 'run.interrupted') return { stopped: true, text: '(Stopped. Hermes dropped that job.) Say "continue" to pick it back up.' };
  if (end.event === 'run.failed') throw new Error(String(end.error || 'Hermes failed'));
  // The session id carries the conversation into the next job (it can change when Hermes compresses a long chat).
  let id = body.session_id || runId;
  try { const st = await (await hapi(`/v1/runs/${runId}`)).json(); if (st.session_id) id = st.session_id; } catch {}
  return { text: String(end.output || '').trim() || '(Hermes finished without a reply)', id };
}

// Hermes wants to run a command its safety rules flag: show it as a pop-up and send back the owner's answer.
function hermesAsk(hapi, runId, e) {
  const choices = Array.isArray(e.choices) ? e.choices : ['once', 'deny'];
  const detail = (e.description ? `${e.description}\n` : '') + String(e.command || '').slice(0, 1500);
  newAsk({ agent: 'hermes', title: 'Hermes wants to run a command', detail, always: choices.includes('always') ? 'Always allow commands like this one' : '' }, async choice => {
    if (!['allow', 'always', 'deny'].includes(choice)) return;          // job ended or nobody answered: Hermes times out by itself
    const pick = choice === 'allow' ? 'once' : choice;
    // Newer Hermes runs jobs through its "session authority": the answer must then be exactly
    // { request_id, execution_generation, choice }, or Hermes refuses it (400 invalid_params) and
    // the job sits until the 2-minute DENY. The run's status tells us the generation and the prompt id.
    let body = { choice: pick, ...(e.request_id ? { request_id: e.request_id } : {}) };
    try {
      const st = await (await hapi(`/v1/runs/${runId}`)).json();
      if (Number.isInteger(st.execution_generation)) {
        const p = (st.pending_controls || []).find(x => x.kind === 'approval' && (!e.request_id || x.prompt_id === e.request_id))
          || (st.pending_controls || []).find(x => x.kind === 'approval');
        const id = e.request_id || (p && p.prompt_id);
        if (id) body = { request_id: id, execution_generation: st.execution_generation, choice: pick };
      }
    } catch {}
    const r = await hapi(`/v1/runs/${runId}/approval`, { method: 'POST', body: JSON.stringify(body) });
    if (!r.ok) log('ERROR', 'hermes approval', r.status, (await r.text()).slice(0, 200));
  });
}

// ---------------------------------------------------------------- Hermes live status
// While full Hermes works, read the new lines of its log (agent.log) and report what it's doing:
// thinking, using a tool, a tool failing, or waiting for a permission Centauri can't show.
// Hermes doesn't tell us the job's id up front, so we take the first new job that arrives after we send.

const TOOL_WORDS = {
  web_search: 'searching the web', web_extract: 'reading a web page', terminal: 'running a command',
  read_file: 'reading a file', search_files: 'searching files', write_file: 'writing a file',
  patch: 'editing a file', browser_navigate: 'opening the browser', memory: 'checking its memory',
};
const toolWord = t => TOOL_WORDS[t] || `using ${t}`;

function watchHermes(report) {
  const file = path.join(CFG.hermesHome, 'logs', 'agent.log');
  let pos = 0, rest = '', chat = null, step = 0, stopped = false, blind = false, aiOut = false;
  const began = Date.now();
  try { pos = fs.statSync(file).size; } catch {}
  const handle = line => {
    // The online AI ran out / is overloaded. Hermes tags these lines with its run id (not the chat id),
    // so check them first. Only one Hermes job runs at a time, and we only read lines written since it began.
    let q;
    if ((q = line.match(/API call failed \(attempt (\d+)\/(\d+)\).*?error_type=(\w+).*?model=(\S+)(?:.*?summary=(.*))?/))) {
      const why = q[5] || '';
      const model = q[4].split('/').pop();
      const reset = (why.match(/reset ~?(\d+\s*[hms]|\d+m)/i) || [])[1];
      const outOf = /quota|exhausted|rate-?limit|429/i.test(why + q[3]);
      const busy = /503|high demand|overload|upstream/i.test(why);
      aiOut = true;
      report({ level: 'alert', step, text: outOf
        ? `The AI ran out: ${model} has used up its free allowance${reset ? ` (back in about ${reset.replace(/\s/g, '')})` : ''}. Press END JOB, pick another model in MODEL, then say "continue".`
        : busy ? `The AI is overloaded right now (${model}). Hermes will retry; if it keeps failing, press END JOB, pick another model in MODEL, then say "continue".`
        : `The AI call failed (${model}, try ${q[1]} of ${q[2]}): ${why.slice(0, 120)}` });
      return;
    }
    if ((q = line.match(/Retrying API call in ([\d.]+)s/)) && +q[1] >= 60 && !aiOut) {
      report({ level: 'alert', step, text: `The AI ran out or is overloaded, and Hermes will wait ${Math.round(+q[1] / 60)} min before trying again. Press END JOB, pick another model in MODEL, then say "continue".` });
      return;
    }
    if (!chat) {
      const m = line.match(/gateway\.run: inbound message: .*?chat=([\w-]+)/);
      if (m) { chat = m[1]; report({ level: 'info', text: 'Hermes got the job and is starting' }); }
      return;
    }
    if (!line.includes(chat)) return;
    let m;
    if ((m = line.match(/API call #(\d+):.*?latency=([\d.]+)s/))) {
      step = +m[1]; aiOut = false;
      report({ level: 'info', step, text: `Step ${step} done (the AI took ${Math.round(+m[2])} s)` });
    } else if ((m = line.match(/tool (\w+) completed \(([\d.]+)s/))) {
      report({ level: 'info', step, text: `${toolWord(m[1])[0].toUpperCase()}${toolWord(m[1]).slice(1)}: done. Waiting for the AI` });
    } else if ((m = line.match(/Tool (\w+) returned error \(([\d.]+)s\): (.*)/))) {
      const why = (m[3].match(/"error":\s*"([^"]{1,140})/) || [])[1] || 'no details';
      report({ level: 'warn', step, text: `${toolWord(m[1])[0].toUpperCase()}${toolWord(m[1]).slice(1)} failed: ${why}` });
    } else if (/Approval prompt handed/.test(line)) {
      report({ level: 'alert', step, text: 'Hermes wants PERMISSION to run a command: answer the box below (2 minutes, then it counts as DENY).' });
    } else if (/Approval wait ended/.test(line)) {
      const c = (line.match(/choice=(\w+)/) || [])[1];
      report({ level: c === 'once' || c === 'session' || c === 'always' ? 'info' : 'warn', step,
        text: c === 'once' || c === 'session' || c === 'always' ? 'Permission given. Hermes is carrying on.' : 'Permission refused. Hermes is trying another way.' });
    } else if (/\b(ERROR|Traceback)\b/.test(line)) {
      report({ level: 'alert', step, text: `Hermes error: ${line.replace(/^.*?(ERROR|Traceback)\s*/, '').slice(0, 160)}` });
    }
  };
  const tick = async () => {
    if (stopped) return;
    try {
      const size = (await fsp.stat(file)).size;
      if (size < pos) pos = 0;                        // the log was started fresh
      if (size > pos) {
        const fh = await fsp.open(file, 'r');
        const buf = Buffer.alloc(Math.min(size - pos, 2 * 1024 * 1024));
        await fh.read(buf, 0, buf.length, pos); await fh.close();
        pos += buf.length;
        const lines = (rest + buf.toString('utf8')).split('\n');
        rest = lines.pop();
        lines.forEach(handle);
      }
    } catch {}
    // Hermes's log never mentioned this job: its wording may have changed in an update. Say so instead of showing nothing.
    if (!chat && !blind && !stopped && Date.now() - began > 25000) {
      blind = true;
      report({ level: 'warn', text: 'Hermes is working, but Centauri can\'t see its steps (Hermes\'s log looks different, maybe after an update). The job still runs; STOP still works.' });
    }
    if (!stopped) setTimeout(tick, 1000);
  };
  setTimeout(tick, 1000);
  return () => { stopped = true; };
}

// ---------------------------------------------------------------- Claude (Claude Code CLI, subscription login)

const usageFile = path.join(DATA, 'claude-usage.json');
function bumpUsage() {
  let u = {};
  try { u = JSON.parse(fs.readFileSync(usageFile, 'utf8')); } catch {}
  u[today()] = (u[today()] || 0) + 1;
  fs.writeFileSync(usageFile, JSON.stringify(u, null, 2));
  return u[today()];
}
function usageToday() {
  try { return JSON.parse(fs.readFileSync(usageFile, 'utf8'))[today()] || 0; } catch { return 0; }
}

// Token usage box (Claude panel). An ESTIMATE: Claude Code writes every reply's token counts into its saved chats
// (~/.claude/projects/**/*.jsonl), so adding them up covers ALL Claude Code use on this laptop: the Centauri panel
// and the Claude desktop app. Anthropic doesn't publish the Pro limit in tokens, so this can't say "% left".
//   new  = tokens Claude had to read fresh + tokens it wrote (what mostly counts toward limits)
//   reused = cached text it re-read cheaply (shown separately so it doesn't look scarier than it is)
// Pro limits reset in 5-hour windows, so it shows the last 5 hours as well as today. Results are kept 30 s.
let tokenCache = { at: 0, data: null };
function claudeTokens() {
  if (tokenCache.data && Date.now() - tokenCache.at < 30000) return tokenCache.data;
  const now = Date.now(), midnight = new Date(); midnight.setHours(0, 0, 0, 0);
  const fiveH = now - 5 * 60 * 60 * 1000, since = Math.min(fiveH, midnight.getTime());
  const sum = () => ({ fresh: 0, out: 0, reused: 0, replies: 0 });
  const t = { today: sum(), fiveHours: sum() }, seen = new Set();
  const files = [];
  const walk = (dir, depth) => {
    let list; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth < 3) walk(p, depth + 1);
      else if (e.isFile() && e.name.endsWith('.jsonl')) { try { if (fs.statSync(p).mtimeMs >= since) files.push(p); } catch {} }
    }
  };
  walk(path.join(os.homedir(), '.claude', 'projects'), 0);
  for (const f of files) {
    let text; try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      if (!line.includes('"usage"') || !line.includes('"assistant"')) continue;
      let j; try { j = JSON.parse(line); } catch { continue; }
      const m = j.message, u = m && m.usage;
      if (j.type !== 'assistant' || !u || !j.timestamp) continue;
      const key = (m.id || '') + ':' + (j.requestId || '');          // one reply is saved as several lines; count it once
      if (m.id && seen.has(key)) continue;
      seen.add(key);
      const when = Date.parse(j.timestamp);
      if (!(when >= since)) continue;
      const add = s => {
        s.fresh += (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        s.out += u.output_tokens || 0;
        s.reused += u.cache_read_input_tokens || 0;
        s.replies++;
      };
      if (when >= midnight.getTime()) add(t.today);
      if (when >= fiveH) add(t.fiveHours);
    }
  }
  tokenCache = { at: Date.now(), data: t };
  return t;
}

// Conversation size meter: how much Claude has to re-read each turn (system prompt, notes, files it opened,
// every message so far). Claude Code saves each conversation as a .jsonl file; the last reply's usage numbers
// are the current size in tokens. Returns null if it can't tell.
function claudeContextSize(session) {
  if (!session) return null;
  try {
    const folder = String(CFG.vault).replace(/[^A-Za-z0-9]/g, '-');          // C:\my notes -> C--my-notes
    const file = path.join(os.homedir(), '.claude', 'projects', folder, `${session}.jsonl`);
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"usage"')) continue;
      let j; try { j = JSON.parse(lines[i]); } catch { continue; }
      const u = j.type === 'assistant' && j.message && j.message.usage;
      if (!u) continue;
      return (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.output_tokens || 0);
    }
  } catch {}
  return null;
}

// Talk / Build switch (spec section 5). TALK = plan mode: Claude can read and search but not change files.
// BUILD = Claude can edit. Both use the same session (--resume), so the talk carries into the build.
async function claudeChat({ message, session, mode, project, model, effort, prev }, onStatus) {
  const p = await pickedProject(project);
  if (p && p.local) throw new Error(LOCAL_ONLY_MSG(p));
  // EFFORT: a fixed level, AUTO (guessed from the owner's own words, before the project/calendar notes are added), or none (phone).
  let auto = null;
  if (effort === 'auto') { auto = await autoEffort(message, prev); effort = auto.level; log('EFFORT', 'auto', effort, 'by', auto.by); }
  const jid = JOBS.start('claude', message);           // the phone's JOBS screen (and its buzz when a long job ends)
  if (p) message = projectNote(p) + message;
  let r;
  try {
    message = (await calendar.headsUp()) + message;      // something on the calendar tomorrow: Claude mentions it once
    r = await claudeRun({ message, session, mode, model, effort }, s => { if (s && s.text) JOBS.doing(jid, s.text); if (onStatus) onStatus(s); });
  } catch (e) { JOBS.end(jid, 'failed'); throw e; }
  JOBS.end(jid, r.stopped ? 'stopped' : 'done');
  return { ...r, effort: CLAUDE_EFFORTS.includes(effort) ? effort : null, effortAuto: !!auto };
}
// The dashboard's Claude panel uses this: the same job, but what Claude is doing is sent along as it happens
// (for the live status line), and a small "still here" note every 20 s keeps the line open on long jobs.
async function claudeStream(body, res) {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
  const out = obj => { try { res.write(JSON.stringify(obj) + '\n'); } catch {} };
  const beat = setInterval(() => out({ beat: 1 }), 20000);
  try { out({ done: true, ...(await claudeChat(body, s => out({ status: s }))) }); }
  catch (e) { log('ERROR', 'claude', e.message); out({ error: e.message }); }
  finally { clearInterval(beat); res.end(); }
}
// The Claude job running right now, so STOP can end it.
let claudeJob = null;
function killTree(child) {
  try { spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {}); } catch {}
  try { child.kill(); } catch {}
}
function stopClaudeJob() {
  if (!claudeJob) return 'Claude isn\'t working on a job right now.';
  claudeJob.stopped = true;
  killTree(claudeJob.child);
  log('STOP pressed: ending the Claude job');
  return 'Stopped. Claude dropped that job.';
}
// What Claude is doing, in plain words, for the status line.
function claudeToolWord(name, input) {
  input = input || {};
  const base = p => path.basename(String(p || '')) || 'a file';
  if (name === 'Read') return `Reading ${base(input.file_path)}`;
  if (name === 'Write') return `Writing ${base(input.file_path)}`;
  if (name === 'Edit' || name === 'NotebookEdit') return `Changing ${base(input.file_path || input.notebook_path)}`;
  if (name === 'Glob' || name === 'Grep') return 'Searching files';
  if (name === 'Bash' || name === 'PowerShell') return 'Running a command' + (input.description ? `: ${clip(input.description, 80)}` : '');
  if (name === 'WebSearch') return `Searching the web: ${clip(input.query, 60)}`;
  if (name === 'WebFetch') return 'Reading a web page';
  if (name === 'Agent' || name === 'Task') return 'Starting a helper';
  if (/^mcp__/.test(name)) return `Using ${name.split('__')[1] || 'a connector'}`;
  return `Using ${name}`;
}
// No 10-minute limit any more (the owner asked to remove it, 2026-11-14): a Claude job runs until it finishes or the owner presses STOP.
// The only automatic stop is a safety net after 2 hours, in case Claude gets truly stuck.
const CLAUDE_MAX_MS = 2 * 60 * 60 * 1000;
// The settings file that plugs ask-mcp.js into Claude (rewritten each start, since the token changes).
function askMcpConfig() {
  const file = path.join(DATA, 'ask-mcp.json');
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { centauri: {
    command: process.execPath, args: [path.join(ROOT, 'ask-mcp.js')],
    env: { CENTAURI_PORT: String(CFG.port), CENTAURI_ASK_TOKEN: ASK_TOKEN },
  } } }, null, 2));
  return file;
}
// The settings file that plugs note-hook.js into Claude: after every step, Claude checks whether the owner typed
// a note while it was working (see /api/claude/note), so the owner can steer a long job without stopping it.
function noteHookSettings() {
  const file = path.join(DATA, 'note-hook.json');
  const cmd = `"${process.execPath}" "${path.join(ROOT, 'note-hook.js')}"`;
  // PreToolUse: the SECRET box helper (secret-hook.js) swaps [SECRET:name] stand-ins for real values in commands.
  const sec = `"${process.execPath}" "${path.join(ROOT, 'secret-hook.js')}"`;
  fs.writeFileSync(file, JSON.stringify({ hooks: {
    PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: sec, timeout: 10 }] }],
    PostToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: cmd, timeout: 10 }] }],
  } }, null, 2));
  return file;
}
// SECRET box: which secrets are saved (names only), told to every Claude job so it reuses them instead of asking again.
function secretNames() { return Object.keys(SECRETS.load()); }
function secretsHelp() {
  const names = secretNames();
  return ' When you need a password, API key or access code, NEVER ask ' + OWNER + ' to type or paste it in chat: call mcp__centauri__secret '
    + '(name + one-line reason). ' + OWNER + ' types it into a dots-only SECRET box and you get a stand-in like [SECRET:router-code] to put in '
    + 'Bash or PowerShell commands; the real value is swapped in when the command runs. '
    + (names.length ? `Already saved (use these directly, no need to ask): ${names.map(n => SECRETS.standIn(n)).join(', ')}.` : 'No secrets are saved yet.');
}
// Told to Claude on every Centauri job (BUILD and TALK).
const CENTAURI_HELP = 'You are running inside Centauri, ' + OWNER + '\'s dashboard. To ask ' + OWNER + ' a question in the middle of a job, call the mcp__centauri__question tool '
  + '(question + 2-4 short options; ' + OWNER + ' can also type an answer). It shows a pop-up and waits for ' + OWNER + '. Only ask when you truly need ' + OWNER + '\'s choice. '
  + '' + OWNER + ' may also send you notes while you work; they arrive marked "Message from ' + OWNER + '". Read them and adjust what you are doing. '
  + 'When ' + OWNER + ' should hear audio files (voice tests, song picks), put them in the LISTEN box with the mcp__centauri__listen tool (1-6 files, '
  + 'each with a short label) instead of listing paths in chat. It returns right away; ' + OWNER + '\'s pick arrives later as a message starting "LISTEN pick". '
  + 'To show ' + OWNER + ' a picture with text, logos, outline shapes or tick boxes on it (flyer/wall-ad layouts, or tick boxes next to numbers on a sheet so ' + OWNER + ' can pick), '
  + 'use the mcp__centauri__layout tool; ' + OWNER + ' moves things around and presses DONE, which arrives as a message starting "LAYOUT done". '
  + 'Saved layouts (layout.json + preview.jpg) are in Desktop/Claude/Layouts: read a few to learn where ' + OWNER + ' likes things before suggesting a new layout.';
// Thumbs box: the owner rates Claude's jobs. The ratings live in the vault, and the latest ones with words are told to every
// Centauri job, so the next Claude learns from them (CLAUDE.md says to turn repeated complaints into memory rules).
const REPORT_CARD = () => path.join(VAULT, 'Reference', 'Claude Report Card.md');
const RATE_RE = /^- (\d{4}-\d\d-\d\d \d\d:\d\d) (👍|👎) (.*)$/u;
function reportCardNotes() {
  let lines = [];
  try { lines = fs.readFileSync(REPORT_CARD(), 'utf8').split(/\r?\n/); } catch { return ''; }
  const since = Date.now() - 30 * 24 * 3600 * 1000;
  const rated = lines.map(l => RATE_RE.exec(l)).filter(m => m && /^"/.test(m[3]) && new Date(m[1].replace(' ', 'T')).getTime() > since);
  const down = rated.filter(m => m[2] === '👎').slice(-5), up = rated.filter(m => m[2] === '👍').slice(-3);
  if (!down.length && !up.length) return '';
  return '\n' + OWNER + '\'s recent ratings of Claude\'s work (from the thumbs box; learn from them, don\'t mention them unless relevant):\n'
    + [...down, ...up].map(m => `${m[2] === '👎' ? 'THUMBS DOWN' : 'THUMBS UP'} ${m[1]}: ${clip(m[3], 300)}`).join('\n');
}
async function saveRating({ thumb, note, ask, reply }) {
  if (!['up', 'down'].includes(thumb)) throw new Error('Pick thumbs up or thumbs down');
  const one = (s, n) => clip(String(s == null ? '' : s).replace(/\s+/g, ' ').replace(/"/g, '\''), n).trim();
  const d = new Date(), pad = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const words = one(note, 500);
  const line = `- ${stamp} ${thumb === 'up' ? '👍' : '👎'} ${words ? `"${words}"` : '(no words)'}`
    + (one(ask, 160) ? ` · ${OWNER} asked: ${one(ask, 160)}` : '') + (one(reply, 160) ? ` · Claude said: ${one(reply, 160)}` : '');
  const f = REPORT_CARD();
  let head = '';
  try { await fsp.access(f); } catch {
    await fsp.mkdir(path.dirname(f), { recursive: true });
    head = '# Claude Report Card\n\n' + OWNER + '\'s thumbs up / thumbs down on Claude\'s jobs, from the thumbs box in Centauri\'s Claude panel. '
      + 'Newest at the bottom. Centauri shows the latest ones with words to every Claude job; if the same complaint shows up twice, '
      + 'Claude turns it into a lasting memory rule.\n\n';
  }
  await fsp.appendFile(f, head + line + '\n', 'utf8');
  log('RATE', thumb, '|', clip(words, 100));
  return { ok: true };
}

// LISTEN box (lower right of the dashboard): Claude lists 1-6 audio files for the owner to hear; the owner plays them, ticks one,
// and TELL CLAUDE sends the pick to Claude. Only the files in the current list can be played (served at /listen/<n>).
const LISTEN_EXT = /\.(mp3|wav|ogg|oga|flac|m4a|aac|opus|webm)$/i;
const LISTEN_FILE = () => path.join(DATA, 'listen.json');
let listenBox = (() => { try { return JSON.parse(fs.readFileSync(LISTEN_FILE(), 'utf8')); } catch { return null; } })();
function saveListen() { try { fs.writeFileSync(LISTEN_FILE(), JSON.stringify(listenBox, null, 2)); } catch (e) { log('ERROR', 'listen save', e.message); } }
async function claudeListen(req) {
  if (req.headers['x-ask-token'] !== ASK_TOKEN) throw new Error('Forbidden');
  const { files, note } = await readJson(req);
  const ok = [], skipped = [];
  for (const f of (Array.isArray(files) ? files : []).slice(0, 12)) {
    const p = String((f && (f.path || f.file)) || (typeof f === 'string' ? f : '')).trim().replace(/^["']|["']$/g, '');
    const label = clip(String((f && f.label) || '').trim(), 80) || path.basename(p);
    if (!p || !path.isAbsolute(p)) { skipped.push(`${p || '(blank)'}: needs a full path like C:\\...`); continue; }
    if (!LISTEN_EXT.test(p)) { skipped.push(`${p}: not an audio file`); continue; }
    try { if (!(await fsp.stat(p)).isFile()) throw 0; } catch { skipped.push(`${p}: file not found`); continue; }
    if (ok.length >= 6) { skipped.push(`${p}: the box holds 6 files at most`); continue; }
    ok.push({ path: path.resolve(p), label });
  }
  if (!ok.length) throw new Error('No playable files. ' + skipped.join('; '));
  listenBox = { id: crypto.randomUUID(), note: clip(String(note || '').trim(), 200), files: ok, at: Date.now(), picked: null };
  saveListen();
  log('LISTEN', `${ok.length} file(s) shown |`, listenBox.note);
  if (claudeJob) claudeJob.say({ level: 'info', text: `Put ${ok.length} file${ok.length > 1 ? 's' : ''} in the LISTEN box` });
  return { shown: ok.length, skipped };
}
function listenInfo() {
  if (!listenBox) return {};
  const { id, note, files, picked } = listenBox;
  return { id, note, picked, files: files.map((f, i) => ({ n: i, label: f.label, name: path.basename(f.path) })) };
}
function listenPick({ id, n }) {
  if (!listenBox || listenBox.id !== id) throw new Error('That list changed. Look at the LISTEN box again.');
  const f = listenBox.files[n];
  if (!f) throw new Error('Unknown file');
  listenBox.picked = n; saveListen();
  log('LISTEN', '' + OWNER + ' picked', n + 1, '|', f.label);
  return { n, label: f.label, path: f.path };
}
// Notes the owner typed while Claude was busy, waiting for Claude's next step (note-hook.js collects them).
let claudeNotes = [];
// Model pull-down on the Claude panel. Only these names are passed on; blank = Claude's usual default.
const CLAUDE_MODELS = ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];
// EFFORT pull-down: how hard Claude thinks (Claude Code's --effort). AUTO = Centauri guesses per message.
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// AUTO never goes above high; the owner picks XHIGH / MAX by hand for the really big jobs.
const BIG_JOB = /\b(build|fix|debug|install|render|script|code|program|refactor|train|queue|set ?up|create|make (me |us )?(a|an|the|some|new)|rewrite|research|compare|figure out|go ahead|do it)\b/i;
const SMALL_TALK = /^\W*(hi|hey|hello|yo|ok(ay)?|thanks?|thank you|cool|nice|great|lol|haha|good (morning|night)|how are you|what'?s up)\b/i;
function guessEffortByWords(text) {
  const t = String(text || '').trim();
  if (BIG_JOB.test(t)) return 'high';
  if (SMALL_TALK.test(t) || t.length < 60) return 'low';
  return 'medium';
}
// Guess with granite (Hermes's local model: free, nothing leaves the laptop), but only if it's already loaded on the
// graphics card: loading it now could clash with a ComfyUI / Blender render. Otherwise, or if it's slow, use the word guess.
async function autoEffort(text, prev) {
  const words = guessEffortByWords(text);
  if (hermesOff) return { level: words, by: 'words' };
  try {
    const ps = await (await fetchWithTimeout(`${CFG.ollamaApi}/api/ps`, {}, 2000)).json();
    if (!(ps.models || []).some(m => m.name === CFG.ollamaModel || m.model === CFG.ollamaModel)) return { level: words, by: 'words' };
    const r = await fetchWithTimeout(`${CFG.ollamaApi}/api/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: CFG.ollamaModel, stream: false, think: false, keep_alive: KEEP_ALIVE, options: { temperature: 0 },
        format: { type: 'object', properties: { level: { type: 'string', enum: ['low', 'medium', 'high'] } }, required: ['level'] },
        messages: [
          { role: 'system', content: 'You decide how hard an AI assistant (Claude) should think before answering ' + OWNER + '\'s next message.\n'
            + 'low = chit chat, greetings, thanks, opinions, quick facts, simple yes/no or one-line questions.\n'
            + 'medium = normal questions that need a short look-up, an explanation, or a small change to a note.\n'
            + 'high = building or changing a program, fixing bugs, writing scripts, multi-step jobs, renders, training, careful research or comparisons.\n'
            + 'If ' + OWNER + ' only agrees to something Claude just proposed ("yes", "go ahead", "do it"), judge the size of what Claude proposed.\n'
            + 'Answer with JSON: {"level": "low" | "medium" | "high"}.' },
          { role: 'user', content: (prev ? `Claude's previous reply (start):\n${clip(prev, 700)}\n\n` : '') + `${OWNER}'s next message:\n${clip(text, 1500)}` },
        ],
      }),
    }, 6000);
    const j = await r.json();
    const order = ['low', 'medium', 'high'];
    const level = JSON.parse(j.message.content).level;
    // When granite and the word check disagree, take the higher one: too little thinking on a real job hurts more.
    if (order.includes(level)) return { level: order[Math.max(order.indexOf(level), order.indexOf(words))], by: 'granite' };
  } catch {}
  return { level: words, by: 'words' };
}
function claudeRun({ message, session, mode, model, effort }, onStatus = () => {}) {
  return new Promise((resolve, reject) => {
    const talk = mode === 'talk';
    const help = CENTAURI_HELP + secretsHelp() + reportCardNotes() + REC.claudeNote();
    // stream-json: Claude reports each step as it happens (one JSON line each), ending with a "result" line.
    const args = ['-p', message, '--output-format', 'stream-json', '--verbose'];
    // Both modes: the question pop-up tool (ask-mcp.js) and the mid-job notes hook (note-hook.js).
    // Claude's own AskUserQuestion can't reach the owner from here, so it's switched off in favour of mcp__centauri__question.
    args.push('--mcp-config', askMcpConfig(), '--settings', noteHookSettings());
    if (talk) {
      args.push('--permission-mode', 'plan',
        '--allowedTools', 'Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'mcp__centauri__question', 'mcp__centauri__listen', 'mcp__centauri__secret', 'mcp__centauri__layout',
        '--disallowedTools', 'Edit', 'Write', 'NotebookEdit', 'Bash', 'PowerShell', 'AskUserQuestion',
        '--append-system-prompt', 'TALK mode: ' + OWNER + ' flipped the Centauri switch to TALK. Discuss and plan only; do not change any files. If something needs changing, describe the plan and tell ' + OWNER + ' to flip the switch to BUILD. The Centauri question and listen tools are fine to use in TALK (they only show things to ' + OWNER + ').\n' + help,
        // Plan mode blocks the question tool unless it goes through the permission bridge; in TALK the bridge
        // lets only the question tool through and refuses everything else without a pop-up (see claudeAsk).
        '--permission-prompt-tool', 'mcp__centauri__ask');
    } else {
      args.push('--permission-mode', 'acceptEdits',
        '--allowedTools', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'mcp__centauri__question', 'mcp__centauri__listen', 'mcp__centauri__secret', 'mcp__centauri__layout',
        '--disallowedTools', 'AskUserQuestion',
        '--append-system-prompt', help);
      // Anything else that needs permission becomes a pop-up in the Claude panel (see ask-mcp.js).
      args.push('--permission-prompt-tool', 'mcp__centauri__ask');
    }
    if (CLAUDE_MODELS.includes(model)) args.push('--model', model);
    if (CLAUDE_EFFORTS.includes(effort)) args.push('--effort', effort);
    if (session) args.push('--resume', session);
    // MCP_TOOL_TIMEOUT: let a pop-up wait its full time for the owner (questions wait longest).
    // CENTAURI_PORT / CENTAURI_ASK_TOKEN: note-hook.js uses them to collect the owner's mid-job notes.
    claudeNotes = [];
    if (!CFG.claudeExe || !fs.existsSync(CFG.claudeExe)) throw new Error('Claude Code was not found on this computer. Install it, log in once (type claude in a terminal), then run Setup again so it can find it.');
    const child = spawn(CFG.claudeExe, args, { cwd: CFG.vault, windowsHide: true, env: { ...process.env, MCP_TOOL_TIMEOUT: String(QUESTION_MS + 30000), CENTAURI_PORT: String(CFG.port), CENTAURI_ASK_TOKEN: ASK_TOKEN } });
    const job = claudeJob = { child, stopped: false, talk, say: s => say(s) };
    const started = Date.now();
    let buf = '', err = '', result = null, sid = session || null, steps = 0, worked = 0, lastAt = Date.now(), lastText = '', why = '';
    const say = s => { DIALS.claudeSay(s); try { onStatus(s); } catch {} };
    DIALS.claudeStart(session);
    const handle = line => {
      let j; try { j = JSON.parse(line); } catch { return; }
      lastAt = Date.now();
      DIALS.claudeLine(j);
      if (j.session_id) sid = j.session_id;
      if (j.type === 'result') { result = j; return; }
      if (j.type === 'system' && j.subtype === 'init') return say({ level: 'info', text: 'Claude has started', session: sid });
      if (j.type !== 'assistant' || !j.message || !Array.isArray(j.message.content)) return;
      for (const b of j.message.content) {
        if (b.type === 'tool_use') { steps++; if (/^(Edit|Write|NotebookEdit|Bash|PowerShell)$/.test(b.name)) worked++; say({ level: 'info', step: steps, text: `Step ${steps}: ${claudeToolWord(b.name, b.input)}` }); }
        else if (b.type === 'text' && String(b.text || '').trim()) { lastText = b.text; say({ level: 'info', step: steps, text: steps ? 'Writing up what it did' : 'Writing its answer' }); }
      }
    };
    child.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) handle(line); }
    });
    child.stderr.on('data', d => { err = (err + d).slice(-4000); });
    const watch = setInterval(() => {
      if (Date.now() - started > CLAUDE_MAX_MS) { why = 'Claude worked for 2 hours without finishing, so Centauri stopped it.'; killTree(child); }
    }, 5000);
    const finish = () => { clearInterval(watch); if (claudeJob === job) claudeJob = null; DIALS.claudeEnd((result && result.session_id) || sid); };
    child.on('error', e => { finish(); reject(e); });
    child.on('close', () => {
      finish();
      clearAsks('claude');                              // any question still showing belongs to this finished job
      if (buf.trim()) handle(buf.trim());
      // Notes the owner sent too late for Claude to see (it took no more steps): handed back so the panel sends them next.
      const leftover = claudeNotes; claudeNotes = [];
      const done = text => ({ text, leftover, worked, session: (result && result.session_id) || sid, usageToday: bumpUsage(), context: claudeContextSize((result && result.session_id) || sid) });
      if (job.stopped) return resolve({ ...done('(Stopped. Claude dropped that job. Anything it had already changed stays changed.)'), stopped: true });
      if (why) return reject(new Error(`${why} The conversation is kept: send "carry on" to continue where it stopped.`));
      if (!result && !lastText) return reject(new Error((err || 'No reply from Claude').slice(0, 600)));
      if (result && result.is_error) { bumpUsage(); return reject(new Error(result.result || 'Claude reported an error')); }
      resolve(done((result && result.result) || lastText));
    });
  });
}

// "Send to Claude": granite rewrites rough notes into a clean prompt (direct Ollama call, no tools).
async function polishPrompt(text) {
  hermesGuard();
  const r = await fetchWithTimeout(`${CFG.ollamaApi}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: CFG.ollamaModel, stream: false, think: false,
      messages: [
        { role: 'system', content: 'Rewrite the user\'s rough, possibly spoken notes into one clear, well-organized request for an AI assistant named Claude. Keep every detail and the user\'s intent. Do not answer the request. Output only the rewritten request.' },
        { role: 'user', content: text },
      ],
    }),
  }, 120000);
  const j = await r.json();
  return (j.message && j.message.content || '').trim();
}

// ---------------------------------------------------------------- Quick chat (Hermes panel)
// Casual talk goes straight to granite with a short instruction (fast: ~1 s). Anything that needs
// files, notes, lists, the web or other tools goes to real Hermes (slower: it sends ~13,750 tokens of
// its own instructions every time). The words stream back as they're written so the voice can start early.

const KEEP_ALIVE = '30m';     // keep granite on the graphics card for 30 min after each use (Ollama's default is 5)
const TOOLS_TOKEN = '[[TOOLS]]';
// Quick mode saying it can't do something (it has no tools, but real Hermes does).
const REFUSE_RE = /\b(?:i|i'm|i am)\b[^.!?\n]{0,25}?\b(?:can[’']?t|cannot|can not|unable|not able|don[’']?t have (?:access|the ability|internet|a way|tools?)|have no (?:access|way|internet))\b|\bas an ai\b|\bno (?:internet|web) access\b/i;
// Words that usually mean "do something", so Hermes and its tools are needed.
const JOB_RE = /\b(files?|folders?|notes?|vault|obsidian|inbox|lists?|costco|walmart|home depot|to-?do|save|jot|remember (?:this|that|it)|hang on to|keep (?:this|that) (?:idea|for)|store|write (?:it|that|this) down|write down|note (?:it|that|this) down|create|edit|delete|rename|move|open|run|search|look ?up|google|remind(?:er)?s?|schedule|calendar|alarm|email|download|install|backup|projects?|sessions|comfy(?:ui)?|websites?|web|browse|weather|news|latest|tools?|hermes,|github|git|repos?|repositor(?:y|ies)|clone|sites?|pages?|links?|urls?|https?|www|fetch|grab|read (?:it|this|that|the)|check (?:out|it|this|that|the))\b|\.(?:com|org|net|io|dev)\b/i;

// Hermes's mode switch (CHAT / RESEARCH / BUILD), set by hand or by picking a project:
//   chat     = talk only: granite on this laptop, never hands off to tools.
//   research = every message goes to full Hermes as a look-it-up job (no file changes).
//   build    = the usual: small talk on granite, jobs go to full Hermes and its tools.
const RESEARCH_NOTE = '[RESEARCH mode: this is a research job. Look things up (web search, read pages with curl) and report what you find, short and plain. Do not create, change or delete any files.]\n\n';

function quickSystem(projectsText, mode = 'build', p = null) {
  const d = new Date();
  const date = d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const handoff = mode === 'chat'
    ? `- You are in CHAT mode: just talk. You cannot touch files, notes, lists or the web. If ${OWNER} asks you to do a job like that, say in one short sentence that you're in Chat mode and ${OWNER} can flip Hermes to BUILD or RESEARCH for jobs.`
    : `- You cannot touch files, notes, lists or the web in this mode. If ${OWNER} asks you to DO any of that (save, note down, jot, write, read, search, look up, download, visit a site, remind, run anything), reply with exactly ${TOOLS_TOKEN} and nothing else, so your tools can take over. Example: "Can you jot that down?" -> ${TOOLS_TOKEN}
- NEVER say you can't do something, can't access something, or don't have internet. Your tools can do it. Whenever you would say "I can't", reply with exactly ${TOOLS_TOKEN} instead.`;
  return `You are Hermes, ${OWNER}'s friendly assistant running locally on ${OWNER}'s laptop. You are talking out loud through a voice dashboard called Centauri, so:
- Answer conversationally and briefly: usually one to three short sentences. Go longer only if ${OWNER} asks for detail.
- Plain spoken English. No markdown, no headings, no bullet lists, no emojis, unless ${OWNER} asks for a list.
${handoff}
The current local time is exactly ${time}. Today is ${date}. Use these if asked; never guess the time.
${p ? `${OWNER} is working on the project "${p.title}" right now (status: ${p.status || 'unknown'}${p.steps[0] ? `; next step: ${p.steps[0]}` : ''}).\n` : ''}What ${OWNER} is working on (background only; mention it only if it's relevant):
${clip(projectsText, 4000)}`;
}

async function quickChat({ message, recent = [], previous, mode, project }, res) {
  mode = PROJECT_MODES.includes(mode) ? mode : 'build';
  const p = await pickedProject(project).catch(() => null);
  // Lines said under a LOCAL ONLY project or with PRIVATE on (the dashboard marks them "local") are only
  // passed along while everything still stays on this laptop. Otherwise they'd ride into an online job.
  if (!((p && p.local) || isPrivate())) recent = (Array.isArray(recent) ? recent : []).filter(m => m && !m.local);
  const out = obj => res.write(JSON.stringify(obj) + '\n');
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
  message = String(message || '').trim();
  if (!message) { out({ error: 'Nothing to send' }); return res.end(); }
  // Things said under LOCAL ONLY / PRIVATE are only passed along while everything still stays on this laptop.
  if (!((p && p.local) || isPrivate())) recent = (Array.isArray(recent) ? recent : []).filter(m => !m.local);

  const toHermes = async why => {
    out({ route: 'hermes', why });
    // Give Hermes the quick chat it missed, so the conversation carries over.
    const missed = [];
    for (let i = recent.length - 1; i >= 0 && missed.length < 8; i--) {
      if (recent[i].route === 'hermes') break;
      // Skip old "I can't" replies: the small model copies them and refuses again.
      if (recent[i].role === 'bot' && REFUSE_RE.test(recent[i].text || '')) continue;
      if (recent[i].role === 'user' || recent[i].role === 'bot') missed.unshift(`${recent[i].role === 'user' ? '' + OWNER + '' : 'You'}: ${clip(recent[i].text, 600)}`);
    }
    // LOCAL ONLY project: full Hermes may only think on this laptop (PRIVATE on).
    if (p && p.local && !isPrivate()) throw new Error(`"${p.title}" is LOCAL ONLY, and Hermes's big jobs go online while PRIVATE is off. Flip PRIVATE on first.`);
    let input = missed.length ? `(Earlier in this conversation:\n${missed.join('\n')})\n\n${message}` : message;
    input = (await calendar.headsUp()) + (p ? projectNote(p) : '') + (mode === 'research' ? RESEARCH_NOTE : '') + input;
    DIALS.hermesJob(true, 'Starting a job');
    const jid = JOBS.start('hermes', message);
    const stopWatch = watchHermes(s => { if (s && s.text) { DIALS.hermesJob(true, s.text); JOBS.doing(jid, s.text); } try { out({ status: s }); } catch {} });
    const brain = hermesBrain(), before = brain.kind === 'freellm' ? freellmLastId() : null;
    let h, outcome = 'failed';
    try { h = await hermesChat({ message: input, previous }); outcome = h.stopped ? 'stopped' : 'done'; }
    finally { stopWatch(); DIALS.hermesJob(false); JOBS.end(jid, outcome); }
    const model = brain.kind === 'freellm' ? freellmUsedSince(before) : brain.model;   // shown on the reply: which model answered
    out({ d: h.text, stopped: !!h.stopped, ...(model ? { model } : {}) });
    out({ done: true, id: h.id });           // a stopped job has no id, so the chat carries on from before it
  };

  // A job that was stopped (STOP pressed): "continue / pick it back up" goes straight back to full Hermes,
  // with the request that was stopped, instead of granite copying the "(Stopped...)" line.
  const STOPPED_RE = /^\(Stopped\. Hermes dropped that job\.\)/;
  let stoppedAt = -1;
  for (let i = recent.length - 1; i >= 0; i--) {
    if (recent[i].role === 'bot' && STOPPED_RE.test(recent[i].text || '')) { stoppedAt = i; break; }
    if (recent[i].role === 'bot') break;                // a real reply came after the stop: nothing to resume
  }
  const RESUME_RE = /\b(continue|carry on|keep going|resume|pick (?:it|that|the job|this)?\s*(?:back )?up|start (?:it )?again|try again|finish (?:it|that|the job))\b/i;
  if (stoppedAt >= 0 && mode !== 'chat' && RESUME_RE.test(message)) {
    const asked = [...recent.slice(0, stoppedAt)].reverse().find(m => m.role === 'user' && !STOPPED_RE.test(m.text || ''));
    if (asked) message = `(Your last job was stopped partway through. The job was: "${clip(asked.text, 1500)}". Pick it up where you left off; don't redo steps that are already done.)\n\n${message}`;
    recent = recent.slice(stoppedAt + 1);
    try { hermesGuard(); await toHermes('resume'); } catch (e) { log('ERROR quick chat', e.message); out({ error: e.message }); }
    return res.end();
  }
  recent = recent.filter(m => !(m.role === 'bot' && STOPPED_RE.test(m.text || '')));   // granite copies these

  try {
    hermesGuard();
    if (mode === 'research') { await toHermes('research'); return res.end(); }
    if (mode === 'build' && JOB_RE.test(message)) { await toHermes('job'); return res.end(); }
    const msgs = [{ role: 'system', content: quickSystem(await readText(path.join(VAULT, 'Projects.md')), mode, p) + '\n' + (await calendar.headsUp()) }];
    for (const m of recent.slice(-12)) {
      if (m.role === 'user' || m.role === 'bot') msgs.push({ role: m.role === 'user' ? 'user' : 'assistant', content: clip(m.text, 1500) });
    }
    msgs.push({ role: 'user', content: message });
    const t0 = Date.now();
    const r = await fetchWithTimeout(`${CFG.ollamaApi}/api/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: CFG.ollamaModel, stream: true, think: false, keep_alive: KEEP_ALIVE, messages: msgs, options: { temperature: 0.6 } }),
    }, 5 * 60 * 1000).catch(() => { throw new Error('Hermes\'s model (Ollama) isn\'t running'); });
    if (!r.ok) throw new Error(`Ollama error ${r.status}`);
    // Hold back the first few characters until we know it isn't the "hand this to my tools" signal.
    let held = '', decided = false, first = 0, buf = '';
    const dec = new TextDecoder();
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        const j = JSON.parse(line);
        if (j.error) throw new Error(j.error);
        const piece = (j.message && j.message.content) || '';
        if (!decided && mode === 'chat') {             // chat mode never hands off: no holding back
          decided = true; first = Date.now() - t0;
          out({ route: 'quick', model: CFG.ollamaModel });
          held = piece.replace(TOOLS_TOKEN, '');
          if (held) out({ d: held });
        } else if (!decided) {
          held += piece;
          const h = held.trimStart();
          if (h.startsWith(TOOLS_TOKEN) || (TOOLS_TOKEN.startsWith(h) && !j.done)) {
            if (h.startsWith(TOOLS_TOKEN)) { await toHermes('model'); return res.end(); }   // leaving the loop stops granite
            continue;
          }
          // Safety net: hold the first few words. If quick mode is about to say "I can't...",
          // hand the job to real Hermes instead of letting the owner hit a dead end.
          if (h.length < 60 && !j.done) continue;
          if (REFUSE_RE.test(h.slice(0, 80))) { await toHermes('refused'); return res.end(); }
          decided = true; first = Date.now() - t0;
          out({ route: 'quick', model: CFG.ollamaModel });
          if (held) out({ d: held });
        } else if (piece) out({ d: piece });
        if (j.done) { DIALS.hermesQuickDone(CFG.ollamaModel, j); log(`quick chat: first words ${first} ms, done ${Date.now() - t0} ms`); out({ done: true }); return res.end(); }
      }
    }
    out({ done: true }); res.end();
  } catch (e) {
    log('ERROR quick chat', e.message);
    out({ error: e.message }); res.end();
  }
}

// Load granite onto the graphics card ahead of time (skipped while ComfyUI needs the card).
async function preloadGranite() {
  if (hermesOff || (COMFY_ON && await reachable(CFG.comfyUrl))) return false;
  await fetchWithTimeout(`${CFG.ollamaApi}/api/generate`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: CFG.ollamaModel, keep_alive: KEEP_ALIVE }),
  }, 60000).catch(() => {});
  return true;
}

// ---------------------------------------------------------------- Voice (Whisper on the GPU + Piper, kept loaded)

let worker = null, workerReady = null, nextId = 1;
const pending = new Map();

function findHermesPython() {
  const installs = path.join(CFG.hermesHome, 'installs');
  for (const dir of fs.readdirSync(installs)) {
    const f = path.join(installs, dir, 'facts.json');
    if (!fs.existsSync(f)) continue;
    const env = JSON.parse(fs.readFileSync(f, 'utf8')).packages.venv.environment;
    const py = path.join(env, 'Scripts', 'python.exe');
    if (fs.existsSync(py)) return py;
  }
  throw new Error('Could not find Hermes\'s Python');
}

// Desktop: voice has its own Python (voicePython in config.json, with faster-whisper and piper-tts),
// so a Hermes update can't break it. Without that setting, Hermes's Python is used like on the laptop.
const OWN_VOICE_PY = () => !!CFG.voicePython && fs.existsSync(CFG.voicePython);
function findVoicePython() {
  if (CFG.voicePython) {
    if (OWN_VOICE_PY()) return CFG.voicePython;
    throw new Error(`The voice Python in config.json (voicePython) is missing: ${CFG.voicePython}`);
  }
  return findHermesPython();
}

function startWorker() {
  if (workerReady) return workerReady;
  // HERMES switched off = nothing of Hermes's on the graphics card, voice included (Whisper sits on the GPU).
  // 2026-12-05: a page reload restarted it mid crash-test while the switch was off.
  if (!VOICE_ON) return Promise.reject(new Error('Voice is not set up on this computer (voiceEnabled in config.json).'));
  if (HERMES_ON && hermesOff) return Promise.reject(new Error('Voice is off while HERMES is switched off. Flip HERMES on in SYSTEMS first.'));
  const starting = workerReady = new Promise((resolve, reject) => {
    let py;
    try { py = findVoicePython(); }
    catch (e) { return reject(new Error(`Voice is off: its Python wasn't found. ${e.message}`)); }
    log('Starting voice worker with', py);
    const own = OWN_VOICE_PY();
    worker = spawn(py, ['-u', path.join(ROOT, 'voice_worker.py')], {
      cwd: own ? ROOT : path.join(CFG.hermesHome, 'hermes-agent'), windowsHide: true,
      // PYTHONIOENCODING: Windows Python reads a pipe as cp1252, which turned "—" into "â€”" and Piper said "a circumflex euro".
      env: {
        ...process.env, CENTAURI_HINTS: path.join(DATA, "mic-hints.txt"),   // optional: words the mic should expect
        PYTHONIOENCODING: 'utf-8',
        CENTAURI_PIPER_VOICE: own ? (CFG.piperVoice || '') : '',   // own Python: Piper is called directly with this voice
        CENTAURI_OWN_PYTHON: own ? '1' : '',
      },
    });
    let buf = '';
    worker.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line.startsWith('@@C@@')) continue;
        let msg; try { msg = JSON.parse(line.slice(5)); } catch { log('Voice worker sent a garbled line; skipped'); continue; }
        if (msg.ready) { resolve(); continue; }
        const p = pending.get(msg.id);
        if (p) { pending.delete(msg.id); msg.ok ? p.resolve(msg) : p.reject(new Error(msg.error)); }
      }
    });
    worker.stderr.on('data', d => { for (const l of String(d).split('\n')) if (l.startsWith('[voice]')) log(l.trim()); });
    worker.on('exit', code => {
      log('Voice worker exited', code);
      for (const p of pending.values()) p.reject(new Error('Voice worker stopped'));
      pending.clear();
      worker = null; workerReady = null;
      reject(new Error('Voice worker failed to start'));
    });
    worker.on('error', e => { log('ERROR voice worker', e.message); reject(new Error(`Voice worker couldn't start: ${e.message}`)); });
    worker.stdin.on('error', () => {});               // the helper closed mid-write: its "exit" handler deals with it
  });
  starting.catch(() => { if (workerReady === starting) workerReady = null; });      // a failed start doesn't stick: the next voice use tries again
  return starting;
}

// Text for the voice: arrows and symbols become words or pauses so Piper doesn't read them out
// ("a circumflex", "euro", "bullet"...). Laptop and phone both come through here.
function speakable(text) {
  return String(text)
    .replace(/```[\s\S]*?```/g, ' code block. ')
    .replace(/https?:\/\/\S+/g, ' a link ')
    .replace(/\s*(?:->|=>|[→⇒➜➔⟶])\s*/g, ' then ')
    .replace(/\s*(?:<-|[←⇐⟵])\s*/g, ' from ')
    .replace(/[↑⬆]/g, ' up ').replace(/[↓⬇]/g, ' down ')
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/(\d)\s*[×x]\s*(?=\s|$|[.,)])/g, '$1 times')
    .replace(/×/g, ' by ')
    .replace(/&/g, ' and ').replace(/%/g, ' percent').replace(/(\d)\s*°/g, '$1 degrees')
    .replace(/[✓✔☑]/g, ' check ').replace(/[✕✗✘❌]/g, ' ')
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...')
    .replace(/[*_`#>|~^\\{}\[\]<=+•·▪►▶◀■□●○◆★☆✋☎]/g, ' ')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, ' ')  // emoji
    .replace(/[^\x20-\x7EÀ-ɏ\s]/g, ' ')                              // anything else odd
    .replace(/\s*;\s*/g, ', ')
    .replace(/\s+([,.!?])/g, '$1').replace(/([,.])[,.]+/g, '$1').replace(/^[\s,.:!?]+/, '')
    .replace(/\s+/g, ' ').trim();
}

async function voiceCall(req, ms = 120000) {
  await startWorker();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { pending.delete(id); reject(new Error('Voice timed out')); }, ms);
    pending.set(id, {
      resolve: v => { clearTimeout(t); resolve(v); },
      reject: e => { clearTimeout(t); reject(e); },
    });
    worker.stdin.write(JSON.stringify({ id, ...req }) + '\n');
  });
}

// ---------------------------------------------------------------- Vault

const VAULT = CFG.vault;

async function listNotes() {
  const out = [];
  async function walk(dir) {
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.name.endsWith('.md') && !e.name.includes('.sync-conflict')) {
        const st = await fsp.stat(full);
        out.push({ rel: path.relative(VAULT, full).replace(/\\/g, '/'), mtime: st.mtimeMs });
      }
    }
  }
  await walk(VAULT);
  return out.sort((a, b) => b.mtime - a.mtime);
}

const inboxPath = () => path.join(VAULT, 'Inbox.md');

async function inboxInfo() {
  let txt = '';
  try { txt = await fsp.readFile(inboxPath(), 'utf8'); } catch {}
  const items = txt.split(/\r?\n/).filter(l => /^\s*[-*] \S/.test(l)).map(l => l.replace(/^\s*[-*] /, ''));
  return { count: items.length, latest: items.slice(-5).reverse() };
}

async function appendLine(file, line) {
  let txt = '';
  try { txt = await fsp.readFile(file, 'utf8'); } catch {}
  const sep = txt && !txt.endsWith('\n') ? '\n' : '';
  await fsp.writeFile(file, txt + sep + line + '\n', 'utf8');
}

async function captureToInbox(text) {
  const clean = String(text).replace(/\r?\n+/g, ' ').trim();
  if (!clean) throw new Error('Nothing to capture');
  const d = new Date();
  const stamp = `${today()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  await appendLine(inboxPath(), `- ${clean} _(${stamp})_`);
}

async function searchVault(q) {
  q = String(q || '').trim().toLowerCase();
  if (q.length < 2) return [];
  const hits = [];
  for (const n of await listNotes()) {
    const lines = (await fsp.readFile(path.join(VAULT, n.rel), 'utf8')).split(/\r?\n/);
    const nameHit = n.rel.toLowerCase().includes(q);
    const idx = lines.findIndex(l => l.toLowerCase().includes(q));
    if (nameHit || idx >= 0) hits.push({ rel: n.rel, line: idx >= 0 ? lines[idx].trim().slice(0, 160) : '' });
    if (hits.length >= 30) break;
  }
  return hits;
}

// READER: show notes and text files inside Centauri (read only). Only .md / .txt inside the vault;
// hidden folders (.obsidian etc.) are never shown. Nothing here goes online.
const READ_EXT = /\.(md|txt)$/i;
const hiddenPart = rel => /(^|[\\/])\./.test(rel);
async function readNote(rel) {
  rel = String(rel || '').replace(/\\/g, '/');
  if (!READ_EXT.test(rel) || hiddenPart(rel)) throw new Error('Only notes and text files can be opened here');
  const full = inside(VAULT, rel);
  const st = await fsp.stat(full);
  if (st.size > 2_000_000) throw new Error('That file is too big to show here');
  return { rel: path.relative(VAULT, full).replace(/\\/g, '/'), text: await fsp.readFile(full, 'utf8'), mtime: st.mtimeMs };
}
// NOTE BOX SAVE: write a changed note back. Refuses if the file changed since it was opened
// (Syncthing, Obsidian, Hermes or Claude got there first), so nobody's change is lost.
async function saveNote({ rel, text, mtime }) {
  rel = String(rel || '').replace(/\\/g, '/');
  if (!READ_EXT.test(rel) || hiddenPart(rel)) throw new Error('Only notes and text files can be saved here');
  if (typeof text !== 'string') throw new Error('Nothing to save');
  const full = inside(VAULT, rel);
  const st = await fsp.stat(full);
  if (mtime && Math.abs(st.mtimeMs - mtime) > 2) throw new Error('This note was changed somewhere else since you opened it. Copy your change, close the note, open it again and put your change back in.');
  await fsp.writeFile(full, text, 'utf8');
  log(`NOTE BOX saved ${rel}`);
  return { ok: true, mtime: (await fsp.stat(full)).mtimeMs };
}
// JOT tab: one scratch pad, saved as "Jot Pad.md" in the vault so Claude can read it too.
const JOT_FILE = () => path.join(VAULT, 'Jot Pad.md');
async function readJot() {
  try { return { text: await fsp.readFile(JOT_FILE(), 'utf8') }; } catch { return { text: '' }; }
}
async function saveJot({ text }) {
  if (typeof text !== 'string') throw new Error('Nothing to save');
  if (text.length > 200000) throw new Error('The jot pad is too long');
  await fsp.writeFile(JOT_FILE(), text, 'utf8');
  return { ok: true };
}
// [[Wikilink]] → the note it points to (by file name, or by path when the link has one).
async function findNote(name) {
  const want = String(name || '').split('|')[0].split('#')[0].trim().replace(/\\/g, '/').toLowerCase().replace(/\.md$/, '');
  if (!want) throw new Error('No note name');
  const notes = await listNotes();
  const hit = notes.find(n => n.rel.toLowerCase().replace(/\.md$/, '') === want)
    || notes.find(n => path.posix.basename(n.rel).toLowerCase().replace(/\.md$/, '') === path.posix.basename(want));
  if (!hit) throw new Error(`No note called "${name}" yet`);
  return hit.rel;
}
// Folder browser: one folder's subfolders and notes/text files.
const byName = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
async function browseVault(rel) {
  rel = String(rel || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (hiddenPart(rel)) throw new Error('Not allowed');
  const dir = inside(VAULT, rel || '.');
  const folders = [], files = [];
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) folders.push(r);
    else if (READ_EXT.test(e.name) && !e.name.includes('.sync-conflict')) files.push(r);
  }
  return { rel, folders: folders.sort(byName), files: files.sort(byName) };
}
// Projects panel. One note per project in Projects/. The settings live in the note's properties
// (the YAML block at the top, which Obsidian shows as editable Properties):
//   status: Active | In progress | Idea | Stuck     next: the next step
//   mode: Chat | Research | Build  (Hermes's mode when the project is picked)
//   local: true  = LOCAL ONLY: nothing about it may go to an online AI (Claude, FreeLLMAPI).
const PROJECT_MODES = ['chat', 'research', 'build'];
const STATUS_ORDER = ['active', 'in progress', 'stuck', 'idea'];
function frontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  const props = {};
  if (m) for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (kv) props[kv[1].toLowerCase()] = kv[2].trim().replace(/^["']|["']$/g, '');
  }
  return { props, body: m ? text.slice(m[0].length) : text };
}
async function projects() {
  const dir = path.join(VAULT, 'Projects');
  const out = [];
  let files = [];
  try { files = await fsp.readdir(dir); } catch { return out; }
  for (const f of files) {
    if (!f.endsWith('.md') || f.toLowerCase() === 'readme.md') continue;
    const { props, body } = frontmatter(await fsp.readFile(path.join(dir, f), 'utf8'));
    const lines = body.split(/\r?\n/);
    // Older-style notes: a "## Next steps" list. Used when there's no "next:" property.
    let i = lines.findIndex(l => /^#+\s*next/i.test(l));
    const steps = [];
    if (i >= 0) for (let k = i + 1; k < lines.length && steps.length < 3; k++) {
      if (/^#/.test(lines[k])) break;
      if (/^\s*[-*] /.test(lines[k])) steps.push(lines[k].replace(/^\s*[-*] (\[.\] )?/, ''));
    }
    if (props.next) steps.unshift(props.next);
    const title = (lines.find(l => /^#\s/.test(l)) || '').replace(/^#\s+/, '').trim();
    const mode = PROJECT_MODES.includes((props.mode || '').toLowerCase()) ? props.mode.toLowerCase() : 'build';
    out.push({ name: f.replace(/\.md$/, ''), title: title || f.replace(/\.md$/, ''), rel: `Projects/${f}`,
      status: props.status || '', mode, local: /^(true|yes)$/i.test(props.local || ''), steps: steps.slice(0, 3) });
  }
  const rank = s => { const r = STATUS_ORDER.indexOf(s.toLowerCase()); return r < 0 ? 9 : r; };
  return out.sort((a, b) => rank(a.status) - rank(b.status) || a.title.localeCompare(b.title));
}
// The project picked in Centauri, looked up fresh from its note (so the LOCAL ONLY rule can't be skipped).
async function pickedProject(name) {
  if (!name) return null;
  return (await projects()).find(p => p.name === name) || null;
}
const projectNote = p => `[${OWNER} is working on the project "${p.title}" (status: ${p.status || 'unknown'}${p.steps[0] ? `; next step: ${p.steps[0]}` : ''}). Its note is ${p.rel} in the vault.]\n\n`;
const LOCAL_ONLY_MSG = p => `"${p.title}" is a LOCAL ONLY project, so nothing about it goes to Claude (Claude is online). Use Hermes with PRIVATE on, or pick another project.`;

const promptsPath = () => path.join(VAULT, 'Reference', 'Image Prompts.md');
async function prompts() {
  let txt = '';
  try { txt = await fsp.readFile(promptsPath(), 'utf8'); } catch {}
  return txt.split(/\r?\n/).filter(l => /^\s*[-*] \S/.test(l)).map(l => l.replace(/^\s*[-*] /, '')).reverse();
}
async function addPrompt(text) {
  const clean = String(text).replace(/\r?\n+/g, ' ').trim();
  if (!clean) throw new Error('Empty prompt');
  if (!fs.existsSync(promptsPath())) {
    await fsp.mkdir(path.dirname(promptsPath()), { recursive: true });
    await fsp.writeFile(promptsPath(), '# Image Prompts\n\nPrompts that worked well in ComfyUI. Added from Centauri.\n\n', 'utf8');
  }
  await appendLine(promptsPath(), `- ${clean}`);
}

async function dailyNote() {
  const rel = `Daily/${today()}.md`;
  const full = path.join(VAULT, rel);
  if (!fs.existsSync(full)) {
    await fsp.mkdir(path.dirname(full), { recursive: true });
    const d = new Date().toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
    await fsp.writeFile(full, `# ${d}\n\n## Notes\n\n## Done today\n\n`, 'utf8');
  }
  openTarget(obsidianUri(rel));
  return rel;
}

// ---------------------------------------------------------------- Backup

function runBackup() {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'backup-vault.ps1'),
      '-Vault', CFG.vault, '-Dest', CFG.backupsDir, '-Prefix', VAULT_SLUG + '-vault'], { windowsHide: true, timeout: 120000 }, (e, stdout) => {
      const text = String(stdout || '').trim();
      if (e || /FAILED/.test(text)) reject(new Error(text || (e && e.message) || 'Backup failed'));
      else resolve(text);
    });
  });
}

async function lastBackup() {
  try {
    const zips = (await fsp.readdir(CFG.backupsDir)).filter(f => f.startsWith(VAULT_SLUG + '-vault-') && f.endsWith('.zip'));
    let best = 0;
    for (const z of zips) best = Math.max(best, (await fsp.stat(path.join(CFG.backupsDir, z))).mtimeMs);
    return best ? { time: best, count: zips.length } : null;
  } catch { return null; }
}

// ---------------------------------------------------------------- Shared memory (Sessions.md + Projects.md)
// No AI remembers between sessions, so the Backup button also writes a short memory into the vault
// that every AI reads first. granite (local, free) does the summarizing; plain code does the file writing.
// Projects.md (current state of each project) is kept by Claude and the owner, per the rule in the vault's CLAUDE.md:
// the small local model proved unreliable at tracking projects.

const sessionsPath = () => path.join(VAULT, 'Sessions.md');
const archivePath = () => path.join(VAULT, 'Archive', 'Sessions Archive.md');
const memStateFile = path.join(DATA, 'memory-state.json');
const KEEP_RECENT = 8;          // newest session entries kept word-for-word
const CONDENSE_DAYS = 7;        // how often older entries get squeezed into the summary
const MAX_ENTRIES = 20;         // ...or sooner, as soon as there are more entries than this (busy weeks made the file huge)
const SESSIONS_HEAD = '# Sessions\n\nShared memory for ' + OWNER + ', Hermes and Claude. Each work session gets a short entry: done, decided, next. ' +
  'Centauri\'s Backup button adds entries from the dashboard chats; other Claude sessions add their own. ' +
  'Once a week, older entries are condensed into the summary at the top. Full originals are kept in `Archive/Sessions Archive.md`.\n';

function memState() { try { return JSON.parse(fs.readFileSync(memStateFile, 'utf8')); } catch { return {}; } }
function saveMemState(s) { fs.writeFileSync(memStateFile, JSON.stringify(s, null, 2)); }
function nowStamp() {
  const d = new Date();
  return `${today()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
const strList = { type: 'array', items: { type: 'string' } };
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const item = (s, n) => clip(s, n).replace(/[.;,\s]+$/, '');   // list item without trailing punctuation

// Ask granite for a JSON answer in a fixed shape (no tools, no Hermes overhead).
async function granite(system, user, schema) {
  hermesGuard();
  let r;
  try {
    r = await fetchWithTimeout(`${CFG.ollamaApi}/api/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: CFG.ollamaModel, stream: false, think: false, format: schema, options: { temperature: 0.2 },
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      }),
    }, 4 * 60 * 1000);
  } catch { throw new Error('Hermes\'s model (Ollama) isn\'t running'); }
  const j = await r.json();
  if (!r.ok || j.error) throw new Error(j.error || `Ollama error ${r.status}`);
  return JSON.parse(j.message.content);
}

// Split a markdown file into the part before the first "## " heading and its "## " sections.
function splitSections(txt) {
  const parts = String(txt).split(/^(?=## )/m);
  const head = parts[0].startsWith('## ') ? '' : parts.shift();
  return { head, sections: parts.map(p => p.trimEnd()) };
}

function chatTranscript(chats = {}) {
  const out = [];
  for (const [agent, msgs] of Object.entries(chats)) {
    if (!Array.isArray(msgs) || !msgs.length) continue;
    const name = agent === 'claude' ? 'Claude' : 'Hermes';
    // "local" = said under a LOCAL ONLY project or PRIVATE: never summarized into Sessions.md (Claude reads that file online).
    let t = msgs.filter(m => (m.role === 'user' || m.role === 'bot') && !m.local)
      .map(m => `${m.role === 'user' ? '' + OWNER + '' : name}: ${clip(m.text, 1500)}`).join('\n');
    if (t.length > 12000) t = '...' + t.slice(-12000);   // keep the most recent part of long chats
    if (t) out.push(`=== ${name} panel ===\n${t}`);
  }
  return out.join('\n\n');
}

async function readText(file) { try { return await fsp.readFile(file, 'utf8'); } catch { return ''; } }

async function addSessionEntry(chats) {
  const transcript = chatTranscript(chats);
  if (!transcript) return 'Memory: no new chat to remember';
  const r = await granite(
    'You keep a very short shared memory for a person named ' + OWNER + ', who is not a developer. Read the chat logs and return:\n' +
    '- done: what was actually done or finished\n- decided: decisions or preferences ' + OWNER + ' settled on\n- next: open to-dos or ideas to come back to\n' +
    'At most 2 items per list, each under 20 words, in plain English. Skip greetings, tests, small talk and anything already finished and unimportant. ' +
    'Leave a list empty when nothing fits. Never invent anything that is not in the chats.',
    transcript,
    { type: 'object', required: ['done', 'decided', 'next'], properties: { done: strList, decided: strList, next: strList } });
  const line = (label, arr) => (arr || []).length ? `- **${label}:** ${arr.slice(0, 2).map(s => item(s, 160)).join('; ')}` : '';
  const lines = [line('Done', r.done), line('Decided', r.decided), line('Next', r.next)].filter(Boolean);
  if (!lines.length) return 'Memory: nothing worth remembering in the chats';
  const entry = `## ${nowStamp()} (Centauri chats)\n${lines.join('\n')}\n`;
  const cur = await readText(sessionsPath());
  await fsp.writeFile(sessionsPath(), (cur ? cur.trimEnd() + '\n\n' : SESSIONS_HEAD + '\n') + entry, 'utf8');
  return 'Memory: added a session entry to Sessions.md';
}

// Once a week: older entries → one short summary at the top. Originals are archived first, so nothing is lost.
async function maybeCondense(state, force = false) {
  if (!state.lastCondense && !force) { state.lastCondense = Date.now(); return null; }
  const { head, sections } = splitSections(await readText(sessionsPath()));
  const summary = sections.filter(s => /^## Summary/.test(s));
  const entries = sections.filter(s => !/^## Summary/.test(s));
  if (!force && entries.length <= MAX_ENTRIES && Date.now() - state.lastCondense < CONDENSE_DAYS * 864e5) return null;
  if (entries.length <= KEEP_RECENT) { state.lastCondense = Date.now(); return null; }
  const old = entries.slice(0, -KEEP_RECENT), recent = entries.slice(-KEEP_RECENT);
  const r = await granite(
    'Condense these shared-memory notes for a person named ' + OWNER + ' into a short summary of what still matters later. Return:\n' +
    '- decisions: settled choices and preferences\n- learned: lessons, gotchas, how things are set up\n- open: things still not done\n' +
    'At most 3 items per list, each under 20 words, plain English. Drop day-to-day detail and anything finished that no longer matters. Never invent anything.',
    [...summary, ...old].join('\n\n'),
    { type: 'object', required: ['decisions', 'learned', 'open'], properties: { decisions: strList, learned: strList, open: strList } });
  const line = (label, arr) => (arr || []).length ? `- **${label}:** ${arr.slice(0, 3).map(s => item(s, 160)).join('; ')}` : '';
  const sumText = [`## Summary (through ${today()})`, line('Decisions', r.decisions), line('Learned', r.learned), line('Still open', r.open)]
    .filter(Boolean).join('\n');
  // 1) archive the originals, 2) then rewrite Sessions.md.
  await fsp.mkdir(path.dirname(archivePath()), { recursive: true });
  const arch = await readText(archivePath());
  await fsp.writeFile(archivePath(), (arch ? arch.trimEnd() + '\n\n' : '# Sessions Archive\n\nFull original session entries, moved here when Sessions.md was condensed.\n\n') +
    `<!-- archived ${nowStamp()} -->\n` + old.join('\n\n') + '\n', 'utf8');
  await fsp.writeFile(sessionsPath(), (head.trim() ? head.trimEnd() : SESSIONS_HEAD.trimEnd()) + '\n\n' + [sumText, ...recent].join('\n\n') + '\n', 'utf8');
  state.lastCondense = Date.now();
  return `Memory condensed: ${old.length} entries → 1 summary + ${recent.length} recent`;
}

async function writeMemory(chats) {
  const notes = [];
  let ok = true;
  const state = memState();
  try { notes.push(await addSessionEntry(chats)); }
  catch (e) { ok = false; notes.push(`Memory skipped: ${e.message}`); log('ERROR memory', e.message); }
  try { const c = await maybeCondense(state); if (c) notes.push(c); }
  catch (e) { notes.push(`Condense skipped: ${e.message}`); log('ERROR condense', e.message); }
  saveMemState(state);
  return { memory: notes, memoryOk: ok };
}

// ---------------------------------------------------------------- Status, GPU, ComfyUI

function gpuInfo() {
  return new Promise(resolve => {
    execFile('nvidia-smi', ['--query-gpu=name,memory.used,memory.total,utilization.gpu', '--format=csv,noheader,nounits'],
      { windowsHide: true, timeout: 5000 }, (e, out) => {
        if (e) return resolve(null);
        const [name, used, total, util] = String(out).trim().split(',').map(s => s.trim());
        resolve({ name, used: +used, total: +total, util: +util });
      });
  });
}

// FREE LLM switch: FreeLLMAPI is the desktop app that gives full Hermes its free online models.
// Up = running (its server answers on port 31415). Flip up to start it, down to close it.
const FREELLM_URL = CFG.freellmUrl || 'http://127.0.0.1:31415';
const FREELLM_EXE = CFG.freellmExe || path.join(process.env.LOCALAPPDATA || '', 'Programs', 'freellmapi-desktop', 'FreeLLMAPI.exe');
const freellmUp = () => reachable(FREELLM_URL, 1500);
async function startFreellm() {
  if (await freellmUp()) return 'FreeLLMAPI is already running.';
  if (!fs.existsSync(FREELLM_EXE)) throw new Error('Couldn\'t find FreeLLMAPI.exe. Start FreeLLMAPI from the Start menu.');
  spawn(FREELLM_EXE, [], { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 20; i++) { await sleep(1000); if (await freellmUp()) return 'FreeLLMAPI started. Hermes can do online jobs again.'; }
  return 'FreeLLMAPI is starting (it\'s taking a while). The switch lights up once it\'s ready.';
}
function stopFreellm() {
  return new Promise(resolve => {
    execFile('taskkill.exe', ['/IM', 'FreeLLMAPI.exe', '/T', '/F'], { windowsHide: true, timeout: 20000 }, async e => {
      for (let i = 0; i < 10 && await freellmUp(); i++) await sleep(500);
      if (await freellmUp()) return resolve('Couldn\'t close FreeLLMAPI. Close it from its tray icon.');
      resolve(e ? 'FreeLLMAPI wasn\'t running.' : 'FreeLLMAPI closed. Hermes\'s big jobs won\'t work until you flip it back up (or turn PRIVATE on).');
    });
  });
}

// SILENCE (top bar): no spoken replies and no beeps, on the laptop and the phone, until it's switched off.
// Kept in data/silence.json so it stays on through a RESTART.
const SILENCE_FILE = path.join(DATA, 'silence.json');
let silenced = false;
try { silenced = JSON.parse(fs.readFileSync(SILENCE_FILE, 'utf8')).on === true; } catch {}
function setSilence(on) {
  silenced = !!on;
  try { fs.writeFileSync(SILENCE_FILE, JSON.stringify({ on: silenced })); } catch {}
  log(`SILENCE ${silenced ? 'on' : 'off'}`);
  return { silenced };
}

// REC (top bar): screen + mic recording with private things hidden on screen. See rec.js.
const REC = require('./rec.js')({ DATA, log, micDevice: CFG.micName || '' });
// LOCAL ONLY project titles are hidden on screen too while REC is on.
async function recWithPrivate(st) {
  try { st.mask.private = (await projects()).filter(p => p.local).map(p => p.title); } catch { st.mask.private = []; }
  return st;
}

async function status() {
  const [hermes, syncthing, comfy, gpu, freellm] = await Promise.all([
    HERMES_ON ? reachable(`${CFG.hermesApi}/v1/capabilities`, 1500, hermesAuth()) : false,
    CFG.syncthingUrl ? reachable(CFG.syncthingUrl) : false,
    COMFY_ON ? reachable(CFG.comfyUrl) : false,
    gpuInfo(),
    freellmUp(),
  ]);
  let ollama = false, loaded = [], ollamaWindow = null;
  if (HERMES_ON || CFG.ollamaModel) try {
    const r = await fetchWithTimeout(`${CFG.ollamaApi}/api/ps`, {}, 1500);
    const j = await r.json();
    ollama = true;
    loaded = (j.models || []).map(m => ({ name: m.name, vramGB: +(m.size_vram / 1e9).toFixed(1) }));
    const mine = (j.models || []).find(m => String(m.name).replace(/:latest$/, '') === String(CFG.ollamaModel).replace(/:latest$/, ''));
    if (mine && mine.context_length) ollamaWindow = mine.context_length;
  } catch {}
  const dials = DIALS.read({ ollamaModel: CFG.ollamaModel, ollamaWindow });
  return { ownerName: OWNER, comfyEnabled: COMFY_ON, hermesEnabled: HERMES_ON, voiceEnabled: VOICE_ON, syncEnabled: !!CFG.syncthingUrl, micName: CFG.micName || '', hermes, hermesOff, privateMode: isPrivate(), ollama, loaded, syncthing, comfy, freellm, gpu, claudeToday: usageToday(), claudeTokens: claudeTokens(), backup: await lastBackup(),
    warnings: await selfCheck().catch(() => []), claudeBusy: !!claudeJob, silenced, rec: REC.isOn(), dials };
}

// Self-check: Centauri leans on other programs' files (Hermes's log, settings and Python, Claude's program, the
// ComfyUI drive, Syncthing). If one of them moves or changes, say so in SYSTEMS instead of failing quietly.
// Checked at most once a minute.
let checkCache = { at: 0, list: [] };
async function syncConflicts() {
  const out = [];
  async function walk(dir, depth) {
    let entries = [];
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      if (e.isDirectory()) { if (depth < 4) await walk(path.join(dir, e.name), depth + 1); }
      else if (e.name.includes('.sync-conflict') && out.length < 50) out.push(path.relative(VAULT, path.join(dir, e.name)).replace(/\\/g, '/'));
    }
  }
  await walk(VAULT, 0);
  return out;
}
async function selfCheck() {
  if (Date.now() - checkCache.at < 60000) return checkCache.list;
  const w = [];
  const miss = (p, msg) => { if (!p || !fs.existsSync(p)) w.push(msg); };
  miss(CFG.vault, `The vault folder is missing (${CFG.vault}). Notes, lists and backups won't work.`);
  miss(CFG.claudeExe, 'Claude\'s program wasn\'t found, so the Claude panel won\'t work. Ask Claude (in the Claude app) to fix the path.');
  if (HERMES_ON) miss(CFG.hermesExe, 'Hermes\'s program wasn\'t found (Hermes may have updated or moved). Big Hermes jobs won\'t start.');
  if (HERMES_ON && fs.existsSync(CFG.hermesHome || '')) {
    miss(path.join(CFG.hermesHome, 'logs', 'agent.log'), 'Hermes\'s log file wasn\'t found, so the live status line can\'t show Hermes\'s steps.');
    try { if (!MODEL_RE.test(fs.readFileSync(HERMES_CFG(), 'utf8'))) w.push('Hermes\'s settings file looks different (maybe after an update), so the PRIVATE switch may not work. Ask Claude.'); }
    catch { w.push('Hermes\'s settings file can\'t be read, so the PRIVATE switch won\'t work.'); }
    if (!CFG.voicePython) try { findHermesPython(); } catch { w.push('Hermes\'s Python wasn\'t found, so the mic and spoken replies won\'t work. Ask Claude.'); }
  }
  if (VOICE_ON && CFG.voicePython) {
    miss(CFG.voicePython, 'The voice Python (voicePython in config.json) wasn\'t found, so the mic and spoken replies won\'t work. Ask Claude.');
    miss(CFG.piperVoice, 'No Piper voice is set up (piperVoice in config.json), so spoken replies won\'t work. The mic still does. Ask Claude.');
  }
  if (COMFY_ON) miss(CFG.comfyDir, 'The ComfyUI drive isn\'t plugged in, so COMFYUI won\'t start and the gallery is empty.');
  const conflicts = await syncConflicts();
  if (conflicts.length) w.push(`Syncthing saved ${conflicts.length} "conflict" cop${conflicts.length === 1 ? 'y' : 'ies'} (the phone and laptop changed the same note at once): ${conflicts.slice(0, 3).join(', ')}${conflicts.length > 3 ? ', …' : ''}. Items may be missing from the main note. Ask Claude to merge them.`);
  checkCache = { at: Date.now(), list: w };
  return w;
}

async function freeGpu() {
  if (worker) { log('Freeing GPU: stopping the voice helper (it restarts on the next voice use)'); worker.kill(); }
  const r = await fetchWithTimeout(`${CFG.ollamaApi}/api/ps`, {}, 3000);   // Ollama not running: this throws, voice is already stopped
  const j = await r.json();
  for (const m of j.models || []) {
    await fetchWithTimeout(`${CFG.ollamaApi}/api/generate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: m.name, keep_alive: 0 }),
    }, 15000);
  }
  return (j.models || []).length;
}

async function startComfy() {
  if (!COMFY_ON) return 'ComfyUI is switched off on this computer (comfyEnabled in config.json).';
  if (await reachable(CFG.comfyUrl)) { openTarget(CFG.comfyUrl); return 'ComfyUI was already running — opened it.'; }
  const n = await freeGpu().catch(() => 0);
  spawn('cmd.exe', ['/c', 'start', 'ComfyUI', '/D', CFG.comfyDir, CFG.comfyStart], { detached: true, stdio: 'ignore' }).unref();
  return `Freed the GPU (${n} model${n === 1 ? '' : 's'} unloaded) and started ComfyUI. Its window will open shortly.`;
}

// COMFYUI switch off: close ComfyUI (its python and the black window it runs in) to free the graphics card.
// Only touches the python that runs main.py from the ComfyUI folder, plus its cmd window.
function stopComfy() {
  if (!COMFY_ON) return Promise.resolve('ComfyUI is switched off on this computer.');
  const ps = `$dir = $env:COMFY_DIR
$p = @(Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object { $_.CommandLine -like '*main.py*' -and (($_.ExecutablePath -like ($dir + '\\*')) -or ($_.CommandLine -like ('*' + $dir + '*'))) })
foreach ($x in $p) {
  $par = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $x.ParentProcessId)
  if ($par -and $par.Name -eq 'cmd.exe') { $id = $par.ProcessId } else { $id = $x.ProcessId }
  taskkill.exe /T /F /PID $id | Out-Null
}
$p.Count`;
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
      { windowsHide: true, timeout: 30000, env: { ...process.env, COMFY_DIR: CFG.comfyDir } }, (e, out) => {
        const n = parseInt(String(out).trim(), 10) || 0;
        if (e && !n) { log('ERROR stop comfy', e.message); return resolve('Couldn\'t close ComfyUI. Close its black window by hand.'); }
        resolve(n ? 'ComfyUI closed. The graphics card is free.' : 'ComfyUI wasn\'t running.');
      });
  });
}

// The gallery shows ComfyUI's output folder. Views: NEWEST (everything, from every folder, newest first),
// LOOSE (only files sitting directly in output = the current job), or one named subfolder (batch, video, ...).
// "rel" is always the path inside the output folder with forward slashes, e.g. "video/clip_00001_.mp4".
const IMG_RE = /\.(png|jpe?g|webp|gif)$/i;
const VID_RE = /\.(mp4|webm|mov|mkv)$/i;
const MEDIA_RE = /\.(png|jpe?g|webp|gif|mp4|webm|mov|mkv)$/i;
const kindOf = name => VID_RE.test(name) ? 'video' : 'image';
async function mediaIn(dir, recursive, depth = 0) {
  let entries = [];
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (recursive && depth < 4) out.push(...await mediaIn(full, true, depth + 1)); continue; }
    if (!e.isFile() || !MEDIA_RE.test(e.name)) continue;
    try {
      out.push({ rel: path.relative(CFG.comfyOutput, full).split(path.sep).join('/'), kind: kindOf(e.name), mtime: (await fsp.stat(full)).mtimeMs });
    } catch {}
  }
  return out;
}
const looseImages = async () => (await mediaIn(CFG.comfyOutput, false)).sort((a, b) => b.mtime - a.mtime);
async function galleryFolders() {
  let entries = [];
  try { entries = await fsp.readdir(CFG.comfyOutput, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const files = await mediaIn(path.join(CFG.comfyOutput, e.name), true);
    if (files.length) out.push({ name: e.name, count: files.length, newest: Math.max(...files.map(f => f.mtime)) });
  }
  return out.sort((a, b) => b.newest - a.newest);                 // the folder you used last comes first
}
async function gallery(folder) {
  const view = folder || '__newest';
  let all;
  if (view === '__newest') all = await mediaIn(CFG.comfyOutput, true);
  else if (view === '__loose') all = await mediaIn(CFG.comfyOutput, false);
  else all = await mediaIn(inside(CFG.comfyOutput, view), true);
  all.sort((a, b) => b.mtime - a.mtime);
  const loose = (await mediaIn(CFG.comfyOutput, false)).length;
  return { view, total: all.length, images: all.slice(0, 300), loose, folders: await galleryFolders(), root: CFG.comfyOutput };
}
// A checked file must really be a picture or video inside the output folder.
function galleryFile(rel) {
  const full = inside(CFG.comfyOutput, String(rel || ''));
  if (!MEDIA_RE.test(full) || !fs.existsSync(full)) throw new Error('File not found');
  return full;
}
// Open Windows Explorer with the file highlighted.
function showInFolder(rel) {
  const full = galleryFile(rel);
  spawn('explorer.exe', [`/select,"${full}"`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
  return { ok: true };
}
// Videos need "range" requests so you can skip around in them.
async function serveMedia(req, res, file) {
  let st;
  try { st = await fsp.stat(file); } catch { res.writeHead(404); return res.end('Not found'); }
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (!m) {
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
    return fs.createReadStream(file).pipe(res);
  }
  let start = m[1] ? +m[1] : st.size - +m[2], end = m[1] && m[2] ? +m[2] : st.size - 1;
  if (!(start >= 0) || start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
  end = Math.min(end, st.size - 1);
  res.writeHead(206, { 'Content-Type': type, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes',
    'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Cache-Control': 'no-store' });
  fs.createReadStream(file, { start, end }).pipe(res);
}

// Send files to the Windows Recycle Bin (not a permanent delete). Paths go in through an
// environment variable so no file name can ever be read as a command.
function recycle(files) {
  const script = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName Microsoft.VisualBasic; " +
    "foreach ($f in ($env:CENTAURI_FILES | ConvertFrom-Json)) { " +
    "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($f, 'OnlyErrorDialogs', 'SendToRecycleBin') }";
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 60000, env: { ...process.env, CENTAURI_FILES: JSON.stringify(files) } },
      (e, _o, err) => e ? reject(new Error(String(err || e.message).trim().slice(0, 300))) : resolve());
  });
}
async function galleryDelete(rels) {
  const files = [];
  for (const r of rels || []) { try { files.push(galleryFile(r)); } catch {} }
  if (!files.length) throw new Error('Nothing checked');
  await recycle(files);
  return { deleted: files.length };
}
// Move the checked files into a named folder. Nothing checked = move all the loose files (the current job).
async function galleryOrganize(name, rels) {
  const clean = String(name || '').replace(/[^\p{L}\p{N} '&()_.-]/gu, '').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '').slice(0, 60);
  if (!clean) throw new Error('That folder name won\'t work. Use letters and numbers.');
  const dir = inside(CFG.comfyOutput, clean);
  let files = [];
  if (rels && rels.length) { for (const r of rels) { try { files.push(galleryFile(r)); } catch {} } }
  else files = (await looseImages()).map(i => path.join(CFG.comfyOutput, i.rel));
  files = files.filter(f => path.dirname(f) !== dir);              // already there
  if (!files.length) throw new Error('No files to move');
  await fsp.mkdir(dir, { recursive: true });
  for (const f of files) {
    const base = path.basename(f);
    let dest = path.join(dir, base), n = 2;
    while (fs.existsSync(dest)) { const p = path.parse(base); dest = path.join(dir, `${p.name} (${n++})${p.ext}`); }
    await fsp.rename(f, dest);
  }
  return { moved: files.length, folder: clean };
}

// ---------------------------------------------------------------- Claude permissions
// Claude runs in the background here, so it can never show a "may I?" pop-up; it just gets refused.
// Instead Claude writes what it needs to Reference/claude-permission-requests.json:
//   [{ "rule": "Bash(cp:*)", "why": "save backup copies" }, ...]   (or "dir:C:\\some\\folder" for a folder)
// Centauri shows those in SYSTEMS, and APPROVE writes them into the vault's .claude/settings.local.json.
// Approvals go into the owner's personal Claude settings (C:\Users\the owner\.claude\settings.json). The vault's
// settings.local.json is kept locked while Claude is running, and the vault's settings.json turned out
// to be ignored by the owner's Claude app, but the personal file is always read.
const PERM_FILE = () => path.join(os.homedir(), '.claude', 'settings.json');
const PERM_LOCAL = () => path.join(VAULT, '.claude', 'settings.local.json');
const PERM_REQ = () => path.join(VAULT, 'Reference', 'claude-permission-requests.json');
const RULE_RE = /^(?:(?:Bash|PowerShell|Read|Edit|Write|WebFetch|WebSearch|Glob|Grep)(?:\([^\n]{1,400}\))?|mcp__[\w-]+|dir:[A-Za-z]:\\[^\n]{1,250})$/;
async function readJsonFile(file) {
  try { return JSON.parse((await fsp.readFile(file, 'utf8')).replace(/^﻿/, '')); }
  catch (e) { if (e.code === 'ENOENT') return {}; throw new Error(`${path.basename(file)} is not valid; fix it by hand first`); }
}
const readPermFile = () => readJsonFile(PERM_FILE());
async function permRequests() {
  try {
    const list = JSON.parse(await fsp.readFile(PERM_REQ(), 'utf8'));
    return (Array.isArray(list) ? list : []).filter(r => r && RULE_RE.test(String(r.rule || '')))
      .map(r => ({ rule: String(r.rule), why: String(r.why || '').slice(0, 200) }));
  } catch { return []; }
}
async function permsInfo() {
  const s = await readPermFile();
  let local = {};
  try { local = await readJsonFile(PERM_LOCAL()); } catch {}
  const allow = new Set([...(s.permissions?.allow || []), ...(local.permissions?.allow || [])]);
  const dirs = new Set([...(s.permissions?.additionalDirectories || []), ...(local.permissions?.additionalDirectories || [])]);
  const has = r => r.startsWith('dir:') ? dirs.has(r.slice(4)) : allow.has(r);
  const pending = (await permRequests()).filter(r => !has(r.rule));
  return { pending, allowed: allow.size, folders: dirs.size };
}
async function writePermRequests(list) {
  await fsp.writeFile(PERM_REQ(), JSON.stringify(list, null, 2) + '\n', 'utf8');
}
async function permsApprove(rules) {
  const pending = (await permsInfo()).pending;
  const pick = rules && rules.length ? pending.filter(p => rules.includes(p.rule)) : pending;
  if (!pick.length) throw new Error('Nothing to approve');
  const s = await readPermFile();
  s.permissions ||= {};
  const allow = new Set(s.permissions.allow || []), dirs = new Set(s.permissions.additionalDirectories || []);
  for (const p of pick) p.rule.startsWith('dir:') ? dirs.add(p.rule.slice(4)) : allow.add(p.rule);
  s.permissions.allow = [...allow];
  s.permissions.additionalDirectories = [...dirs];
  await fsp.mkdir(path.dirname(PERM_FILE()), { recursive: true });
  try { await fsp.copyFile(PERM_FILE(), PERM_FILE() + '.bak'); } catch {}          // keep the previous version
  await fsp.writeFile(PERM_FILE(), JSON.stringify(s, null, 2) + '\n', 'utf8');
  const done = new Set(pick.map(p => p.rule));
  await writePermRequests((await permRequests()).filter(r => !done.has(r.rule)));
  log('PERMS', 'approved', [...done].join(' | '));
  return { approved: pick.length };
}
async function permsDeny(rule) {
  await writePermRequests((await permRequests()).filter(r => r.rule !== rule));
  return { ok: true };
}

// ---------------------------------------------------------------- Live permission pop-ups
// When Claude or Hermes needs permission in the middle of a job, the question waits here and the
// dashboard shows it as a box in that AI's panel: ALLOW (just this once), ALWAYS (remember it) or DENY.
// Nobody answers in 2 minutes = DENY, so a job never hangs forever.
const ASK_MS = 2 * 60 * 1000;
const ASK_TOKEN = crypto.randomUUID();          // only the Claude bridge Centauri starts knows this
const asks = new Map();                         // id -> { agent, title, detail, always, created, expires, done }
const { autoAllow } = require('./auto-allow.js');
let autoAllowed = 0;                            // how many questions the safe list answered since Centauri started
const QUESTION_MS = 10 * 60 * 1000;             // Claude's questions (not permission) wait longer: the owner may be across the room
function newAsk(info, onAnswer, ms = ASK_MS) {
  const id = crypto.randomUUID();
  const a = { id, kind: 'perm', ...info, created: Date.now(), expires: Date.now() + ms };
  a.done = choice => {
    if (!asks.has(id)) return false;
    asks.delete(id); clearTimeout(a.timer);
    log('ASK', a.agent, choice, '|', a.title, a.detail.slice(0, 120));
    Promise.resolve(onAnswer(choice)).catch(e => log('ERROR', 'ask answer', e.message));
    return true;
  };
  a.timer = setTimeout(() => a.done('timeout'), ms);
  asks.set(id, a);
  log('ASK', a.agent, 'waiting |', a.title, a.detail.slice(0, 120));
  return a;
}
function listAsks() {
  return [...asks.values()].map(({ id, agent, kind, title, detail, always, options, expires }) => ({ id, agent, kind, title, detail, always, options: options || [], left: Math.max(0, expires - Date.now()) }));
}
function answerAsk({ id, choice, text }) {
  const a = asks.get(id);
  if (!a) throw new Error('That question already ended (answered or timed out).');
  if (a.kind === 'secret') {                    // SECRET box: the value is saved, never logged or shown
    if (choice === 'skip') { a.done('skip'); return { ok: true }; }
    const v = String(text == null ? '' : text).replace(/^\s+|\s+$/g, '');
    if (!v) throw new Error('Type the secret first, or press CANCEL.');
    if (v.length > 4000) throw new Error('That is too long for a secret (4000 characters at most).');
    a.value = v; a.done('answer');
    return { ok: true };
  }
  if (a.kind === 'question') {                  // Claude asked the owner something: the answer is words, not ALLOW / DENY
    const t = String(text == null ? '' : text).trim().slice(0, 4000);
    if (choice === 'skip') { a.done('skip'); return { ok: true }; }
    if (!t) throw new Error('Type an answer or tap one of the choices.');
    a.answer = t; a.done('answer');
    return { ok: true };
  }
  if (!['allow', 'always', 'deny'].includes(choice) || (choice === 'always' && !a.always)) throw new Error('Unknown answer');
  a.done(choice);
  return { ok: true };
}
// Called by ask-mcp.js when Claude uses its "question" tool: a pop-up with Claude's question, a few choices and a typing box.
async function claudeQuestion(req) {
  if (req.headers['x-ask-token'] !== ASK_TOKEN) throw new Error('Forbidden');
  const { question, options } = await readJson(req);
  const q = String(question || '').trim().slice(0, 2000);
  if (!q) throw new Error('No question');
  const opts = (Array.isArray(options) ? options : []).map(o => String(o == null ? '' : o).trim().slice(0, 200)).filter(Boolean).slice(0, 6);
  if (claudeJob) claudeJob.say({ level: 'info', text: 'Waiting for your answer (see the question box)' });
  return new Promise(resolve => {
    const a = newAsk({ agent: 'claude', kind: 'question', title: 'Claude is asking', detail: q, options: opts }, choice => {
      resolve(choice === 'answer' ? { answer: a.answer }
        : choice === 'skip' ? { answer: null, message: '' + OWNER + ' skipped the question. Use your best judgment and say what you picked.' }
        : choice === 'timeout' ? { answer: null, message: '' + OWNER + ' didn\'t answer within 10 minutes. Use your best judgment, say what you picked, or wait for ' + OWNER + '\'s next message.' }
        : { answer: null, message: 'The job ended before ' + OWNER + ' answered.' });
    }, QUESTION_MS);
  });
}
// Called by ask-mcp.js when Claude uses its "secret" tool: the SECRET box (dots only). The value is saved in
// data/secrets.json and Claude gets only the stand-in [SECRET:name] (secret-hook.js swaps it in when a command runs).
async function claudeSecret(req) {
  if (req.headers['x-ask-token'] !== ASK_TOKEN) throw new Error('Forbidden');
  const { name, reason, ask_again } = await readJson(req);
  const n = SECRETS.cleanName(name);
  if (SECRETS.load()[n] && !ask_again) return { standIn: SECRETS.standIn(n), already: true };
  const why = String(reason || '').trim().slice(0, 300) || 'Claude needs it for the job it is doing.';
  if (claudeJob) claudeJob.say({ level: 'info', text: 'Waiting for you to type a secret (see the SECRET box)' });
  return new Promise(resolve => {
    const a = newAsk({ agent: 'claude', kind: 'secret', title: `Claude needs a secret: ${n}`, detail: why, secretName: n }, choice => {
      if (choice === 'answer') {
        try {
          const all = SECRETS.load();
          all[n] = { value: a.value, reason: why, saved: new Date().toISOString() };
          SECRETS.save(all);
          log('SECRET', 'saved', n);
          resolve({ standIn: SECRETS.standIn(n) });
        } catch (e) { resolve({ message: `Centauri couldn't save it (${e.message}).` }); }
        a.value = null;
        return;
      }
      resolve({ message: choice === 'skip' ? '' + OWNER + ' pressed CANCEL: no secret given. Ask ' + OWNER + ' how to go on (not for the secret in chat).'
        : choice === 'timeout' ? '' + OWNER + ' didn\'t fill in the SECRET box within 10 minutes. Tell ' + OWNER + ' what you needed it for.'
        : 'The job ended before ' + OWNER + ' filled in the SECRET box.' });
    }, QUESTION_MS);
  });
}
// SYSTEMS list: saved secrets by name (never the values), and FORGET.
function secretsList() {
  return Object.entries(SECRETS.load()).map(([name, s]) => ({ name, reason: (s && s.reason) || '', saved: (s && s.saved) || '' }));
}
function secretForget({ name }) {
  const n = SECRETS.cleanName(name);
  const all = SECRETS.load();
  if (!all[n]) throw new Error('No saved secret by that name.');
  delete all[n]; SECRETS.save(all);
  log('SECRET', 'forgotten', n);
  return { ok: true };
}
// Mid-job notes: the owner types while Claude works; the panel posts here; note-hook.js picks them up after Claude's next step.
function claudeNote({ text }) {
  const t = String(text == null ? '' : text).trim().slice(0, 4000);
  if (!t) throw new Error('Empty note');
  if (!claudeJob) return { queued: false };     // job already finished: the panel sends it as a normal message instead
  claudeNotes.push(t);
  log('NOTE', 'queued for Claude |', clip(t, 120));
  return { queued: true };
}
function claudeNotesTake(req) {
  if (req.headers['x-ask-token'] !== ASK_TOKEN) throw new Error('Forbidden');
  const notes = claudeNotes; claudeNotes = [];
  if (notes.length && claudeJob) claudeJob.say({ level: 'info', text: notes.length === 1 ? 'Claude got your note' : `Claude got your ${notes.length} notes` });
  return { notes };
}
// Drop every question from one AI (its job ended or was stopped).
function clearAsks(agent, why = 'ended') { for (const a of [...asks.values()]) if (a.agent === agent) a.done(why); }

// The rule ALWAYS would save for a command, kept narrow on purpose (it lasts forever):
//   - several commands chained together (; && | > ...)      -> no ALWAYS, ask each time
//   - commands that delete or change the system              -> no ALWAYS
//   - programs that can do anything (git, node, python, ...) -> the rule covers the first two words only,
//     e.g. "git status ..." but not every git command; and never "run this text as code" (python -c, cmd /c)
const NEVER_ALWAYS = /^(rm|rmdir|rd|del|erase|remove-item|ri|format|mkfs|dd|shutdown|restart-computer|stop-computer|reg|regedit|taskkill|stop-process|kill|invoke-expression|iex|set-executionpolicy|diskpart|takeown|icacls|sudo|runas)$/i;
const TWO_WORDS = /^(git|npm|npx|pnpm|yarn|pip|pip3|winget|choco|scoop|docker|gh|node|python|python3|py|powershell|pwsh|cmd|bash|sh|ollama|hermes|start|start-process|curl|wget|invoke-webrequest|iwr)$/i;
function commandRule(tool, command) {
  const c = String(command == null ? '' : command).trim();
  if (!c || /[;&|<>`\r\n]|\$\(/.test(c)) return null;
  const parts = c.match(/"[^"]*"|'[^']*'|\S+/g) || [];
  const first = parts[0] || '';
  const name = path.basename(first.replace(/^["']|["']$/g, '').replace(/\\/g, '/')).replace(/\.(exe|cmd|bat)$/i, '');
  if (!name || NEVER_ALWAYS.test(name)) return null;
  if (!TWO_WORDS.test(name)) return `${tool}(${first} *)`;
  const second = parts[1] || '';
  if (!second || /^["']/.test(second) || /^(-c|-e|-m|-p|--eval|--print|-command|-encodedcommand|-enc|\/c|\/k|-)$/i.test(second)) return null;
  if (/^git$/i.test(name) && /^(push|reset|clean|rebase|restore|checkout|rm)$/i.test(second)) return null;
  return `${tool}(${first} ${second} *)`;
}

// Claude: what it wants to do, in plain words, and the rule ALWAYS would save.
function claudeAskInfo(tool, input) {
  const s = v => String(v == null ? '' : v);
  const word = cmd => (s(cmd).trim().match(/^("[^"]+"|\S+)/) || [''])[0];
  const posix = p => s(p).replace(/\\/g, '/').replace(/^([A-Za-z]):/, (m, d) => `//${d.toLowerCase()}`);
  if (tool === 'Bash' || tool === 'PowerShell') {
    return { title: `Claude wants to run a ${tool === 'Bash' ? 'command' : 'PowerShell command'}`, detail: (input.description ? `${s(input.description)}\n` : '') + s(input.command).slice(0, 1500),
      rule: commandRule(tool, input.command) };
  }
  if (['Edit', 'Write', 'Read', 'NotebookEdit'].includes(tool)) {
    const f = s(input.file_path || input.notebook_path);
    const verb = tool === 'Read' ? 'read' : tool === 'Write' ? 'write' : 'change';
    // ALWAYS covers that one folder. Not offered for very broad folders (a whole drive, C:\Users, the owner's home folder).
    const dir = f ? path.resolve(path.dirname(f)) : '';
    const broad = !dir || dir.split(path.sep).filter(Boolean).length < 3 || dir.toLowerCase() === os.homedir().toLowerCase();
    return { title: `Claude wants to ${verb} a file`, detail: f, rule: broad ? null : `${tool === 'NotebookEdit' ? 'Edit' : tool}(${posix(dir)}/**)` };
  }
  if (tool === 'Glob' || tool === 'Grep') return { title: 'Claude wants to search files', detail: `${s(input.pattern)}  in  ${s(input.path || CFG.vault)}`, rule: input.path ? `Read(${posix(input.path)}/**)` : null };
  if (tool === 'WebFetch') {
    let host = ''; try { host = new URL(s(input.url)).hostname; } catch {}
    return { title: 'Claude wants to open a web page', detail: s(input.url), rule: host ? `WebFetch(domain:${host})` : null };
  }
  if (tool === 'WebSearch') return { title: 'Claude wants to search the web', detail: s(input.query), rule: 'WebSearch' };
  return { title: `Claude wants to use ${tool}`, detail: JSON.stringify(input).slice(0, 1500), rule: /^mcp__[\w-]+$/.test(tool) ? tool : null };
}
async function addAllowRule(rule) {
  const s = await readPermFile();
  s.permissions ||= {};
  const allow = new Set(s.permissions.allow || []);
  if (allow.has(rule)) return;
  allow.add(rule);
  s.permissions.allow = [...allow];
  try { await fsp.copyFile(PERM_FILE(), PERM_FILE() + '.bak'); } catch {}
  await fsp.writeFile(PERM_FILE(), JSON.stringify(s, null, 2) + '\n', 'utf8');
  log('PERMS', 'always allowed', rule);
}
// Called by ask-mcp.js (Claude's bridge); holds the line open until the owner answers.
async function claudeAsk(req) {
  if (req.headers['x-ask-token'] !== ASK_TOKEN) throw new Error('Forbidden');
  const { tool_name, input: realInput = {} } = await readJson(req);
  // Asking the owner a question is always fine (it is a pop-up itself). In TALK, nothing else gets through.
  if (/^mcp__centauri__(question|listen|secret|layout)$/.test(tool_name)) return { allow: true, message: '' };
  // A command with a secret swapped in (secret-hook.js): the pop-up and the log show the stand-in, never the value.
  let input = realInput || {};
  try {
    const all = SECRETS.load();
    const deep = v => typeof v === 'string' ? SECRETS.redact(v, all) : Array.isArray(v) ? v.map(deep)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)])) : v;
    if (Object.keys(all).length) input = deep(input);
  } catch {}
  if (claudeJob && claudeJob.talk) return { allow: false, message: 'TALK mode: Claude can only read and plan. Tell ' + OWNER + ' to flip the switch to BUILD for this.' };
  const info = claudeAskInfo(String(tool_name || 'a tool'), input || {});
  // The safe list (auto-allow.js): harmless things go through without a pop-up. In config.json:
  // "autoAllow": "careful" (default: only plainly harmless things go through), "loose" (only money, deleting and the like ask) or false (always ask).
  if (CFG.autoAllow !== false) {
    let why = null;
    try {
      const s = await readPermFile().catch(() => ({}));
      const extra = (s.permissions?.additionalDirectories || []).filter(d => !/\\AppData\\/i.test(d));
      const priv = (await projects()).filter(p => p.local).flatMap(p => [p.name, p.title]);
      why = autoAllow(String(tool_name || ''), input || {}, { roots: [VAULT, ROOT, os.tmpdir(), ...extra], cwd: VAULT, private: priv, level: CFG.autoAllow === 'loose' ? 'loose' : 'careful' });
    } catch (e) { log('ERROR', 'safe list', e.message); }
    if (why) {
      autoAllowed++;
      log('ASK', 'claude', `auto-allowed (${why}) |`, info.title, info.detail.slice(0, 120));
      return { allow: true, message: '' };
    }
  }
  return new Promise(resolve => {
    newAsk({ agent: 'claude', title: info.title, detail: info.detail, always: info.rule || '' }, async choice => {
      if (choice === 'always') { try { await addAllowRule(info.rule); } catch (e) { log('ERROR', 'always allow', e.message); } }
      const allow = choice === 'allow' || choice === 'always';
      resolve({ allow, message: allow ? '' : choice === 'timeout' ? '' + OWNER + ' didn\'t answer the permission pop-up within 2 minutes, so it was refused. Tell ' + OWNER + ' what you needed and why.'
        : choice === 'deny' ? '' + OWNER + ' clicked DENY. Do not retry it; find another way or ask ' + OWNER + '.' : 'The job ended before ' + OWNER + ' answered.' });
    });
  });
}

// Phone SEND SNAP / SEND PHOTO: any photo for Claude, saved as Snaps/YYYY-MM-DD HH-MM-SS.jpg in the vault.
async function savePhoto(data) {
  if (!data || !data.length) throw new Error('The photo was empty.');
  const dir = path.join(VAULT, 'Snaps');
  await fsp.mkdir(dir, { recursive: true });
  const d = new Date(), p2 = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}`;
  let file = `${stamp}.jpg`;
  for (let i = 2; fs.existsSync(path.join(dir, file)); i++) file = `${stamp} (${i}).jpg`;
  await fsp.writeFile(path.join(dir, file), data);
  return { file, rel: `Snaps/${file}` };
}
// ---------------------------------------------------------------- Auto-backup: has anything in the vault changed?
// Skips Obsidian's own settings folder (it saves window layout constantly) and the trash.
async function newestVaultChange() {
  let newest = 0;
  async function walk(dir) {
    let entries = [];
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name === '.obsidian' || e.name === '.trash' || e.name === '.git') continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else { try { newest = Math.max(newest, (await fsp.stat(full)).mtimeMs); } catch {} }
    }
  }
  await walk(VAULT);
  return newest;
}
async function vaultChanged() {
  const mark = memState().lastBackupDone || (await lastBackup())?.time || 0;
  return { changed: (await newestVaultChange()) > mark };
}

// ---------------------------------------------------------------- HTTP server

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm', '.mjs': 'text/javascript; charset=utf-8', '.onnx': 'application/octet-stream' };

// ---------------------------------------------------------------- Lists (phone): one vault note per list, in Lists/
// Plain code only (no AI), so lists work even with Ollama off.

const LISTS = require('./lists.js')({ VAULT, log });   // shared with rylos-phone.js (the phone page when the laptop is off)
const { LISTS_DIR, SHOPPING_LIST, readList, allLists, findList, splitItems, addToList, setChecked, clearChecked, newList, ensureShoppingList } = LISTS;

// ---------------------------------------------------------------- Phone front door
// One input for everything. Plain code catches "add X to <list>"; otherwise granite sorts it,
// the server does the writing (reliable), and anything else goes to Hermes as a question.

// "add milk and eggs to Costco" / "put drill bits on the home depot list"
const QUICK_ADD = /^\s*(?:please\s+)?(?:add|put)\s+(.+?)\s+(?:to|on|onto)\s+(?:the\s+|my\s+)?(.+?)[.!\s]*$/i;

// "buy milk and eggs" / "we're out of coffee" → Shopping List. Skipped if it mentions reminders, notes, or "to".
const OBVIOUS_SHOP = /^\s*(?:please\s+)?(?:add|buy|pick up|we need|we're out of|we are out of|out of)\s+(.+?)[.!\s]*$/i;
// "remind me to…" / "note: …" / "idea: …" → Inbox.
const OBVIOUS_NOTE = /^\s*(?:note to self|note|remember to|remember|remind me|reminder|idea|to-?do)\b/i;
// "what's…?" / "how do I…" → a question for Hermes.
const OBVIOUS_ASK = /^\s*(?:what|what's|whats|how|why|when|where|who|which|is|are|can you tell|could you tell|should|do|does|did|will|tell me|explain)\b/i;
function obviousKind(text) {
  if (OBVIOUS_NOTE.test(text)) return 'inbox';
  if (OBVIOUS_SHOP.test(text) && !/\b(to|remind|reminder|note|idea|call|text|email)\b/i.test(text)) return 'shop';
  if ((OBVIOUS_ASK.test(text) || /\?\s*$/.test(text)) && !/\b(add|buy|list|lists)\b/i.test(text)) return 'ask';
  return null;
}

async function sortInput(text, listNames) {
  const r = await fetchWithTimeout(`${CFG.ollamaApi}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: CFG.ollamaModel, stream: false, think: false, options: { temperature: 0 },
      format: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['list', 'inbox', 'ask'] },
          list: { type: 'string' },
          items: { type: 'array', items: { type: 'string' } },
          note: { type: 'string' },
        },
        required: ['kind', 'list', 'items', 'note'],
      },
      messages: [
        { role: 'system', content:
          'You sort one spoken message into exactly one kind.\n' +
          `- "list": things to buy, or items for one of ${OWNER}'s lists: ${listNames.join(', ')}. Put the list's exact name in list ` +
          `(if it's shopping and no list is named, use "${SHOPPING_LIST}"). Put each item, short, in items (split "milk, eggs and bread" into three). Drop words like "add", "buy", "to my list".\n` +
          '- "inbox": an idea, a thought, a to-do or a reminder to write down (unless a list is named). Put the cleaned-up note in note.\n' +
          '- "ask": a question or a request for an answer or for an action on the computer.\n' +
          'Leave unused fields empty. Reply with JSON only.' },
        { role: 'user', content: text },
      ],
    }),
  }, 120000);
  const j = await r.json();
  return JSON.parse((j.message && j.message.content) || '{}');
}

async function frontDoor({ text, mode = 'auto', previous }) {
  text = String(text || '').trim();
  if (!text) throw new Error('Nothing to send');
  const listReply = (name, added) =>
    ({ kind: 'list', list: name, reply: `Added to ${name}: ${added.join(', ')}`, undo: { file: 'list', name, lines: added.map(i => `- [ ] ${i}`) } });

  if (mode === 'shopping') {                        // older phone page: straight onto the shopping list
    const r = await addToList(await ensureShoppingList(), text);
    return listReply(r.name, r.added);
  }
  let kind = mode, items = [], note = text, listName = '';
  if (mode === 'auto') {
    // Obvious "add X to <list>": no AI needed.
    const m = text.match(QUICK_ADD);
    const hit = m && await findList(m[2]);
    if (hit) { const r = await addToList(hit, m[1]); return listReply(r.name, r.added); }
    // Other obvious cases skip the sorting step too (one AI wait instead of two, or none).
    const fast = obviousKind(text);
    if (fast === 'shop') { const s = text.match(OBVIOUS_SHOP); const r = await addToList(await ensureShoppingList(), s[1]); return listReply(r.name, r.added); }
    if (fast === 'inbox') { await captureToInbox(text); return { kind: 'inbox', reply: `Saved to Inbox: ${text}`, undo: { file: 'inbox', match: text } }; }
    if (fast === 'ask') kind = 'ask';
    else try {
      const s = await sortInput(text, (await allLists()).map(l => l.name));
      kind = s.kind; items = s.items || []; listName = s.list || '';
      if (s.note) note = s.note;
    } catch (e) {
      log('sort failed', e.message);
      kind = 'inbox';                               // never lose what you said
    }
  }
  if (kind === 'list') {
    const target = (await findList(listName)) || await ensureShoppingList();
    const r = await addToList(target, items.length ? items : text);
    return listReply(r.name, r.added);
  }
  if (kind === 'inbox') {
    await captureToInbox(note);
    return { kind, reply: `Saved to Inbox: ${note}`, undo: { file: 'inbox', match: note } };
  }
  if (hermesOff) {                                  // HERMES switched off: keep the question instead of failing
    await captureToInbox(text);
    return { kind: 'inbox', reply: `Hermes is switched off, so this went to the Inbox: ${text}`, undo: { file: 'inbox', match: text } };
  }
  const h = await hermesChat({ message: text, previous });
  return { kind: 'ask', reply: h.text, id: h.id };
}

async function undoFrontDoor({ file, name, lines, match }) {
  const f = file === 'list' ? listFile(name).file
    : file === 'shopping' ? path.join(LISTS_DIR(), `${SHOPPING_LIST}.md`)
    : file === 'inbox' ? inboxPath() : null;
  if (!f) throw new Error('Nothing to undo');
  const all = (await fsp.readFile(f, 'utf8')).split(/\r?\n/);
  const drop = file === 'inbox' ? null : [...(lines || [])];
  for (let i = all.length - 1; i >= 0; i--) {
    if (drop) { const k = drop.indexOf(all[i]); if (k >= 0) { all.splice(i, 1); drop.splice(k, 1); if (!drop.length) break; } }
    else if (all[i].startsWith(`- ${match} _(`)) { all.splice(i, 1); break; }
  }
  await fsp.writeFile(f, all.join('\n'), 'utf8');
  return { ok: true };
}

async function serveFile(res, file) {
  try {
    const data = await fsp.readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  } catch { res.writeHead(404); res.end('Not found'); }
}

// ---------- CALENDAR: month grid (laptop + phone), the owner's own items in Schedule.md + an optional shared Google Calendar ----------
// All the calendar work lives in calendar.js; here it only gets started and given its routes.
const calendar = require('./calendar.js');
const LAYOUT = require('./layout.js')({ DATA, log, clip });
const DIALS = require('./dials.js')({ DATA, hermesHome: CFG.hermesHome });
const JOBS = require('./jobs.js')({ DATA, where: 'laptop' });
// ComfyUI renders count as one job from the first queued picture until the queue is empty (checked every 30 s).
async function comfyJobs() {
  if (!COMFY_ON) return;
  try {
    const q = await (await fetchWithTimeout(`${CFG.comfyUrl}/queue`, {}, 3000)).json();
    JOBS.comfyQueue((q.queue_running || []).length + (q.queue_pending || []).length);
  } catch { JOBS.comfyQueue(0); }                        // ComfyUI closed: whatever was running has ended
}
setInterval(comfyJobs, 30000);
calendar.init({ VAULT, DATA, log });

// This computer's own address. Anything else (the phone, through Tailscale's private network) only gets in when the
// phone page is switched on (phoneEnabled in config.json) AND the phone has been paired with the pairing code.
const LOCAL_HOSTS = new Set([`127.0.0.1:${CFG.port}`, `localhost:${CFG.port}`]);
const isLocalHost = h => LOCAL_HOSTS.has(h);
// Tailscale serve forwards the phone here with its own name, e.g. my-pc.tail1234.ts.net (or any name listed in phoneHosts)
const hostOk = h => isLocalHost(h) || (CFG.phoneEnabled === true && (/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/i.test(h || '') || (CFG.phoneHosts || []).includes(h)));
// Pairing: the phone sends the pairing code once (POST /api/pair) and gets a cookie that proves it is paired.
const PAIR_CODE = String(CFG.phonePairCode || '');
const pairToken = () => crypto.createHmac('sha256', PAIR_CODE).update('centauri-phone-paired').digest('hex');
const sameText = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const isPaired = req => PAIR_CODE.length >= 8 && sameText(((req.headers.cookie || '').match(/(?:^|;\s*)centauri_pair=([a-f0-9]{64})/) || [])[1] || '', pairToken());
let pairFails = [];                                    // times of wrong codes: 5 wrong in a minute = locked for a minute
function tryPair(code) {
  const now = Date.now();
  pairFails = pairFails.filter(t => now - t < 60000);
  if (pairFails.length >= 5) throw new Error('Too many wrong codes. Wait a minute and try again.');
  if (PAIR_CODE.length < 8 || !sameText(String(code || '').trim(), PAIR_CODE)) { pairFails.push(now); throw new Error('That pairing code is not right.'); }
  return { ok: true, token: pairToken() };
}
// What a not-yet-paired phone may fetch: just the page itself and what it needs to draw.
const PUBLIC_FOR_PHONE = new Set(['/phone.html', '/phone.webmanifest', '/sw.js', '/brand/icon.svg']);

const routes = {
  'POST /api/hermes': async req => hermesChat(await readJson(req)),
  'POST /api/claude': async req => claudeChat(await readJson(req)),
  'POST /api/claude/stop': async () => ({ message: stopClaudeJob() }),
  // RESTART button: the server exits with code 75 and the keeper (top of this file) starts a fresh one.
  'POST /api/restart': async () => {
    if (!process.send) throw new Error('This Centauri was started the old way, so it can\'t restart itself yet. Do one last full restart by hand; after that the button works.');
    log('RESTART pressed in the dashboard');
    setTimeout(() => process.exit(75), 300);
    return { ok: true };
  },
  'POST /api/polish': async req => ({ text: await polishPrompt((await readJson(req)).text) }),
  'GET /api/status': async () => status(),
  'GET /api/silence': async () => ({ silenced }),
  'GET /api/jobs': async () => { await comfyJobs(); return JOBS.list(); },
  'POST /api/silence': async req => setSilence((await readJson(req)).on),
  'GET /api/rec': async () => recWithPrivate(REC.status()),
  'POST /api/rec': async req => recWithPrivate(await ((await readJson(req)).on ? REC.start() : REC.stop())),
  'GET /api/calendar': async (req, url) => calendar.range(url.searchParams.get('from'), url.searchParams.get('to')),
  'POST /api/calendar/add': async req => calendar.addItem(await readJson(req)),
  'POST /api/calendar/delete': async req => calendar.deleteItem(await readJson(req)),
  'POST /api/calendar/refresh': async () => { await calendar.refreshGoogle(); return { ok: true }; },
  'GET /api/calendar/alerts': async (req, url) => calendar.alertsFor(url.searchParams.get('who')),
  'GET /api/inbox': async () => inboxInfo(),
  'POST /api/capture': async req => { await captureToInbox((await readJson(req)).text); return inboxInfo(); },
  'GET /api/notes': async () => (await listNotes()).filter(n => !/(^|\/)README\.md$/i.test(n.rel)).slice(0, 12),
  'GET /api/search': async (req, url) => searchVault(url.searchParams.get('q')),
  'POST /api/open-note': async req => { const { rel } = await readJson(req); inside(VAULT, rel); openTarget(obsidianUri(rel)); return { ok: true }; },
  'POST /api/daily': async () => ({ rel: await dailyNote() }),
  'GET /api/read': async (req, url) => readNote(url.searchParams.get('name') ? await findNote(url.searchParams.get('name')) : url.searchParams.get('rel')),
  'POST /api/save-note': async req => saveNote(await readJson(req)),
  'GET /api/jot': async () => readJot(),
  'POST /api/jot': async req => saveJot(await readJson(req)),
  'GET /api/browse': async (req, url) => browseVault(url.searchParams.get('rel')),
  'GET /api/projects': async () => projects(),
  'GET /api/prompts': async () => prompts(),
  'POST /api/prompts': async req => { await addPrompt((await readJson(req)).text); return prompts(); },
  // Copy the vault first (so the originals are safe), then write the shared memory.
  'POST /api/backup': async req => {
    const { chats, skipMemory } = await readJson(req);
    const message = await runBackup();
    const mem = skipMemory ? { memory: ['Memory: waits until ComfyUI is off'], memoryOk: false } : await writeMemory(chats);
    const s = memState(); s.lastBackupDone = Date.now(); saveMemState(s);   // the memory write itself doesn't count as a change
    return { message, ...mem, backup: await lastBackup() };
  },
  'GET /api/vault-changed': async () => vaultChanged(),
  'POST /api/gallery/delete': async req => galleryDelete((await readJson(req)).rels),
  'POST /api/gallery/organize': async req => { const b = await readJson(req); return galleryOrganize(b.name, b.rels); },
  'POST /api/gallery/show': async req => showInFolder((await readJson(req)).rel),
  'GET /api/perms': async () => permsInfo(),
  'POST /api/perms/approve': async req => permsApprove((await readJson(req)).rules),
  'POST /api/perms/deny': async req => permsDeny((await readJson(req)).rule),
  'GET /api/asks': async () => listAsks(),
  'POST /api/asks/answer': async req => answerAsk(await readJson(req)),
  'POST /api/ask/claude': async req => claudeAsk(req),
  'POST /api/ask/claude-question': async req => claudeQuestion(req),
  'POST /api/ask/claude-listen': async req => claudeListen(req),
  'POST /api/ask/claude-secret': async req => claudeSecret(req),
  'POST /api/ask/claude-layout': async req => {
    if (req.headers['x-ask-token'] !== ASK_TOKEN) throw new Error('Forbidden');
    const r = await LAYOUT.open({ ...(await readJson(req)), by: 'claude' });
    if (claudeJob) claudeJob.say({ level: 'info', text: `Opened the LAYOUT panel (${r.items} item${r.items === 1 ? '' : 's'})` });
    return r;
  },
  'GET /api/layout': async () => LAYOUT.info(),
  'POST /api/layout/open': async req => LAYOUT.open(await readJson(req)),
  'POST /api/layout/upload': async (req, url) => LAYOUT.upload(url.searchParams.get('name'), await readBody(req)),
  'POST /api/layout/done': async req => LAYOUT.done(await readJson(req)),
  'GET /api/layout/saved': async () => LAYOUT.savedList(),
  'POST /api/layout/load': async req => LAYOUT.load(await readJson(req)),
  'GET /api/secrets': async () => secretsList(),
  'POST /api/secrets/forget': async req => secretForget(await readJson(req)),
  'GET /api/listen': async () => listenInfo(),
  'POST /api/listen/pick': async req => listenPick(await readJson(req)),
  'POST /api/listen/close': async () => { listenBox = null; saveListen(); return { ok: true }; },
  'POST /api/rate': async req => saveRating(await readJson(req)),
  'POST /api/claude/note': async req => claudeNote(await readJson(req)),
  'POST /api/claude/notes-take': async req => claudeNotesTake(req),
  'POST /api/photo': async req => savePhoto(await readBody(req)),
  'POST /api/free-gpu': async () => ({ unloaded: await freeGpu() }),
  'POST /api/comfy': async () => ({ message: await startComfy() }),
  'POST /api/comfy/stop': async () => ({ message: await stopComfy() }),
  'POST /api/freellm': async () => ({ message: await startFreellm() }),
  'POST /api/freellm/stop': async () => ({ message: await stopFreellm() }),
  'POST /api/hermes/stop': async () => ({ message: stopHermesJob() }),
  'POST /api/hermes/switch': async req => ({ message: await setHermes(!!(await readJson(req)).on), hermesOff }),
  'POST /api/hermes/private': async req => ({ message: await setPrivate(!!(await readJson(req)).on), privateMode: isPrivate() }),
  'GET /api/hermes/models': async () => hermesModels(),
  'POST /api/hermes/model': async req => ({ message: await setHermesModel((await readJson(req)).id), current: hermesOnlineModel() }),
  'GET /api/hermes/tools': async () => hermesToolsState(),
  'POST /api/hermes/tool': async req => { const b = await readJson(req); return { message: await setHermesTool(b.id, b.on), ...hermesToolsState() }; },
  'GET /api/gallery': async (req, url) => gallery(url.searchParams.get('folder')),
  'POST /api/open-image': async req => { openTarget(galleryFile((await readJson(req)).rel)); return { ok: true }; },
  'GET /api/launchers': async () => CFG.launchers.map(({ id, label }) => ({ id, label })),
  'POST /api/launch': async req => {
    const { id } = await readJson(req);
    const l = CFG.launchers.find(x => x.id === id);
    if (!l) throw new Error('Unknown launcher');
    openTarget(l.target);
    return { ok: true };
  },
  'POST /api/stt': async req => {
    const audio = await readBody(req);
    const file = path.join(TMP, `clip-${crypto.randomUUID()}.webm`);
    await fsp.writeFile(file, audio);
    try {
      const text = (await voiceCall({ op: 'stt', path: file })).text;
      log(`MIC: heard ${(audio.length / 1024).toFixed(0)} KB of sound -> ${text ? `"${String(text).slice(0, 80)}"` : 'no words'}`);
      return { text };
    }
    finally { fsp.unlink(file).catch(() => {}); }
  },
  'POST /api/page-log': async req => {               // the page reports mic trouble here, so it shows up in data\server.log
    const { text } = await readJson(req);
    log('PAGE:', String(text).slice(0, 500).replace(/\s+/g, ' '));
    return { ok: true };
  },
  'POST /api/tts': async req => {
    const { text } = await readJson(req);
    if (silenced) return { silenced: true };            // SILENCE is on: no voice for anyone
    const name = `say-${crypto.randomUUID()}.wav`;
    const say = speakable(text).slice(0, 4000);
    if (!/[\p{L}\p{N}]/u.test(say)) return { url: null };   // nothing sayable (";" or "..."): Piper makes no sound and errors, which stopped the reading
    let r;
    try { r = await voiceCall({ op: 'tts', text: say, out: path.join(TMP, name) }); }
    catch (e) {
      if (/Voice is off/.test(e.message)) throw e;
      const words = say.replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim();   // second try: words only
      log('Voice: line failed, retrying as plain words |', say.slice(0, 120), '|', e.message);
      try { r = await voiceCall({ op: 'tts', text: words, out: path.join(TMP, name) }); }
      catch { return { url: null }; }                     // still no good: skip this line, keep reading
    }
    return { url: `/audio/${path.basename(r.path)}` };
  },
  'POST /api/front-door': async req => frontDoor(await readJson(req)),
  'POST /api/front-door/undo': async req => undoFrontDoor(await readJson(req)),
  'POST /api/lists': async () => allLists(),
  'POST /api/list': async req => readList((await readJson(req)).name),
  'POST /api/list/add': async req => { const { name, text } = await readJson(req); return addToList(name, text); },
  'POST /api/list/check': async req => setChecked(await readJson(req)),
  'POST /api/list/clear': async req => clearChecked((await readJson(req)).name),
  'POST /api/list/new': async req => newList((await readJson(req)).name),
  'POST /api/voice-warmup': async () => {
    if (hermesOff) return { ok: false, skipped: 'HERMES is switched off' };   // page loads must not wake anything on the GPU
    preloadGranite(); await startWorker(); return { ok: true };
  },
};
// Routes that stream their answer a piece at a time.
const streamRoutes = {
  'POST /api/hermes-quick': async (req, res) => quickChat(await readJson(req), res),
  'POST /api/claude-stream': async (req, res) => claudeStream(await readJson(req), res),
};

const server = http.createServer(async (req, res) => {
  // Only answer requests addressed to this dashboard (blocks other websites / DNS-rebinding tricks).
  if (!hostOk(req.headers.host)) { res.writeHead(403); return res.end('Forbidden'); }
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (!isLocalHost(req.headers.host)) {
    // The phone (or anything not on this computer): needs the pairing code first.
    if (url.pathname === '/api/pair' && req.method === 'POST') {
      if (req.headers['x-centauri'] !== '1') return send(res, 403, { error: 'Forbidden' });
      try {
        const r = tryPair((await readJson(req)).code);
        res.setHeader('Set-Cookie', `centauri_pair=${r.token}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict`);
        return send(res, 200, { ok: true });
      } catch (e) { return send(res, 403, { error: e.message }); }
    }
    if (!isPaired(req) && !PUBLIC_FOR_PHONE.has(url.pathname === '/' ? '/phone.html' : url.pathname) && !url.pathname.startsWith('/fonts/')) {
      return send(res, 401, { error: 'This phone is not paired yet.', pair: true });
    }
    if (url.pathname === '/') { res.writeHead(302, { Location: '/phone.html' }); return res.end(); }
  }

  if (url.pathname.startsWith('/api/')) {
    // Every API call must carry our custom header; browsers block other sites from adding it.
    if (req.headers['x-centauri'] !== '1') return send(res, 403, { error: 'Forbidden' });
    const streamer = streamRoutes[`${req.method} ${url.pathname}`];
    if (streamer) return streamer(req, res).catch(e => { log('ERROR', url.pathname, e.message); try { res.end(); } catch {} });
    const handler = routes[`${req.method} ${url.pathname}`];
    if (!handler) return send(res, 404, { error: 'Unknown endpoint' });
    try { send(res, 200, await handler(req, url)); }
    catch (e) { log('ERROR', url.pathname, e.message); send(res, 500, { error: e.message }); }
    return;
  }
  if (url.pathname.startsWith('/audio/')) {
    const name = path.basename(url.pathname);
    return serveFile(res, path.join(TMP, name));
  }
  if (url.pathname.startsWith('/gallery/')) {
    try { return serveMedia(req, res, inside(CFG.comfyOutput, decodeURIComponent(url.pathname.slice(9)))); }
    catch { res.writeHead(403); return res.end(); }
  }
  if (url.pathname === '/layout/file') {              // LAYOUT panel: only pictures opened on purpose
    const f = LAYOUT.filePath(url.searchParams.get('p'));
    if (!f) { res.writeHead(404); return res.end('Not found'); }
    return serveMedia(req, res, f);
  }
  if (url.pathname.startsWith('/listen/')) {           // LISTEN box: only the files Claude listed right now
    const f = listenBox && listenBox.files[Number(url.pathname.split('/')[2])];
    if (!f) { res.writeHead(404); return res.end('Not found'); }
    return serveMedia(req, res, f.path);
  }
  const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
  try { return serveFile(res, inside(PUBLIC, rel)); }
  catch { res.writeHead(403); res.end(); }
});

// Right after a RESTART the old server may still hold the port for a moment: try a few times before giving up.
let listenTries = 0;
server.on('error', e => {
  if (e.code === 'EADDRINUSE' && ++listenTries <= 10) return setTimeout(() => server.listen(CFG.port, '127.0.0.1'), 500);
  log('ERROR server', e.message);
  if (e.code === 'EADDRINUSE') { log('Another Centauri is already running on this port; this one is stopping.'); process.exit(76); }
});
server.on('listening', () => log(`Centauri online at http://127.0.0.1:${CFG.port}`));
server.listen(CFG.port, '127.0.0.1');

// Clean up old voice files on start.
for (const f of fs.readdirSync(TMP)) { try { fs.unlinkSync(path.join(TMP, f)); } catch {} }
process.on('exit', () => {
  if (worker) worker.kill();
  REC.quit();                                       // finish a running screen recording
  if (claudeJob) killTree(claudeJob.child);           // don't leave a Claude job running with nobody listening
});
