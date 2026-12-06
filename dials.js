// DIALS (SYSTEMS panel): old needle gauges for Claude and Hermes.
//   Claude: MEMORY (how long this conversation is), 5 HOUR and WEEK (how much of the subscription limit is used:
//           Claude Code reports these itself in a "rate_limit_event" line on every job), WORK (steps per minute).
//   Hermes: MEMORY (how full its last call was), SPEED (words per second), plus which model and what it's doing.
// Everything here is read from things Centauri already sees; nothing extra is sent anywhere.
const fs = require('fs'), path = require('path');

module.exports = function makeDials({ DATA, hermesHome }) {
  const limitsFile = path.join(DATA, 'claude-limits.json');
  let limits = null;
  try { limits = JSON.parse(fs.readFileSync(limitsFile, 'utf8')); } catch {}

  const claude = { busy: false, doing: '', steps: [], context: null, window: 1000000, session: null };
  let hermesQuick = null;                                  // last quick chat (Ollama's own numbers)
  let hermesDoing = '', hermesBusySince = 0;

  // ---- Claude: fed from claudeRun's stream-json lines
  function claudeLine(j) {
    if (!j || typeof j !== 'object') return;
    if (j.type === 'rate_limit_event' && j.rate_limit_info) {
      const w = j.rate_limit_info.unifiedWindows || {};
      const pick = k => w[k] ? { used: +w[k].utilization || 0, resets: (+w[k].resetsAt || 0) * 1000, status: w[k].status || '' } : null;
      limits = { at: Date.now(), five: pick('five_hour'), week: pick('seven_day'), status: j.rate_limit_info.status || '' };
      try { fs.writeFileSync(limitsFile, JSON.stringify(limits, null, 2)); } catch {}
      return;
    }
    if (j.type === 'assistant' && j.message && j.message.usage && !j.parent_tool_use_id) {
      const u = j.message.usage;
      claude.context = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.output_tokens || 0);
    }
    if (j.type === 'result' && j.modelUsage) {
      const wins = Object.values(j.modelUsage).map(m => +m.contextWindow || 0).filter(Boolean);
      if (wins.length) claude.window = Math.max(...wins);
    }
  }
  function claudeStart(session) { claude.busy = true; claude.doing = 'Starting'; claude.steps = []; claude.session = session || null; if (!session) claude.context = null; }
  function claudeSay(s) {
    if (!s || !s.text) return;
    claude.doing = String(s.text).slice(0, 140);
    if (/^Step \d+:/.test(s.text)) claude.steps.push(Date.now());
  }
  function claudeEnd(session) { claude.busy = false; claude.doing = ''; if (session) claude.session = session; }

  // ---- Hermes: quick chats report Ollama's numbers; big jobs are read from Hermes's own log
  function hermesQuickDone(model, j) {
    if (!j || !j.eval_count) return;
    const secs = (j.eval_duration || 0) / 1e9;
    hermesQuick = { at: Date.now(), model, used: (j.prompt_eval_count || 0) + (j.eval_count || 0), speed: secs ? j.eval_count / secs : null };
  }
  function hermesJob(on, text) {
    if (on) { if (!hermesBusySince) hermesBusySince = Date.now(); hermesDoing = text ? String(text).slice(0, 140) : (hermesDoing || 'Working'); }
    else { hermesBusySince = 0; hermesDoing = ''; }
  }
  let logCache = { at: 0, data: null };
  function hermesLog() {
    if (logCache.data && Date.now() - logCache.at < 5000) return logCache.data;
    const out = { call: null, windows: {} };
    try {
      const file = path.join(hermesHome, 'logs', 'agent.log');
      const size = fs.statSync(file).size, len = Math.min(size, 400000);
      const fd = fs.openSync(file, 'r'), buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len); fs.closeSync(fd);
      for (const line of buf.toString('utf8').split('\n')) {
        let m;
        if ((m = line.match(/Model context warmed: (\S+) -> (\d+) tokens/))) out.windows[m[1]] = +m[2];
        else if ((m = line.match(/^(\S+ \S+?),\d+ .*API call #\d+: model=(\S+) .*?in=(\d+) out=(\d+).*?latency=([\d.]+)s/))) {
          out.call = { at: Date.parse(m[1].replace(' ', 'T')), model: m[2], used: +m[3] + +m[4], out: +m[4], latency: +m[5] };
        }
      }
    } catch {}
    logCache = { at: Date.now(), data: out };
    return out;
  }

  function read({ ollamaModel, ollamaWindow }) {
    const now = Date.now();
    const recent = claude.steps.filter(t => now - t < 60000).length;
    const c = {
      busy: claude.busy, doing: claude.doing, stepsPerMin: recent,
      context: claude.context, window: claude.window, session: claude.session,
      limits: limits && { ...limits, age: now - limits.at },
    };
    // Hermes: whichever is newer, the last quick chat or the last big-job call
    const L = hermesLog();
    let h = { model: ollamaModel, used: null, window: ollamaWindow || null, speed: null, at: 0 };
    if (L.call && L.call.at) {
      h = { model: L.call.model, used: L.call.used, window: L.windows[L.call.model] || L.windows.auto || null,
        speed: L.call.latency ? L.call.out / L.call.latency : null, at: L.call.at, big: true };
    }
    if (hermesQuick && hermesQuick.at > h.at) h = { model: hermesQuick.model, used: hermesQuick.used, window: ollamaWindow || L.windows[hermesQuick.model] || null, speed: hermesQuick.speed, at: hermesQuick.at };
    h.busy = !!hermesBusySince; h.doing = hermesDoing;
    return { claude: c, hermes: h };
  }

  return { claudeLine, claudeStart, claudeSay, claudeEnd, hermesQuickDone, hermesJob, read };
};
