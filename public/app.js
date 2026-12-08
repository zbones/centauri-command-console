// Centauri dashboard — front end.
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
let OWNER = 'you';        // what this dashboard calls you; the real name comes from the server (config.json ownerName)

// ---------- small utilities ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem('centauri.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('centauri.' + k, JSON.stringify(v)); } catch {} },
};

async function api(path, { method = 'GET', body, raw } = {}) {
  const headers = { 'X-Centauri': '1' };
  let payload;
  if (raw) { payload = raw; headers['Content-Type'] = 'application/octet-stream'; }
  else if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
  const r = await fetch(path, { method: body !== undefined || raw ? 'POST' : method, headers, body: payload });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}

let toastTimer;
function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('bad', bad);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), bad || msg.length > 70 ? 8000 : 3500);
  if (bad || /mic|voice|speech|catch anything/i.test(msg)) pageLog(`message shown: ${msg}`);
}

// Sends a line to Centauri's server log (data\server.log), so mic trouble can be looked at afterwards.
function pageLog(text) { api('/api/page-log', { body: { text } }).catch(() => {}); }
addEventListener('error', e => pageLog(`page error: ${e.message} (${(e.filename || '').split('/').pop()}:${e.lineno})`));
addEventListener('unhandledrejection', e => pageLog(`page error: ${e.reason?.name || ''} ${e.reason?.message || e.reason}`));

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Tiny, safe markdown: code blocks, inline code, bold, bullets, line breaks.
function md(text) {
  const blocks = String(text).split(/```/);
  return blocks.map((b, i) => {
    if (i % 2) return `<pre>${esc(b.replace(/^\w*\n/, ''))}</pre>`;
    let h = esc(b)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    h = h.replace(/(^|\n)((?:\s*[-*] .*(?:\n|$))+)/g, (m, pre, list) =>
      `${pre}<ul>${list.trim().split('\n').map(l => `<li>${l.replace(/^\s*[-*] /, '')}</li>`).join('')}</ul>`);
    return h.replace(/\n/g, '<br>');
  }).join('');
}

function plain(text) {
  return String(text).replace(/```[\s\S]*?```/g, ' code block. ')
    .replace(/<\/?[A-Za-z_][\w:.-]*(\s[^<>]*)?\/?>/g, ' ')   // tags like <search> or </parameter>: Piper makes no sound for a lone closing tag and fails
    .replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim();
}

function ago(ms) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} hr ago`;
  return `${Math.round(s / 86400)} days ago`;
}

// ---------- SILENCE (top bar) ----------
// On = Centauri makes no sound at all: no spoken replies, no beeps, no switch clicks, and hands-free
// listening switches off (so it doesn't hear the music). Replies still show on screen. Stays on until you switch it off.
var silenced = false;   // var: the status refresh can run before this line
function showSilence(on) {
  silenced = !!on;
  const b = $('#silenceBtn');
  b.classList.toggle('lit', silenced);
  // Icon-only button (the owner, 2026-12-04): speaker + X; the X lights up and the box goes red when silenced.
  $('#silenceSub').textContent = silenced ? 'muted' : 'sound on';
  if (silenced) {
    try { stopSpeaking(); } catch {}
    try { if (convo.state !== 'off') convo.stop(); } catch {}
  }
}
$('#silenceBtn').onclick = async () => {
  const on = !silenced;
  showSilence(on);                                   // goes quiet right away, even before the server answers
  try { await api('/api/silence', { body: { on } }); toast(on ? 'SILENCED: Centauri won\'t make a sound until you switch it back.' : 'Sound is back on.'); }
  catch (e) { toast(e.message, true); }
};
api('/api/silence').then(r => showSilence(r.silenced)).catch(() => {});

// ---------- clock ----------
// short time for the TELEMETRY windows: "6:47" with a small "PM" after it (room for SHIP TIME + RECHARGE side by side)
const shortTime = ms => {
  const t = new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const m = t.match(/^(.*?)\s*([AP]\.?M\.?)$/i);
  return m ? `${m[1]}<small>${m[2]}</small>` : t;
};
setInterval(() => { $('#clock').innerHTML = shortTime(Date.now()); }, 1000);

// ---------- which mic ----------
// micName in config.json (part of the mic's name, e.g. "USB") picks that mic whenever it's plugged in.
// Not plugged in, or no micName: Windows' default mic, like before.
async function openMic(audio = {}) {
  const want = String(lastStatus?.micName || '').toLowerCase();
  if (want) try {
    const find = async () => (await navigator.mediaDevices.enumerateDevices())
      .find(d => d.kind === 'audioinput' && !['default', 'communications'].includes(d.deviceId) && d.label.toLowerCase().includes(want));
    let dev = await find();
    if (!dev && !(await navigator.mediaDevices.enumerateDevices()).some(d => d.label)) {
      (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach(t => t.stop());   // names stay hidden until the mic was opened once
      dev = await find();
    }
    if (dev) { const s = await navigator.mediaDevices.getUserMedia({ audio: { ...audio, deviceId: { exact: dev.deviceId } } }); micLog(s); return s; }
    pageLog(`mic: no mic named "${want}" found; using Windows' default`);
  } catch (e) { pageLog(`mic: ${want} failed: ${e.name}: ${e.message}`); if (e.name === 'NotAllowedError') throw e; }
  try { const s = await navigator.mediaDevices.getUserMedia({ audio: Object.keys(audio).length ? audio : true }); micLog(s); return s; }
  catch (e) { pageLog(`mic: default mic failed: ${e.name}: ${e.message}`); throw e; }
}
function micLog(s) {
  const t = s.getAudioTracks()[0];
  pageLog(`mic opened: ${t?.label || '(no name)'} ${t?.muted ? 'MUTED' : ''} ${t?.readyState || ''}`);
}

// ---------- voice: record, auto-stop on silence, transcribe locally ----------
async function recordVoice(button) {
  const stream = await openMic();
  const rec = new MediaRecorder(stream);
  const chunks = [];
  rec.ondataavailable = e => e.data.size && chunks.push(e.data);

  // Silence detection: learn the room's noise for 0.4s, then stop after 2.5s of quiet once you've spoken.
  const ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(stream);
  const an = ctx.createAnalyser();
  an.fftSize = 2048;
  src.connect(an);
  const buf = new Float32Array(an.fftSize);
  const level = () => { an.getFloatTimeDomainData(buf); let s = 0; for (const v of buf) s += v * v; return Math.sqrt(s / buf.length); };
  button._level = level;   // lets the "YOU" ring move with your voice

  return new Promise((resolve, reject) => {
    let noise = 0, samples = 0, spoke = false, quietSince = 0;
    const started = Date.now();
    const stop = () => { if (rec.state !== 'inactive') rec.stop(); };
    button._stop = stop;
    const tick = setInterval(() => {
      const l = level();
      const t = Date.now() - started;
      if (t < 400) { noise += l; samples++; return; }
      const floor = Math.max((noise / Math.max(samples, 1)) * 2.5, 0.012);
      if (l > floor) { spoke = true; quietSince = 0; }
      else if (spoke) { quietSince ||= Date.now(); if (Date.now() - quietSince > 2500) stop(); }
      if (!spoke && t > 12000) stop();      // nothing said in 12s
      if (t > 120000) stop();               // hard cap 2 minutes
    }, 100);
    rec.onstop = async () => {
      clearInterval(tick);
      stream.getTracks().forEach(t => t.stop());
      ctx.close();
      button._stop = null;
      button._level = null;
      if (!spoke) return resolve('');
      try {
        const blob = new Blob(chunks, { type: 'audio/webm' });
        button._onTranscribe?.();
        const r = await api('/api/stt', { raw: blob });
        resolve(r.text || '');
      } catch (e) { reject(e); }
    };
    rec.onerror = e => reject(e.error || new Error('Recording failed'));
    rec.start();
  });
}

// Mic button has two looks only: "🎤 TALK" (off) or lit "● LISTENING" (on).
// In push-to-talk mode: "🎤 HOLD TO TALK" (off) or lit "● TALKING" (while held down).
function setMic(button, on) {
  button.classList.toggle('on', on);
  if (button.classList.contains('small')) return;
  const push = micMode === 'push';
  button.innerHTML = on ? `<span class="dot"></span>${push ? 'TALKING' : 'LISTENING'}` : `&#x1F3A4; ${push ? 'HOLD TO TALK' : 'TALK'}`;
}

async function micClick(button, onText, viz) {
  if (button._stop) { button._stop(); return; }           // second click = stop now
  if (button.classList.contains('busy')) return;          // still turning speech into text
  stopSpeaking();                                         // you talking cuts off the AI's voice
  button._onTranscribe = () => { setMic(button, false); button.classList.add('busy'); viz?.set('thinking'); };
  let text = '';
  try {
    setMic(button, true);
    viz?.set('listening', () => button._level ? button._level() : 0);
    text = await recordVoice(button);
    if (!text) toast('Didn\'t catch anything — try again a little closer to the mic.');
  } catch (e) {
    toast(e.name === 'NotAllowedError' ? 'Microphone permission was blocked. Allow it in the browser and try again.' : `Voice: ${e.message}`, true);
  } finally { setMic(button, false); button.classList.remove('busy'); viz?.set('idle'); }
  if (text) onText(text);
}

// ---------- hands-free conversation (Silero speech detection) ----------
// Mic ON = a conversation: talk, it sends by itself ~4 s after you stop, the AI answers out loud,
// then it listens again. The mic is fully released while the AI thinks and talks, so it never hears
// its own voice through the speakers. HOLD (or the H key) pauses listening without ending the conversation.
const VAD_ASSETS = '/vendor/vad/';
const IDLE_OFF_MS = 3 * 60 * 1000;          // nothing said for 3 minutes → the mic turns itself off
// Whisper sometimes "hears" these in background noise.
const NOISE_WORDS = /^(?:thank you|thanks|thanks for watching|you|bye|okay|ok|hmm|um|uh)[.!?]*$/i;

function wavFrom(samples, rate = 16000) {
  const buf = new ArrayBuffer(44 + samples.length * 2), v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data');
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) { const s = Math.max(-1, Math.min(1, samples[i])); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
  return new Blob([buf], { type: 'audio/wav' });
}

const convo = {
  chat: null,        // the panel we're talking to
  vad: null,
  state: 'off',      // off | listening | busy (transcribing / AI thinking / AI talking) | hold
  level: 0,
  lastSpeech: 0,
  waitingForVoice: false,

  async toggle(chat) {
    if (this.chat === chat && this.state !== 'off') return this.stop();
    if (this.chat) await this.stop();
    if (!window.vad) { toast('Speech detection didn\'t load, so the mic works the simple way this time.', true); return chat.simpleMic(); }
    this.chat = chat;
    this.ui('starting');
    stopSpeaking();
    try {
      this.vad = await window.vad.MicVAD.new({
        model: 'v5',
        baseAssetPath: VAD_ASSETS, onnxWASMBasePath: VAD_ASSETS,
        getStream: () => openMic({ channelCount: 1, echoCancellation: true, autoGainControl: true, noiseSuppression: true }),
        resumeStream: () => openMic({ channelCount: 1, echoCancellation: true, autoGainControl: true, noiseSuppression: true }),   // after a pause: same mic again
        positiveSpeechThreshold: 0.5, negativeSpeechThreshold: 0.35,
        redemptionMs: 4000,      // this much quiet ends your turn (0.8 s and 2 s both cut the owner off mid-thought)
        preSpeechPadMs: 300,     // keep the start of your first word
        minSpeechMs: 250,        // ignore clicks and coughs
        startOnLoad: false,
        submitUserSpeechOnPause: true,   // lets Enter send what you've said so far (see sendNow)
        onFrameProcessed: (p, frame) => {
          let s = 0; for (let i = 0; i < frame.length; i++) s += frame[i] * frame[i];
          this.level = Math.sqrt(s / frame.length);
          this.prob = p?.isSpeech || 0;     // how sure the speech detector is that you're talking (0..1)
        },
        onSpeechStart: () => { this.lastSpeech = Date.now(); this.speaking = true; },
        onVADMisfire: () => { this.speaking = false; },
        onSpeechEnd: audio => { this.speaking = false; this.heard(audio); },
      });
    } catch (e) {
      this.chat = null; this.ui('off');
      toast(e.name === 'NotAllowedError' ? 'Microphone permission was blocked. Allow it in the browser and try again.' : `Speech detection: ${e.message}`, true);
      return;
    }
    this.listen();
  },

  // Enter = "I'm done talking": send what you've said right now instead of waiting out the 4 quiet seconds.
  speaking: false,
  async sendNow() {
    if (this.state !== 'listening' || !this.vad) return false;
    if (!this.speaking) { toast('Nothing to send yet. Say something first, then press Enter.'); return true; }
    const v = this.vad;
    try { await v.pause(); } catch {}                 // pausing mid-speech hands over the words so far (heard() takes it from there)
    setTimeout(() => { if (this.vad === v && this.state === 'listening') this.listen(); }, 600);   // nothing came of it: keep listening
    return true;
  },

  async listen() {
    if (!this.vad || this.state === 'hold') return;
    this.level = 0; this.lastSpeech = Date.now(); this.speaking = false;
    this.ui('listening');
    try { await this.vad.start(); } catch (e) { toast(`Mic: ${e.message}`, true); return this.stop(); }
  },

  async heard(audio) {
    if (this.state !== 'listening') return;
    this.ui('busy');
    await this.vad.pause();
    const chat = this.chat;
    chat.viz.set('thinking');
    let text = '';
    try { text = ((await api('/api/stt', { raw: wavFrom(audio) })).text || '').trim(); }
    catch (e) { toast(`Voice: ${e.message}`, true); }
    if (this.chat !== chat || this.state === 'off') return;
    if (this.state === 'hold') {                       // HOLD pressed while your words were being written down: don't send them
      if (text) { chat.box.value = (chat.box.value ? chat.box.value + ' ' : '') + text; }
      return;
    }
    if (!text || (NOISE_WORDS.test(text) && audio.length < 16000 * 1.5)) { chat.viz.set('idle'); return this.listen(); }   // just noise
    for (let i = 0; i < 300 && chat.isBusy(); i++) await new Promise(r => setTimeout(r, 100));   // you cut in while a reply was still arriving
    chat.send(text);        // send() calls convo.busy() / convo.done() itself
  },

  // A reply is on its way (typed or spoken): stop listening until it's finished.
  busy(chat) {
    if (this.chat !== chat || this.state === 'off' || this.state === 'hold') return;
    const was = this.state;
    this.ui('busy');                                  // set first, so half-said words aren't sent when the mic pauses
    if (was === 'listening') this.vad.pause();
  },
  // The reply is on screen. Listen again once it has finished being read out loud.
  done(chat) {
    if (this.chat !== chat || this.state !== 'busy') return;
    if (speaker) this.waitingForVoice = true;
    else setTimeout(() => this.listen(), 250);
  },
  voiceFinished() {
    if (!this.waitingForVoice) return;
    this.waitingForVoice = false;
    if (this.state === 'busy') setTimeout(() => this.listen(), 250);   // small gap so the last word doesn't echo in
  },

  // HOLD freezes everything: the mic stops listening and the AI's voice pauses mid-sentence.
  // RESUME carries on reading from that sentence, then listens again.
  heldVoice: false,
  async hold(on = this.state !== 'hold') {
    if (!this.chat || this.state === 'off') return;
    // The AI is talking: HOLD cuts it off and opens the mic right away, so you can jump in.
    if (speaker && this.state !== 'hold') {
      this.waitingForVoice = false; this.heldVoice = false;
      speaker.stop();
      this.state = 'resuming';
      return this.listen();
    }
    if (on) {
      const was = this.state;
      this.waitingForVoice = false;
      this.ui('hold'); this.chat.viz.set('idle');     // set first: words caught mid-HOLD go to the text box, not to the AI
      if (was === 'listening') await this.vad.pause();
      return;
    }
    if (this.heldVoice && speaker?.isPaused()) speaker.toggle();
    this.heldVoice = false;
    if (this.chat.isBusy()) this.ui('busy');                              // reply still coming: done() will reopen the mic
    else if (speaker) { this.ui('busy'); this.waitingForVoice = true; }   // AI still talking: wait for it to finish
    else { this.state = 'resuming'; this.listen(); }
  },

  async stop() {
    const v = this.vad, chat = this.chat;
    this.vad = null; this.waitingForVoice = false;
    this.ui('off');
    this.chat = null;
    if (chat && !speaker) chat.viz.set('idle');
    try { await v?.destroy(); } catch {}
  },

  ui(state) {
    this.state = state;
    for (const c of chats) {
      const mine = c === this.chat && state !== 'off';
      setMic(c.mic, mine);
      c.mic.classList.toggle('starting', mine && state === 'starting');
      c.syncBtn();
    }
    if (this.chat && state === 'listening') this.chat.viz.set('listening', this.youLevel);
  },
  // Your logo's glow: the mic's loudness, plus a boost whenever the speech detector hears words,
  // so it lights up clearly even with a quiet mic.
  prob: 0,
  youLevel: () => convo.level + (convo.prob || 0) * 0.08,
};
const chats = [];

// No speech for a while → turn the conversation off so the mic isn't left on by accident.
setInterval(() => {
  if (convo.state === 'listening' && Date.now() - convo.lastSpeech > IDLE_OFF_MS) {
    convo.stop();
    toast('Mic turned off after 3 quiet minutes. Click TALK to start again.');
  }
}, 5000);
// Safety net: the mic is listening but the logo got switched to idle by something else (e.g. the reply's
// voice ending) → put it back to listening, so your logo always shows when you're being heard.
setInterval(() => {
  const c = convo.chat;
  if (convo.state === 'listening' && c?.viz && c.viz.state() === 'idle') c.viz.set('listening', convo.youLevel);
}, 700);

// H pauses / resumes listening (not while typing in a box).
document.addEventListener('keydown', e => {
  if (e.key.toLowerCase() !== 'h' || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.target.matches?.('textarea, input, select, [contenteditable="true"]')) return;
  if (convo.state === 'off') return;
  e.preventDefault();
  convo.hold();
});
// Enter while the mic is listening = send what you've said right away (no 4-second wait).
// In a text box it only counts when the box is empty, so typing still works as usual.
document.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.repeat || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
  if (convo.state !== 'listening') return;
  const t = e.target;
  if (t.matches?.('select, button, [contenteditable="true"]')) return;
  if (t.matches?.('textarea, input') && t.value.trim() !== '') return;
  e.preventDefault();
  convo.sendNow();
}, true);

// ---------- push-to-talk (for loud places) ----------
// Hold the mic button (or the T key) while you talk; it sends when you let go.
// The mic only records while held, so background music can't sneak in between.
// The PUSH switch next to the mic flips between this and hands-free; the choice is remembered.
let micMode = store.get('micMode', 'hands-free');     // 'hands-free' | 'push'
const PTT_TAIL_MS = 300;                             // keep recording a moment after release so the last word isn't cut
const PTT_MIN_MS = 400;                              // shorter than this = an accidental tap

const ptt = {
  stream: null, ctx: null, an: null, rec: null,
  chat: null, lastChat: null, pressed: false, busy: false, idleTimer: null,

  async open() {
    if (this.stream?.active) return;
    this.stream = await openMic({ echoCancellation: true, noiseSuppression: true, autoGainControl: true });
    this.ctx = new AudioContext();
    this.an = this.ctx.createAnalyser(); this.an.fftSize = 2048;
    this.ctx.createMediaStreamSource(this.stream).connect(this.an);
  },
  close() {
    clearTimeout(this.idleTimer);
    this.stream?.getTracks().forEach(t => t.stop());
    this.ctx?.close().catch(() => {});
    this.stream = this.ctx = this.an = null;
  },

  async down(chat) {
    if (this.pressed || this.rec || this.busy) return;
    this.pressed = true; this.chat = this.lastChat = chat;
    clearTimeout(this.idleTimer);
    stopSpeaking();                                  // talking cuts off the AI's voice
    try { await this.open(); }
    catch (e) {
      this.pressed = false;
      return toast(e.name === 'NotAllowedError' ? 'Microphone permission was blocked. Allow it in the browser and try again.' : `Mic: ${e.message}`, true);
    }
    if (!this.pressed) return;                        // let go before the mic was even ready
    const chunks = [], started = Date.now();
    const rec = this.rec = new MediaRecorder(this.stream);
    rec.ondataavailable = e => e.data.size && chunks.push(e.data);
    rec.onstop = () => this.finish(chat, new Blob(chunks, { type: rec.mimeType || 'audio/webm' }), Date.now() - started);
    rec.start();
    setMic(chat.mic, true);
    chat.viz.set('listening', levelOf(this.an));
  },

  up() {
    if (!this.pressed) return;
    this.pressed = false;
    const rec = this.rec;
    if (rec) setTimeout(() => { if (rec.state !== 'inactive') rec.stop(); }, PTT_TAIL_MS);
  },

  async finish(chat, blob, ms) {
    this.rec = null;
    setMic(chat.mic, false);
    this.idleTimer = setTimeout(() => this.close(), IDLE_OFF_MS);   // release the mic after 3 quiet minutes
    if (ms < PTT_MIN_MS + PTT_TAIL_MS) { chat.viz.set('idle'); return toast('Keep holding the button (or T) the whole time you talk.'); }
    this.busy = true;
    chat.mic.classList.add('busy');
    chat.viz.set('thinking');
    let text = '';
    try { text = ((await api('/api/stt', { raw: blob })).text || '').trim(); }
    catch (e) { toast(`Voice: ${e.message}`, true); }
    this.busy = false;
    chat.mic.classList.remove('busy');
    if (!text || NOISE_WORDS.test(text)) { chat.viz.set('idle'); if (!text) toast('Didn\'t catch anything. Try again closer to the mic.'); return; }
    for (let i = 0; i < 300 && chat.isBusy(); i++) await new Promise(r => setTimeout(r, 100));   // a reply was still arriving
    chat.send(text);
  },
};

function setMicMode(mode) {
  micMode = mode; store.set('micMode', mode);
  if (mode === 'push') { if (convo.state !== 'off') convo.stop(); }
  else ptt.close();
  for (const c of chats) {
    c.modeBtn.classList.toggle('active', mode === 'push');
    c.mic.title = mode === 'push'
      ? 'Push to talk: hold this button (or the T key) while you talk. It sends when you let go.'
      : 'Hands-free: talk, it sends when you stop, then listens again after the reply. Click again to turn off.';
    setMic(c.mic, false);
  }
}

// T held down = push to talk (not while typing in a box). Goes to the panel you last used, or Claude.
document.addEventListener('keydown', e => {
  if (micMode !== 'push' || e.key.toLowerCase() !== 't' || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.target.matches?.('textarea, input, select, [contenteditable="true"]')) return;
  e.preventDefault();
  ptt.down(ptt.lastChat || chats.find(c => c.panel.dataset.agent === 'claude') || chats[0]);
});
document.addEventListener('keyup', e => { if (e.key.toLowerCase() === 't') ptt.up(); });
window.addEventListener('blur', () => ptt.up());     // switching windows mid-press counts as letting go

function levelOf(an) {
  const buf = new Float32Array(an.fftSize);
  return () => { an.getFloatTimeDomainData(buf); let s = 0; for (const v of buf) s += v * v; return Math.sqrt(s / buf.length); };
}

// ---------- spoken replies: read one sentence at a time, highlight it, keep it in view ----------
// Splitting into sentences also means the voice starts after the first sentence is ready,
// instead of waiting for the whole reply.
let audioCtx = null, speaker = null;     // speaker = the reply being read right now (only one at a time)
const canHighlight = typeof Highlight !== 'undefined' && !!(window.CSS && CSS.highlights);

// Find the sentences in a rendered message, each with a Range pointing at it on screen. Code blocks are skipped.
function sentencesOf(el) {
  let str = '';
  const segs = [];
  const BLOCK = /^(LI|UL|OL|BR|P|DIV)$/;
  (function walk(n) {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) { segs.push({ node: c, start: str.length }); str += c.data; }
      else if (c.nodeType === 1) {
        if (c.tagName === 'PRE') { str += '\n'; continue; }
        const block = BLOCK.test(c.tagName);
        if (block) str += '\n';
        walk(c);
        if (block) str += '\n';
      }
    }
  })(el);
  const segAt = off => { for (let i = segs.length - 1; i >= 0; i--) if (segs[i].start <= off) return segs[i]; return segs[0]; };
  const out = [];
  const push = (a, b) => {
    while (a < b && /\s/.test(str[a])) a++;
    while (b > a && /\s/.test(str[b - 1])) b--;
    const text = str.slice(a, b);
    if (!/[\p{L}\p{N}]/u.test(text)) return;
    let range = null;
    try {
      const s = segAt(a), e = segAt(b - 1);
      range = new Range();
      range.setStart(s.node, a - s.start);
      range.setEnd(e.node, b - e.start);
    } catch { range = null; }
    out.push({ text, range });
  };
  let s = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === '\n') { push(s, i); s = i + 1; continue; }
    if (!/[.!?]/.test(ch)) continue;
    let j = i + 1;
    while (j < str.length && /[.!?"'”’)\]]/.test(str[j])) j++;
    if (j >= str.length || /\s/.test(str[j])) { push(s, j); s = j; i = j - 1; }
  }
  push(s, str.length);
  return out;
}

// Scroll the chat so the sentence being read stays visible, unless you've scrolled up yourself.
function keepInView(log, target) {
  if (!log._follow || !target) return;
  const r = target.getBoundingClientRect(), L = log.getBoundingClientRect();
  if (r.top < L.top + 10 || r.bottom > L.bottom - 10) log.scrollTop += r.top - L.top - L.height * 0.3;
}

function stopSpeaking() { speaker?.stop(); }

// live = { done: false } while the reply is still arriving: only finished sentences are read,
// and the reader waits for the next one instead of stopping. Call .refresh() after the text grows.
function speakMessage(div, viz, pauseBtn, live = null) {
  stopSpeaking();
  if (silenced) { viz.set('idle'); return null; }   // SILENCE is on
  const body = $('.body', div);
  let parts = sentencesOf(body);
  if (!parts.length && !live) { viz.set('idle'); return null; }
  const log = div.closest('.log');
  log._follow = true;
  const urls = new Map();   // sentence text → its voice file (asked for once)
  const urlFor = i => {
    const t = plain(parts[i].text);
    if (!/[\p{L}\p{N}]/u.test(t)) return Promise.resolve(null);   // nothing sayable left (only tags/symbols): skip it
    if (!urls.has(t)) urls.set(t, api('/api/tts', { body: { text: t } }).then(r => r.url));
    return urls.get(t);
  };
  const ready = () => (live && !live.done ? Math.max(0, parts.length - 1) : parts.length);   // the last one may be half-written
  let idx = 0, audio = null, paused = false, stopped = false, run = 0, waitingAt = null, fails = 0;

  const ui = () => { try { pauseBtn(); } catch {} };     // pauseBtn = the panel's "refresh my one pause button" function
  const mark = i => {
    if (canHighlight) {
      if (parts[i].range) CSS.highlights.set('speaking', new Highlight(parts[i].range));
      else CSS.highlights.delete('speaking');
    }
    keepInView(log, parts[i].range || div);
  };
  async function levelFor(a) {      // listen to the voice as it plays so the AI's shape can pulse with it
    try {
      audioCtx ||= new AudioContext();
      if (audioCtx.state !== 'running') await Promise.race([audioCtx.resume(), new Promise(res => setTimeout(res, 300))]);
      if (audioCtx.state !== 'running') return null;
      const an = audioCtx.createAnalyser(); an.fftSize = 1024;
      audioCtx.createMediaElementSource(a).connect(an);
      an.connect(audioCtx.destination);
      return levelOf(an);
    } catch { return null; }
  }
  async function play(i, token) {
    if (token !== run) return;
    if (i >= ready()) {
      if (live && !live.done) { waitingAt = idx = i; return; } // more words are still coming
      return stop();
    }
    waitingAt = null;
    idx = i;
    mark(i);
    let url;
    try { url = await urlFor(i); }
    catch (e) {
      if (++fails < 2 && !/Voice is off/.test(e.message)) { console.warn('Voice out skipped a line:', e.message); return play(i + 1, token); }  // one bad line: skip it, keep reading
      toast(`Voice out: ${e.message}`, true); return stop();          // two in a row = the voice itself is broken: say so
    }
    fails = 0;
    if (token !== run) return;
    if (!url) return play(i + 1, token);
    if (i + 1 < ready()) urlFor(i + 1).catch(() => {});   // get the next sentence ready while this one plays
    const a = new Audio(url);
    audio = a;
    const src = await levelFor(a);
    if (token !== run) return;
    viz.set('talking', src, a);
    a.onended = () => play(i + 1, token);
    a.onerror = () => play(i + 1, token);
    a.play().catch(() => { if (token === run) stop(); });
  }
  function stop() {
    if (stopped) return;
    stopped = true; run++;
    if (audio) { audio.onended = audio.onerror = null; audio.pause(); }
    if (canHighlight) CSS.highlights.delete('speaking');
    viz.set('idle');
    if (speaker === me) speaker = null;
    ui();
    convo.voiceFinished();        // hands-free: start listening again
  }
  // Pause freezes the voice and the highlight. Resume starts that sentence again.
  function toggle() {
    if (stopped) return;
    paused = !paused; run++;
    if (paused) { if (audio) { audio.onended = audio.onerror = null; audio.pause(); } viz.set('idle'); }
    else { log._follow = true; play(idx, run); }
    ui();
  }
  // The message text grew (or finished): find the sentences again and carry on.
  function refresh() {
    if (stopped) return;
    parts = sentencesOf(body);
    if (canHighlight && waitingAt == null && parts[idx]?.range && !paused) CSS.highlights.set('speaking', new Highlight(parts[idx].range));
    if (waitingAt != null && !paused) {
      if (waitingAt < ready()) play(waitingAt, run);
      else if (live.done) stop();
    } else if (idx + 1 < ready()) urlFor(idx + 1).catch(() => {});
  }
  const me = { stop, toggle, refresh, isPaused: () => paused, viz };
  speaker = me;
  ui();
  play(0, run);
  if (convo.state === 'hold') { toggle(); convo.heldVoice = true; }   // reply arrived while on HOLD: wait for RESUME
  return me;
}

// Spacebar pauses / resumes the reply being read (in a text box only when the box is empty).
document.addEventListener('keydown', e => {
  if (e.code !== 'Space' || !speaker || e.repeat) return;
  const t = e.target;
  if (t.closest?.('select, [contenteditable="true"]')) return;
  if (t.matches?.('textarea, input') && t.value !== '') return;
  e.preventDefault();
  speaker.toggle();
});

// ---------- voice-reactive shapes: brain (thinking), broken ring (you), triangle/hexagon (the AI) ----------
const BRAIN_HALF = `<path d="M31 6C24 2 15 4 12 10C6 11 3 17 5 22C1 26 2 33 7 36C7 42 13 46 19 45C23 49 29 48 31 45Z"/>
  <path class="fold" d="M12 10C16 14 20 12 22 16M5 22C10 22 14 26 12 30M7 36C12 34 16 37 20 34M22 24C25 22 28 25 27 30M19 45C20 40 25 39 27 41M24 8C25 12 28 13 30 12"/>`;
const polyPts = (r, n) => Array.from({ length: n }, (_, i) => {
  const a = (-90 + i * 360 / n) * Math.PI / 180;
  return `${(r * Math.cos(a)).toFixed(1)},${(r * Math.sin(a)).toFixed(1)}`;
}).join(' ');

function makeViz(panel, aiShape, aiName) {
  $('.head-tools', panel).insertAdjacentHTML('afterbegin',
    `<svg class="brain" viewBox="0 0 64 52" aria-hidden="true"><title>Glows when ${aiName.toLowerCase()} is thinking</title>
      <g class="lobes">${BRAIN_HALF}<g transform="translate(64 0) scale(-1 1)">${BRAIN_HALF}</g></g><g class="bolts"></g></svg>`);
  const n = aiShape === 'tri' ? 3 : 6;
  const outer = polyPts(n === 3 ? 46 : 42, n), inner = polyPts(n === 3 ? 25 : 24, n);
  const scope = document.createElement('div');
  scope.className = 'scope';
  scope.dataset.state = 'idle';
  scope.setAttribute('aria-hidden', 'true');
  scope.innerHTML = `
    <div class="slot you"><div class="logo-wrap">
      <div class="logo echo e2"></div><div class="logo echo e1"></div><div class="logo main"></div>
    </div><span class="cap">YOU</span></div>
    <div class="slot ai"><svg viewBox="-60 -60 120 120">
      <g class="echo e2"><polygon points="${outer}"/></g><g class="echo e1"><polygon points="${outer}"/></g>
      <g class="main"><polygon points="${outer}"/><polygon class="inner" points="${inner}"/></g>
    </svg><span class="cap">${aiName}</span></div>`;
  panel.insertBefore(scope, $('.composer', panel));

  const brain = $('.brain', panel), bolts = $('.bolts', brain);
  const q = s => $(s, scope);
  const you = { main: q('.you .main'), e1: q('.you .e1'), e2: q('.you .e2') };
  const ai = { main: q('.ai .main'), e1: q('.ai .e1'), e2: q('.ai .e2') };
  let state = 'idle', src = null, owner = null;
  let lvl = 0, trail = 0, flare = 0, last = performance.now(), boltAt = 0;

  function set(s, source = null, own = null) {
    state = s; src = source; owner = own;
    scope.dataset.state = s;
    brain.classList.toggle('on', s === 'thinking');
    if (s !== 'thinking') bolts.innerHTML = '';
  }
  // One jagged spark somewhere inside the brain.
  function bolt() {
    let x = 14 + Math.random() * 36, y = 10 + Math.random() * 30;
    let d = `M${x.toFixed(1)} ${y.toFixed(1)}`;
    for (let i = 0; i < 4; i++) {
      x = Math.min(58, Math.max(6, x + (Math.random() - .5) * 18));
      y = Math.min(46, Math.max(6, y + (Math.random() - .5) * 14));
      d += `L${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    return `<path d="${d}"/>`;
  }
  function frame(now) {
    const dt = Math.min(.05, (now - last) / 1000); last = now;
    let raw = src ? src() : 0;
    if (state === 'talking' && !src) raw = .02 + .02 * Math.abs(Math.sin(now / 110) * Math.sin(now / 270)); // fallback wiggle
    const target = Math.min(1, Math.max(0, raw - .008) * 9);
    lvl += (target - lvl) * Math.min(1, dt * (target > lvl ? 25 : 8));   // jump up fast, settle slower
    trail += (lvl - trail) * Math.min(1, dt * 3);                        // slow copy for the glow trail
    flare = Math.max(0, flare - dt * 1.2);
    const yl = state === 'listening' ? lvl : 0, yt = state === 'listening' ? trail : 0;
    const al = state === 'talking' ? lvl : flare, at = state === 'talking' ? trail : flare * .7;
    const breathe = 1 + .03 * Math.sin(now / 900);

    // Your logo: slow breathing glow when idle; grows, brightens and trails glow with your voice.
    const breath = .5 + .5 * Math.sin(now / 1100);                      // 0..1, about one breath every 7 s
    you.main.style.transform = `scale(${(state === 'listening' ? 1 : 1 + .025 * breath) + yl * .3})`;
    you.e1.style.transform = `scale(${1 + yt * .45})`;
    you.e2.style.transform = `scale(${1 + yt * .8})`;
    you.e1.style.opacity = yt * .5; you.e2.style.opacity = yt * .25;
    scope.style.setProperty('--breath', breath.toFixed(3));

    const wob = state === 'talking' ? Math.sin(now / 140) * 5 * al : 0;
    ai.main.setAttribute('transform', `rotate(${wob}) scale(${breathe + al * .4})`);
    ai.e1.setAttribute('transform', `scale(${1 + at * .5})`);
    ai.e2.setAttribute('transform', `scale(${1 + at * .85})`);
    ai.e1.style.opacity = at * .55; ai.e2.style.opacity = at * .3;

    scope.style.setProperty('--you', yl.toFixed(3));
    scope.style.setProperty('--ai', al.toFixed(3));
    if (state === 'thinking' && now - boltAt > 90) {
      boltAt = now;
      bolts.innerHTML = bolt() + bolt() + (Math.random() < .5 ? bolt() : '');
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  return { set, state: () => state, owns: a => owner === a, flare: () => { flare = 1; } };
}

// ---------- conversation size meter (Claude panel) ----------
// tokens = how much Claude re-reads each turn; shown as words (about 3/4 of a token each).
// A fresh chat already starts around 20k words (Claude's instructions + CLAUDE.md, Projects.md, Sessions.md).
// Green until ~60k words, yellow until ~105k, then red: time to press NEW.
function showConvoMeter(tokens) {
  const el = $('#convoMeter');
  if (!el) return;
  if (tokens == null) { el.hidden = true; return; }
  const words = Math.round(tokens * 0.75);
  const level = words < 60000 ? 'green' : words < 105000 ? 'yellow' : 'red';
  el.hidden = false;
  el.className = `convometer ${level}`;
  el.textContent = `${Math.round(words / 1000)}k WORDS${level === 'red' ? ' · NEW' : ''}`;
  el.title = level === 'green' ? 'Conversation size: fine.'
    : level === 'yellow' ? 'Conversation is getting long. Finish this topic, then press NEW.'
    : 'Conversation is too long: Claude gets slower and forgets more. Press NEW.';
}

// ---------- chat panels ----------
function makeChat(agent) {
  const panel = $(`[data-agent="${agent}"]`);
  const log = $('.log', panel);
  const box = $('textarea', panel);
  const sendBtn = $('[data-act="send"]', panel);
  const speakBtn = $('[data-act="speak"]', panel);
  const keyHist = `${agent}.history`, keySess = `${agent}.session`, keySpeak = `${agent}.speak`;
  let history = store.get(keyHist, []);
  let session = store.get(keySess, null);
  let speakOn = store.get(keySpeak, agent === 'hermes');
  let busy = false, rate = null;
  speakBtn.classList.toggle('active', speakOn);

  const name = agent === 'hermes' ? 'HERMES' : 'CLAUDE';
  const viz = makeViz(panel, agent === 'hermes' ? 'tri' : 'hex', name);

  // One pause button per panel (next to the mic), and its label always says what a click will do:
  //   PAUSE / RESUME = the spoken reply (mic off);  CUT IN = stop the AI's voice and talk (mic on);
  //   HOLD / RESUME  = the mic's listening.  It used to be two buttons (PAUSE up here, HOLD by the mic).
  const pauseBtn = () => syncBtn();

  // Auto-scroll follows the spoken sentence until you scroll up; scrolling back to the bottom turns it on again.
  log._follow = true;
  log.addEventListener('wheel', e => { if (e.deltaY < 0) log._follow = false; }, { passive: true });
  log.addEventListener('touchmove', () => { log._follow = false; }, { passive: true });
  log.addEventListener('mousedown', e => { if (e.offsetX > log.clientWidth) log._follow = false; });   // dragging the scrollbar
  log.addEventListener('keydown', e => { if (/^(ArrowUp|PageUp|Home)$/.test(e.key)) log._follow = false; });
  log.addEventListener('scroll', () => { if (log.scrollHeight - log.scrollTop - log.clientHeight < 30) log._follow = true; });

  // Hermes messages said under a LOCAL ONLY project or with PRIVATE on are tagged "local": they are never
  // summarized into Sessions.md (Claude reads that online) and never passed along to an online Hermes job.
  const staysLocal = () => agent === 'hermes' && (!!pickedProject()?.local || $('#privateBtn').classList.contains('active'));
  function remember(role, text, extra = {}) {
    history.push({ role, text, t: Date.now(), ...extra, ...(staysLocal() ? { local: true } : {}) });
    history = history.slice(-60); store.set(keyHist, history);
  }

  // Live status line + STOP while Claude works (the same idea as Hermes's, fed by Claude's own step reports).
  async function claudeStream(body, wait) {
    const r = await fetch('/api/claude-stream', { method: 'POST', headers: { 'X-Centauri': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok || !r.body) throw new Error(`Request failed (${r.status})`);
    const stop = document.createElement('button');
    stop.className = 'hstop'; stop.textContent = 'STOP';
    stop.title = 'Stop Claude: end this job right now. Anything it already changed stays changed.';
    stop.onclick = async () => {
      stop.disabled = true; stop.textContent = 'STOPPING…';
      try { await api('/api/claude/stop', { body: {} }); }
      catch (e) { stop.disabled = false; stop.textContent = 'STOP'; toast(e.message, true); }
    };
    const stEl = document.createElement('div');
    stEl.className = 'hstatus info';
    wait.append(stop, stEl);
    const t0 = Date.now();
    let stText = 'Starting Claude', stAt = Date.now();
    const show = () => {
      const all = Math.round((Date.now() - t0) / 1000), quiet = Math.round((Date.now() - stAt) / 1000);
      const slow = quiet >= 180;
      stEl.className = `hstatus ${slow ? 'warn' : 'info'}`;
      stEl.textContent = `${Math.floor(all / 60)}:${String(all % 60).padStart(2, '0')} · ${stText}` + (slow ? ` … same step for ${Math.round(quiet / 60)} min. Long steps are normal on big jobs; STOP ends it.` : '');
    };
    show();
    const clock = setInterval(show, 1000);
    const reader = r.body.getReader(), dec = new TextDecoder();
    let buf = '', result = null;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line) continue;
          const m = JSON.parse(line);
          if (m.error) throw new Error(m.error);
          if (m.status) {
            if (m.status.session) { session = m.status.session; store.set(keySess, session); }   // kept even if the job is cut short
            stText = m.status.text; stAt = Date.now(); show();
            if (log._follow) log.scrollTop = log.scrollHeight;
          }
          if (m.done) result = m;
        }
      }
    } finally { clearInterval(clock); }
    if (!result) throw new Error('The connection to Centauri dropped before Claude finished. If RESTART was pressed, that ended the job; otherwise Claude may still be working: wait a minute, then send "carry on".');
    return result;
  }
  function add(role, text, save = true, extra = {}) {
    const div = document.createElement('div');
    div.className = `msg ${role}` + (role === 'bot' && /^\W*BLOCKED\b/.test(text) ? ' blocked' : '');   // Hermes hit something the owner can fix
    const who = role === 'user' ? 'YOU' : role === 'bot' ? name : role === 'err' ? 'ERROR' : '';
    const tag = (extra.route === 'hermes' ? '<span class="route" title="Hermes used its full toolkit for this">TOOLS</span>' : '')
      + (role === 'bot' && extra.model ? `<span class="route mtag" title="The model that wrote this answer">${esc(String(extra.model).toUpperCase())}</span>` : '')
      + (role === 'bot' && extra.effort ? `<span class="route mtag" title="${extra.effortAuto ? 'Effort AUTO picked for this answer' : 'Effort you set'}">${extra.effortAuto ? 'AUTO ' : ''}${esc(String(extra.effort).toUpperCase())}</span>` : '');
    div.innerHTML = (who ? `<span class="who">${who}${tag}</span>` : '') + `<div class="body">${role === 'sys' ? esc(text) : md(text)}</div>`;
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
    if (save && role !== 'sys') remember(role, text, extra);
    return div;
  }

  // Hermes panel: casual talk streams straight from granite; jobs go to Hermes and its tools.
  async function hermesStream(text, wait) {
    // A Hermes job thread that began under LOCAL ONLY / PRIVATE is not carried into online jobs (or the other way):
    // Hermes would re-send the whole thread to the online AI. Start a fresh thread when that changes.
    const nowLocal = staysLocal();
    if (session && store.get(keySess + '.local', false) !== nowLocal) { session = null; store.set(keySess, null); }
    const r = await fetch('/api/hermes-quick', {
      method: 'POST', headers: { 'X-Centauri': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text, previous: session, mode: hermesMode(), project: pickedName(),
        recent: history.slice(-14).filter(m => nowLocal || !m.local).map(({ role, text, route }) => ({ role, text, route })) }),
    });
    if (!r.ok || !r.body) throw new Error(`Request failed (${r.status})`);
    const reader = r.body.getReader(), dec = new TextDecoder();
    let buf = '', full = '', route = 'quick', model = '', div = null, reader2 = null, timer = null;
    const live = { done: false };
    // Live status while full Hermes works: what it's doing, a clock, and a warning if it goes quiet.
    let stEl = null, stText = '', stLevel = 'info', stAt = 0, t0 = 0, clock = null;
    const showStatus = () => {
      if (!stEl) return;
      const now = Date.now(), quiet = Math.round((now - stAt) / 1000), all = Math.round((now - t0) / 1000);
      const mmss = `${Math.floor(all / 60)}:${String(all % 60).padStart(2, '0')}`;
      let text = stText, level = stLevel;
      if (level !== 'alert' && quiet >= 120) { level = 'alert'; text = `Nothing new for ${quiet} s. The AI (FreeLLMAPI, or granite in private mode) may be stuck. Press END JOB to end the job, or keep waiting (Centauri gives up after 10 min).`; }   // Hermes jobs still have the 10-minute limit
      else if (level === 'info' && quiet >= 45) { level = 'warn'; text = `${stText} … no answer for ${quiet} s, the AI is slow right now.`; }
      stEl.className = `hstatus ${level}`;
      stEl.textContent = `${mmss} · ${text}`;
    };
    const setStatus = s => {
      if (!stEl) {
        // STOP: ends the full-Hermes job when it's stuck in a loop.
        const stop = document.createElement('button');
        stop.className = 'hstop'; stop.textContent = '✕ END JOB';
        stop.title = 'End this Hermes job (use it when it\'s stuck in a loop). To only stop the voice, use STOP next to TALK. Say "continue" to pick an ended job back up.';
        stop.onclick = async () => {
          stop.disabled = true; stop.textContent = 'ENDING…';
          try { await api('/api/hermes/stop', { body: {} }); }
          catch (e) { stop.disabled = false; stop.textContent = '✕ END JOB'; toast(e.message); }
        };
        wait.appendChild(stop);
        stEl = document.createElement('div'); wait.appendChild(stEl);
        t0 = Date.now(); clock = setInterval(showStatus, 1000);
      }
      stText = s.text; stLevel = s.level || 'info'; stAt = Date.now();
      showStatus();
      if (log._follow) log.scrollTop = log.scrollHeight;
    };
    try {
    const paint = () => {
      timer = null;
      $('.body', div).innerHTML = md(full);
      div.classList.toggle('blocked', /^\W*BLOCKED\b/.test(full));
      if (reader2) reader2.refresh();
      else if (log._follow) log.scrollTop = log.scrollHeight;
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        const m = JSON.parse(line);
        if (m.error) throw new Error(m.error);
        if (m.route) { route = m.route; if (route === 'hermes') { $('.body', wait).textContent = m.why === 'refused' ? 'Quick mode couldn\'t do that, so Hermes is using its tools (this takes longer)' : 'Hermes is using its tools (this takes longer)'; setStatus({ level: 'info', text: 'Sending the job to Hermes' }); } }
        if (m.status) setStatus(m.status);
        if (m.model) model = m.model;
        if (m.d) {
          full += m.d;
          if (!div) {
            wait.remove();
            div = add('bot', '', false, { route, model });
            if (speakOn) reader2 = speakMessage(div, viz, pauseBtn, live);
          }
          if (!timer) timer = setTimeout(paint, 60);
        }
        if (m.done) {
          if (m.id) { session = m.id; store.set(keySess, session); store.set(keySess + '.local', nowLocal); }
          live.done = true;
          clearTimeout(timer); if (div) paint();
        }
      }
    }
    } finally { clearInterval(clock); }
    if (!div) throw new Error('Hermes sent an empty reply');
    live.done = true;
    remember('bot', full, { route, ...(model ? { model } : {}) });
    if (!speakOn) { viz.set('idle'); viz.flare(); }
    else if (!reader2) viz.set('idle');
  }
  history.forEach(m => add(m.role, m.text, false, m));
  if (!history.length) add('sys', agent === 'hermes'
    ? 'Hermes is ready. Free and local — great for quick tasks, notes and questions.'
    : 'Claude works inside your vault (it reads CLAUDE.md first). Uses your Pro plan, so save it for the bigger jobs.', false);

  // Typing while Claude works: the words go to Claude as a note it reads after its next step (note-hook.js),
  // so you can steer a long job without pressing STOP. If the job ends first, the note is sent as the next message.
  let lateNotes = [];
  async function sendNote(text) {
    box.value = '';
    const div = add('user', text, true, { note: true });
    $('.who', div).insertAdjacentHTML('beforeend', '<span class="route" title="Sent while Claude was working: it reads this after its current step">MID-JOB</span>');
    try {
      const r = await api('/api/claude/note', { body: { text } });
      if (!r.queued) lateNotes.push(text);
    } catch (e) { lateNotes.push(text); }
  }

  async function send(textArg, opts = {}) {
    const text = (textArg ?? box.value).trim();
    if (!text) return;
    if (busy) { if (agent === 'claude' && textArg == null) sendNote(text); return; }
    busy = true; sendBtn.disabled = agent !== 'claude';  // Claude's SEND stays on: it sends a mid-job note
    const normalHint = box.placeholder;
    if (agent === 'claude') box.placeholder = 'Claude is working. Type here to send it a note: it reads it after its current step.';
    if (textArg == null) box.value = '';
    convo.busy(me);                                     // hands-free: stop listening while the AI answers
    panel.dispatchEvent(new Event('chat-send'));        // camera mode steps aside so you can see the reply
    const mode = agent === 'claude' ? (opts.mode || claudeMode()) : '';          // Talk / Build switch
    // TALK messages are tagged: Claude can't write its own Sessions.md entry in TALK, so Backup summarizes those.
    const talkTag = mode === 'talk' ? { talk: true } : {};
    if (!opts.noEcho) add('user', text, true, talkTag);
    const wait = add('sys', agent === 'hermes' ? 'Hermes is thinking' : 'Claude is working', false);
    wait.classList.add('thinking');
    viz.set('thinking');
    let ok = false;                                     // true once Claude's reply arrived (handover on NEW checks it)
    try {
      if (agent === 'hermes') { await hermesStream(text, wait); return; }
      const project = opts.noProject ? '' : pickedName();
      const pp = project && pickedProject();
      if (pp && pp.local) throw new Error(`"${pp.title}" is LOCAL ONLY, so it can't go to Claude (Claude is online). Use Hermes, or pick another project.`);
      const model = store.get('claude.model', '');     // Model pull-down
      const effort = store.get('claude.effort', 'auto');   // Effort pull-down
      const lastBot = [...history].reverse().find(m => m.role === 'bot');   // AUTO judges "go ahead" by what Claude proposed
      const prev = effort === 'auto' && lastBot ? String(lastBot.text).slice(0, 800) : '';
      const r = await claudeStream({ message: text, session, mode, project, model, effort, prev }, wait);
      if (Array.isArray(r.leftover)) lateNotes.push(...r.leftover);
      session = r.id || r.session || session;
      store.set(keySess, session);
      wait.remove();
      const reply = add('bot', r.text, true, { ...talkTag, ...(r.effort ? { effort: r.effort, effortAuto: !!r.effortAuto } : {}) });
      ok = true;
      if (rate && r.worked && !opts.quiet) rate.ask(opts.noEcho ? '' : text, r.text);   // a real job (files changed / commands run): the thumbs box lights up
      if (agent === 'claude' && r.context != null) { store.set('claude.context', r.context); showConvoMeter(r.context); }
      if (speakOn && !opts.quiet) speakMessage(reply, viz, pauseBtn);  // brain keeps sparking until the voice starts
      else { viz.set('idle'); viz.flare(); }            // no voice: the AI's shape flashes once
    } catch (e) {
      viz.set('idle');
      wait.remove();
      add('err', e.message);
    } finally {
      busy = false; sendBtn.disabled = false;
      if (box.placeholder.startsWith('Claude is working.')) box.placeholder = normalHint;   // camera mode may have changed it meanwhile
      if (convo.chat === me) convo.done(me);            // listens again once the reply has been read out
      else box.focus();
    }
    // Mid-job notes Claude never got to see (the job ended first): send them now as the next message.
    if (agent === 'claude' && lateNotes.length) {
      const notes = lateNotes.splice(0);
      add('sys', 'Claude finished before reading your note, so it is being sent now.', false);
      return send(notes.length === 1 ? `(My note from while you were working:) ${notes[0]}` : `(My notes from while you were working:)\n- ${notes.join('\n- ')}`, { mode, noEcho: true });
    }
    return ok;
  }

  sendBtn.onclick = () => send();
  box.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
  speakBtn.onclick = () => {
    speakOn = !speakOn; store.set(keySpeak, speakOn); speakBtn.classList.toggle('active', speakOn);
    if (!speakOn && speaker?.viz === viz) stopSpeaking();
  };
  const newBtn = $('[data-act="new"]', panel);
  function clearChat() {
    history = []; session = null; store.set(keyHist, []); store.set(keySess, null);
    log.innerHTML = ''; add('sys', 'New conversation started.', false);
    if (agent === 'claude') { store.set('claude.context', null); showConvoMeter(null); }
  }
  // Handover hand (Claude panel only). Yellow = NEW first asks Claude to write its Sessions.md / Projects.md lines,
  // then clears the chat once that's done. It stays yellow (remembered) until clicked again.
  const handBtn = agent === 'claude' && document.getElementById('handoverBtn');
  let handingOver = false;
  if (handBtn) {
    const syncHand = () => {
      const on = store.get('claude.handover', false);
      handBtn.classList.toggle('active', on);
      handBtn.title = on
        ? 'Handover ON (orange hand): when you press NEW, Claude saves its notes to Sessions.md and Projects.md, then the chat clears. Click to turn off.'
        : 'Handover OFF (gray hand): NEW clears the chat straight away. Click to turn on (orange hand), so Claude saves its notes before clearing.';
    };
    handBtn.onclick = () => {
      store.set('claude.handover', !store.get('claude.handover', false)); syncHand();
      toast(store.get('claude.handover', false) ? 'HANDOVER ON: NEW saves notes first.' : 'HANDOVER OFF: NEW just clears.');
    };
    syncHand();
  }
  const HANDOVER_MSG = 'HANDOVER: ' + OWNER + ' pressed NEW, so this chat is about to be cleared. Before it is, save what matters from this chat '
    + 'in the shared memory, following CLAUDE.md: add one entry at the bottom of Sessions.md (heading "## YYYY-MM-DD HH:MM (Centauri Claude: <topic>)" '
    + 'with the real current time, then up to three lines: **Done**, **Decided**, **Next**), and update the Status/Next lines in Projects.md '
    + 'for any project whose state changed (replace, don\'t add). Skip anything LOCAL ONLY or private. If you already wrote an entry for this '
    + 'chat, update it instead of adding a second one. If nothing was done or decided, write nothing. Then reply with one short line saying what you saved.';
  newBtn.onclick = async () => {
    if (handingOver) return;
    const wantHandover = handBtn && store.get('claude.handover', false);
    const worthIt = session && history.some(m => m.role === 'user');
    if (!wantHandover || !worthIt) { clearChat(); return; }
    handingOver = true; newBtn.disabled = true; handBtn.classList.add('working');
    const oldLabel = newBtn.textContent; newBtn.textContent = 'SAVING';
    try {
      if (busy) {                                       // Claude is mid-job: let it finish first
        add('sys', 'Handover: waiting for Claude to finish its current job...', false);
        while (busy) await new Promise(r => setTimeout(r, 500));
      }
      add('sys', 'Writing handover: Claude is saving its notes before the chat clears.', false);
      const ok = await send(HANDOVER_MSG, { mode: 'build', noEcho: true, noProject: true, quiet: true });
      if (ok) { clearChat(); toast('Handover saved. New conversation started.'); }
      else add('err', 'Handover didn\'t finish, so the chat was NOT cleared (nothing lost). Press NEW to try again, or turn the hand off to clear without a handover.');
    } finally {
      handingOver = false; newBtn.disabled = false; newBtn.textContent = oldLabel; handBtn.classList.remove('working');
    }
  };
  if (agent === 'claude') showConvoMeter(session ? store.get('claude.context', null) : null);
  // Mic: ON = hands-free conversation (Silero speech detection), OFF = not listening.
  const mic = $('[data-act="mic"]', panel);
  const holdBtn = document.createElement('button');
  holdBtn.className = 'hold';
  holdBtn.hidden = true;
  const handsFree = () => convo.chat === me && convo.state !== 'off';
  holdBtn.onclick = () => { if (handsFree()) convo.hold(); else if (speaker?.viz === viz) speaker.toggle(); };
  function syncBtn() {
    const mine = handsFree(), talking = !!speaker && speaker.viz === viz;
    let label = '&#x275A;&#x275A; HOLD', active = false, title = 'Pause listening (H key). The conversation stays on.';
    if (mine && convo.state === 'hold') { label = '&#x25B6; RESUME'; active = true; title = 'Listen again (H key).'; }
    else if (mine && talking) { label = '&#x270B; CUT IN'; title = 'Stop the AI\'s voice and talk now (H key).'; }
    holdBtn.hidden = !mine;
    stopBtn.hidden = !talking;
    holdBtn.innerHTML = label;
    holdBtn.title = title;
    holdBtn.classList.toggle('active', active);
    // PAUSE: always there while this AI talks, hands-free or not (the owner: "pause after the first instruction, do it, then let it finish").
    // While paused the mic stays off too, so it doesn't hear you working; RESUME re-reads that sentence and carries on.
    const p = talking && speaker.isPaused();
    voicePauseBtn.hidden = !talking;
    voicePauseBtn.innerHTML = p ? '&#x25B6; RESUME' : '&#x275A;&#x275A; PAUSE';
    voicePauseBtn.classList.toggle('active', p);
  }
  const voicePauseBtn = document.createElement('button');
  voicePauseBtn.className = 'hold voice-pause';
  voicePauseBtn.hidden = true;
  voicePauseBtn.title = 'Pause the spoken reply, do the step, then RESUME (spacebar works too).';
  voicePauseBtn.onclick = () => { if (speaker?.viz === viz) speaker.toggle(); };
  // STOP: right next to TALK, only while this AI is talking. Cuts the voice off for good (not a pause).
  const stopBtn = document.createElement('button');
  stopBtn.className = 'hold voice-stop';
  stopBtn.hidden = true;
  stopBtn.innerHTML = '&#x25A0; STOP';
  stopBtn.title = 'Stop the AI talking right now.';
  stopBtn.onclick = () => { if (speaker?.viz === viz) stopSpeaking(); };
  mic.after(voicePauseBtn);
  voicePauseBtn.after(stopBtn);
  stopBtn.after(holdBtn);
  mic.onclick = () => { if (micMode !== 'push') convo.toggle(me); };
  // Push to talk: press and hold the mic button. Pointer capture keeps it "held" even if the finger slides off.
  mic.addEventListener('pointerdown', e => {
    if (micMode !== 'push' || e.button > 0) return;
    e.preventDefault();
    mic.setPointerCapture?.(e.pointerId);
    ptt.down(me);
  });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) mic.addEventListener(ev, () => { if (micMode === 'push') ptt.up(); });
  mic.addEventListener('contextmenu', e => { if (micMode === 'push') e.preventDefault(); });   // long-press menu on touch screens
  box.addEventListener('focus', () => { ptt.lastChat = me; });
  // PUSH switch: lit = push to talk (for loud places), off = hands-free.
  const modeBtn = document.createElement('button');
  modeBtn.className = 'micmode flip';
  modeBtn.textContent = 'PUSH';
  modeBtn.title = 'Lit = push to talk: hold the mic button (or T) while you talk, so background music is never picked up. Off = hands-free.';
  modeBtn.onclick = () => setMicMode(micMode === 'push' ? 'hands-free' : 'push');
  holdBtn.after(modeBtn);
  // Backup plan if speech detection can't load: one recording, sent when you go quiet.
  const simpleMic = () => micClick(mic, text => send(text), viz);

  if (agent === 'claude') { rate = makeRate(panel); }

  const me = { panel, box, send, mic, holdBtn, syncBtn, modeBtn, viz, simpleMic, isBusy: () => busy,
    lastUserText: () => [...history].reverse().find(m => m.role === 'user' && !m.local)?.text || '' };
  chats.push(me);
  return me;
}

// ---------- thumbs box (Claude panel, right of Claude's hexagon) ----------
// Lights yellow after Claude finishes a real job. 👍 or 👎 opens a one-line "why" box: Enter saves, Esc cancels,
// clicking away or waiting saves without words. Ratings go to Reference/Claude Report Card.md in the vault.
function makeRate(panel) {
  const scope = $('.scope', panel);
  const el = document.createElement('div');
  el.className = 'rate';
  el.innerHTML = `<button class="thumb" data-t="up" title="Good job">&#x1F44D;</button><button class="thumb" data-t="down" title="Not good">&#x1F44E;</button>
    <span class="cap">RATE</span>
    <div class="rate-pop" hidden><input maxlength="500"><span class="rate-hint">Enter saves · Esc cancels</span></div>`;
  scope.appendChild(el);
  const pop = $('.rate-pop', el), input = $('input', pop);
  let thumb = null, timer = null;
  const job = () => store.get('claude.rateJob', null);
  const sync = () => {
    const lit = !!store.get('claude.rateLit', false);
    el.classList.toggle('lit', lit);
    el.title = lit ? 'Claude finished a job. How did it do? (optional)' : 'Rate Claude\'s last job (optional)';
  };
  function close(save) {
    clearTimeout(timer); timer = null;
    if (!thumb) return;
    const t = thumb; thumb = null; pop.hidden = true;
    el.querySelectorAll('.thumb').forEach(b => b.classList.remove('on'));
    if (!save) return;
    const j = job() || {};
    api('/api/rate', { body: { thumb: t, note: input.value.trim(), ask: j.ask, reply: j.reply } })
      .then(() => { store.set('claude.rateLit', false); sync(); toast(t === 'up' ? 'Thanks! Saved 👍' : 'Saved 👎. The next Claude will see it.'); })
      .catch(e => toast(e.message, true));
  }
  el.querySelectorAll('.thumb').forEach(b => b.onclick = e => {
    e.stopPropagation();
    if (thumb === b.dataset.t) return close(true);              // same thumb again = save now
    if (thumb) close(false);
    thumb = b.dataset.t; b.classList.add('on');
    input.value = '';
    input.placeholder = thumb === 'up' ? 'Anything you liked? (optional)' : 'What went wrong? (a few words helps)';
    pop.hidden = false; input.focus();
    if (thumb === 'up') timer = setTimeout(() => { if (!input.value) close(true); }, 15000);   // 👍 and walked away: still counts
  });
  input.addEventListener('input', () => { clearTimeout(timer); timer = null; });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); close(true); }
    else if (e.key === 'Escape') { e.preventDefault(); close(false); }
  });
  pop.addEventListener('click', e => e.stopPropagation());
  document.addEventListener('click', () => close(true));
  sync();
  return {
    ask(ask, reply) { store.set('claude.rateJob', { ask: String(ask || '').slice(0, 300), reply: String(reply || '').slice(0, 300) }); store.set('claude.rateLit', true); sync(); },
  };
}

// ---------- LISTEN box (lower right): audio files Claude wants the owner to hear ----------
// Claude fills it with its "listen" tool. ▶ plays a file, the box on the left picks it, CHOOSE SELECTED sends the pick, NONE asks for new ones.
(function makeListen() {
  const el = $('#listenBox');
  if (!el) return;
  const audio = new Audio();
  let cur = null, picked = null, playing = -1, closedId = store.get('listen.closed', '');
  const rows = $('#listenRows', el), tell = $('#listenTell', el);
  function paint() {
    rows.innerHTML = '';
    cur.files.forEach(f => {
      const li = document.createElement('li');
      li.className = (playing === f.n ? 'playing ' : '') + (picked === f.n ? 'picked' : '');
      li.innerHTML = `<input type="checkbox" title="Pick this one"${picked === f.n ? ' checked' : ''}><button class="mini lplay" title="Play / stop">${playing === f.n ? '&#x25A0;' : '&#x25B6;'}</button><span class="lname" title="${esc(f.name)}">${esc(f.label)}</span>`;
      $('input', li).onchange = e => { picked = e.target.checked ? f.n : null; paint(); };
      $('.lplay', li).onclick = () => {
        if (playing === f.n) { audio.pause(); playing = -1; return paint(); }
        audio.src = `/listen/${f.n}?v=${encodeURIComponent(cur.id)}`;
        audio.play().then(() => { playing = f.n; paint(); }).catch(e => toast('Can\'t play that file: ' + e.message, true));
      };
      $('.lname', li).onclick = () => $('.lplay', li).click();
      rows.appendChild(li);
    });
    tell.disabled = picked == null;
  }
  audio.onended = () => { playing = -1; if (cur) paint(); };
  async function load() {
    let j; try { j = await api('/api/listen'); } catch { return; }
    if (!j.id || j.id === closedId) { if (cur) { audio.pause(); cur = null; } el.hidden = true; return; }
    if (cur && cur.id === j.id) return;
    cur = j; picked = j.picked ?? null; playing = -1; audio.pause();
    $('#listenNote', el).textContent = j.note || 'Have a listen, tick the one you like.';
    el.hidden = false; paint();
  }
  $('#listenClose', el).onclick = () => {
    audio.pause(); el.hidden = true;
    if (cur) { closedId = cur.id; store.set('listen.closed', closedId); api('/api/listen/close', { body: {} }).catch(() => {}); }
    cur = null;
  };
  function sendToClaude(msg) {
    const claude = chats.find(c => c.panel.id === 'claudePanel');
    const keep = claude.box.value;                      // don't lose what the owner was typing
    claude.box.value = msg; claude.send(); claude.box.value = keep;
  }
  function flash(btn, label) { btn.textContent = 'SENT ✓'; setTimeout(() => { btn.textContent = label; }, 2500); }
  tell.onclick = async () => {
    if (!cur || picked == null) return;
    try {
      const p = await api('/api/listen/pick', { body: { id: cur.id, n: picked } });
      sendToClaude(`LISTEN pick: I picked #${p.n + 1} "${p.label}" (${p.path})`);
      flash(tell, 'CHOOSE SELECTED');
    } catch (e) { toast(e.message, true); }
  };
  const none = $('#listenNone', el);
  none.onclick = () => {
    if (!cur) return;
    sendToClaude(`LISTEN pick: none of these (${cur.files.map(f => f.label).join(', ')}). Make me new ones.`);
    flash(none, 'NONE');
  };
  load(); setInterval(load, 3000);
})();

// ---------- Talk / Build switch (Claude panel, spec section 5) ----------
// Lever down = TALK (Claude reads and plans, changes nothing). Lever up = BUILD (Claude can edit files).
// Same Claude conversation either way, so a plan made in TALK carries straight into BUILD. Remembered.
function claudeMode() { return store.get('claude.mode', 'build') === 'talk' ? 'talk' : 'build'; }
(function setupTalkBuild() {
  const b = document.getElementById('buildBtn');
  if (!b) return;
  const show = () => {
    const build = claudeMode() === 'build';
    b.textContent = build ? 'BUILD' : 'TALK';
    b.classList.toggle('on', build);
    b.classList.toggle('talk', !build);
  };
  b.onclick = () => {
    store.set('claude.mode', claudeMode() === 'build' ? 'talk' : 'build');
    show(); showPlain();
    toast(claudeMode() === 'build' ? 'BUILD: Claude can change files.' : 'TALK: Claude only reads and plans.');
  };
  show();
})();

// ---------- Model pull-down (Claude panel) ----------
// Picks which Claude model answers. Remembered; takes effect on the next message, same conversation.
(function setupClaudeModel() {
  const s = document.getElementById('claudeModel');
  if (!s) return;
  s.value = store.get('claude.model', '');
  if (s.selectedIndex < 0) s.value = '';
  s.onchange = () => {
    store.set('claude.model', s.value); showPlain();
    toast(`Claude model: ${s.options[s.selectedIndex].text}. Applies to your next message.`);
  };
})();

// ---------- Effort pull-down (Claude panel) ----------
// How hard Claude thinks. AUTO (default) = the server guesses per message; a level = the owner's override, kept until changed.
(function setupClaudeEffort() {
  const s = document.getElementById('claudeEffort');
  if (!s) return;
  s.value = store.get('claude.effort', 'auto');
  if (s.selectedIndex < 0) s.value = 'auto';
  s.onchange = () => {
    store.set('claude.effort', s.value); showPlain();
    toast(s.value === 'auto' ? 'Claude effort: AUTO. Chit chat gets LOW, big jobs HIGH. Each reply shows the level used.'
      : `Claude effort: ${s.options[s.selectedIndex].text} for every message until you change it.`);
  };
})();

// ---------- Model pull-down (Hermes panel) ----------
// Which online model full Hermes thinks with for big jobs (FreeLLMAPI). AUTO = FreeLLMAPI picks.
// The list comes from FreeLLMAPI (only models that are ready and can use tools), so it fills in once FREE LLM is up.
// Green ones at the top = models on this computer (Ollama). Changing it restarts Hermes. Small talk is always the local model.
var hermesModelBox = (function setupHermesModel() {
  const s = document.getElementById('hermesModel');
  if (!s) return { load() {} };
  let busy = false, current = 'auto', count = 0;
  function fill(j) {
    current = j.current || 'auto';
    // Green ones first: models on this computer (Ollama), then AUTO and the FreeLLMAPI ones.
    const locals = (j.locals || []).map(m => ({ id: m.id, name: `${String(m.name).toUpperCase()} · LOCAL`, local: true }));
    const opts = [...locals, { id: 'auto', name: 'AUTO' }, ...(j.models || []).map(m => ({ id: m.id, name: String(m.name).toUpperCase() }))];
    if (!opts.some(o => o.id === current)) opts.splice(locals.length + 1, 0, { id: current, name: current.toUpperCase(), local: current.startsWith('local:') });
    count = opts.length - locals.length;
    s.innerHTML = opts.map(o => `<option value="${esc(o.id)}"${o.local ? ' class="local"' : ''}>${esc(o.name)}</option>`).join('');
    s.value = current;
    s.classList.toggle('dim', !!j.private);
    paint();
    showPlain();
  }
  function paint() { s.classList.toggle('local', String(s.value).startsWith('local:')); }   // the box turns green while a local model is picked
  async function load() { if (busy) return; try { fill(await api('/api/hermes/models')); } catch {} }
  s.onchange = async () => {
    const id = s.value, label = s.options[s.selectedIndex].text;
    busy = true; s.disabled = true;
    toast(`Switching Hermes's big-job model to ${label} (restarting Hermes, about 20 s)…`);
    try { const r = await api('/api/hermes/model', { body: { id } }); current = r.current; toast(r.message); }
    catch (e) { toast(e.message, true); }
    finally { busy = false; s.disabled = false; s.value = current; paint(); showPlain(); }
  };
  // Opening the list while it only has AUTO (FreeLLMAPI was off earlier): try to fetch the full list.
  s.addEventListener('focus', () => { if (count <= 1) load(); });
  load();
  return { load, label: () => (s.selectedIndex >= 0 ? s.options[s.selectedIndex].text : 'AUTO') };
})();

// ---------- TOOLS switches (Hermes panel) ----------
// One lever per Hermes tool (WEB, LIGHTS, BLENDER...). Lever up = Hermes has that tool. Each flip restarts
// Hermes. PRIVATE holds WEB off (shown dim). The list of tools lives in server.js (HERMES_TOOLS).
var hermesToolsBox = (function setupHermesTools() {
  const box = document.getElementById('hermesTools');
  if (!box) return { load() {} };
  let busy = false;
  function fill(j) {
    box.innerHTML = (j.tools || []).map(t =>
      `<button class="mini toggle flip${t.on ? ' active' : ''}${t.locked ? ' locked' : ''}" data-tool="${esc(t.id)}" title="${esc(t.tip + (t.locked ? ' (PRIVATE is on, so it stays off.)' : ' Lever up = on. Flipping restarts Hermes (about 20 s).'))}">${esc(t.label)}</button>`).join('');
  }
  async function load() { if (busy) return; try { fill(await api('/api/hermes/tools')); } catch {} }
  box.onclick = async e => {
    const b = e.target.closest('[data-tool]');
    if (!b || busy) return;
    if (b.classList.contains('locked')) { toast('PRIVATE is on, so WEB stays off. Flip PRIVATE off first.', true); return; }
    const on = !b.classList.contains('active');
    busy = true; b.classList.toggle('active', on);           // lever moves right away
    toast(`${on ? 'Turning on' : 'Turning off'} ${b.textContent} for Hermes (restarting it, about 20 s)…`);
    try { const r = await api('/api/hermes/tool', { body: { id: b.dataset.tool, on } }); fill(r); toast(r.message); }
    catch (err) { toast(err.message, true); }
    finally { busy = false; load(); }
  };
  load();
  return { load };
})();

const hermes = makeChat('hermes');
const claude = makeChat('claude');
setMicMode(micMode);          // show the remembered mic mode (PUSH lit or not)

// Hermes → Claude handoff: granite tidies your rough idea into a clear prompt you can edit.
$('[data-act="handoff"]', hermes.panel).onclick = async e => {
  const btn = e.currentTarget;
  const raw = hermes.box.value.trim() || hermes.lastUserText();
  if (!raw) return toast('Type or say your idea in the Hermes box first.');
  btn.disabled = true; btn.textContent = 'TIDYING...';
  try {
    const r = await api('/api/polish', { body: { text: raw } });
    claude.box.value = r.text || raw;
    claude.box.focus();
    toast('Draft is in the Claude box — check it, then hit SEND.');
  } catch (err) { toast(`Handoff: ${err.message}`, true); }
  finally { btn.disabled = false; btn.innerHTML = '&#x2192; CLAUDE'; }
};

// ---------- token usage box (Claude panel) ----------
// An estimate added up from Claude Code's saved chats (Centauri panel + the Claude desktop app together).
// Big number = "new" tokens (read fresh + written). Hover for the details.
const fmtTok = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'K' : String(n || 0);
function showTokens(t, centauriMsgs) {
  const box = $('#claudeUsage');
  if (!box || !t) return;
  const used = s => s.fresh + s.out;
  $('#tok5h').textContent = fmtTok(used(t.fiveHours));
  $('#tokDay').textContent = fmtTok(used(t.today));
  const line = (name, s) => `${name}: ${fmtTok(used(s))} new tokens (${fmtTok(s.fresh)} read fresh + ${fmtTok(s.out)} written), plus ${fmtTok(s.reused)} reused from cache, over ${s.replies} replies`;
  box.title = 'CLAUDE TOKEN USAGE (estimate)\n' + line('Last 5 hours', t.fiveHours) + '\n' + line('Today', t.today) +
    `\nCentauri messages sent today: ${centauriMsgs || 0}` +
    '\n\nCounts the Centauri panel AND the Claude desktop app. Pro limits reset every 5 hours. Anthropic doesn\'t publish the limit in tokens, so this shows what you used, not what\'s left.';
}

// ---------- status bar ----------
// Systems panel: three switches. COMFYUI up = ComfyUI running. HERMES up = Hermes allowed to run.
// EJECT MODEL lights when no AI model is on the graphics card and ComfyUI is off.
let lastStatus = null, comfyHold = null, freellmBusy = false;
function showSwitches(s) {
  // Optional add-ons (Hermes, ComfyUI, voice, Syncthing) stay hidden until Setup turns them on in config.json.
  for (const [k, on] of Object.entries({ hermes: s.hermesEnabled, comfy: s.comfyEnabled, voice: s.voiceEnabled, sync: s.syncEnabled })) document.body.classList.toggle('no-' + k, !on);
  if (s.ownerName) OWNER = s.ownerName;
  if (s.voiceEnabled && !window.vad && !showSwitches.vadLoading) {       // hands-free listening: load the speech detector only when the voice add-on is on
    showSwitches.vadLoading = true;
    const add = src => new Promise(res => { const el = document.createElement('script'); el.src = src; el.onload = el.onerror = res; document.head.appendChild(el); });
    add('vendor/vad/ort.wasm.min.js').then(() => add('vendor/vad/bundle.min.js'));
  }
  let comfy = !!s.comfy;
  if (comfyHold && Date.now() < comfyHold.until && comfy !== comfyHold.on) comfy = comfyHold.on;   // ComfyUI takes a while to start/stop
  else comfyHold = null;
  $('#comfyBtn').classList.toggle('lit', comfy);
  if (!freellmBusy) $('#freellmBtn').classList.toggle('lit', !!s.freellm);   // FREE LLM follows whether FreeLLMAPI really answers
  if (!!s.freellm !== window._freellmWasUp) { window._freellmWasUp = !!s.freellm; if (s.freellm) hermesModelBox?.load(); }   // FreeLLMAPI came up: fetch its model list
  $('#hermesBtn').classList.toggle('lit', !s.hermesOff);
  if (!privateBusy) showPrivate(!!s.privateMode);
  $('#freeBtn').classList.toggle('lit', !comfy && s.ollama && !s.loaded.length);
}
// ---------- DIALS (SYSTEMS): old needle gauges for Claude and Hermes ----------
// Each dial sweeps 240 degrees. The red arc marks the danger zone; the needle swings there with a little overshoot.
const DIAL_SWEEP = 240;
function dialBuild(el, redFrom) {
  const r = 38, cx = 50, cy = 50, a0 = -90 - DIAL_SWEEP / 2;
  const pt = (deg, rad) => [cx + rad * Math.cos(deg * Math.PI / 180), cy + rad * Math.sin(deg * Math.PI / 180)];
  const arc = (f0, f1, rad) => { const [x0, y0] = pt(a0 + f0 * DIAL_SWEEP, rad), [x1, y1] = pt(a0 + f1 * DIAL_SWEEP, rad);
    return `M${x0.toFixed(1)} ${y0.toFixed(1)} A${rad} ${rad} 0 ${(f1 - f0) * DIAL_SWEEP > 180 ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`; };
  let ticks = '';
  for (let i = 0; i <= 10; i++) {
    const big = i % 5 === 0, [x0, y0] = pt(a0 + i / 10 * DIAL_SWEEP, r), [x1, y1] = pt(a0 + i / 10 * DIAL_SWEEP, r - (big ? 8 : 4));
    ticks += `<line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}" class="${i / 10 >= redFrom ? 'tk red' : 'tk'}"${big ? ' stroke-width="2"' : ''}/>`;
  }
  el.innerHTML = `<svg viewBox="0 0 100 100" aria-hidden="true">
    <circle cx="50" cy="50" r="47" class="bezel"/><circle cx="50" cy="50" r="43" class="face"/>
    <path d="${arc(0, Math.min(redFrom, 1), r)}" class="scale"/>${redFrom < 1 ? `<path d="${arc(redFrom, 1, r)}" class="redzone"/>` : ''}
    ${ticks}
    <g class="needle" style="transform: rotate(${a0 + 90}deg)"><line x1="50" y1="56" x2="50" y2="17"/></g>
    <circle cx="50" cy="50" r="4" class="hub"/>
    <text x="50" y="78" class="dv">--</text>
  </svg><div class="dl">${el.dataset.label}</div>`;
  el.dataset.red = redFrom;
  try { window.skinHooks?.dial?.(el); } catch (e) { console.warn('skin dial', e); }   // LIVERY skins can add layers (glass, bezel screws...)
}
function dialSet(id, frac, text, title, wobble) {
  const el = document.getElementById(id);
  if (!el) return false;
  if (!el.firstChild) dialBuild(el, +el.dataset.redFrom || 0.8);
  const f = frac == null || isNaN(frac) ? 0 : Math.max(0, Math.min(1.04, frac));     // a hair past full = pinned
  const g = el.querySelector('.needle');
  g.style.transform = `rotate(${-DIAL_SWEEP / 2 + f * DIAL_SWEEP}deg)`;
  g.classList.toggle('wobble', !!wobble);
  el.querySelector('.dv').textContent = text;
  if (title) el.title = title;
  const red = frac != null && f >= +el.dataset.red;
  el.classList.toggle('hot', red);
  el.classList.toggle('dead', frac == null);
  return red;
}
const pctText = f => f == null ? '--' : Math.round(f * 100) + '%';
const clockText = ms => new Date(ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
function showDials(d) {
  if (!d || !$('#dials')) return;
  const c = d.claude, h = d.hermes, now = Date.now();
  // Claude MEMORY: the conversation showing in the Claude panel. Claude's window is huge (1M), but past ~140k words
  // it gets slow and forgetful, so the dial's full mark is 200k tokens and the red starts at 140k (same as the old meter).
  const mySess = store.get('claude.session', null);
  let ctx = mySess ? store.get('claude.context', null) : null;
  if (c.busy || (c.session && c.session === mySess && c.context != null)) ctx = c.context ?? ctx;
  const full = Math.min(c.window || 200000, 200000);
  let red = dialSet('dCMem', ctx == null ? 0 : ctx / full, ctx == null ? 'NEW' : pctText(ctx / full),
    ctx == null ? 'New conversation.' : `About ${Math.round(ctx * 0.75 / 1000)}k words in this conversation. Red = press NEW soon.`);
  const lim = (w, name) => {
    if (!w) return [null, '--', `${name}: no reading yet. It shows up after Claude's next job.`];
    if (w.resets && now > w.resets) return [0, '0%', `${name}: reset at ${clockText(w.resets)}. Fresh reading after Claude's next job.`];
    return [w.used, pctText(w.used), `${name}: ${pctText(w.used)} used. Resets ${clockText(w.resets)}.`];
  };
  const L = c.limits || {};
  red = dialSet('dC5h', ...lim(L.five, '5-hour limit')) || red;
  // RECHARGE box next to SHIP TIME: the time the 5-hour limit resets (READY once it has)
  const rc = $('#resetClock');
  if (rc) {
    const r = L.five?.resets, ready = !!r && now > r;
    rc.innerHTML = !r ? '--:--' : ready ? 'READY' : shortTime(r);
    rc.classList.toggle('ready', ready);
    $('#resetBox').title = !r ? 'RECHARGE: when Claude\'s 5-hour limit resets. Shows after Claude\'s next job.'
      : ready ? `RECHARGE: the 5-hour limit reset at ${clockText(r)}. Full power.`
      : `RECHARGE: Claude's 5-hour limit resets at ${clockText(r)} (${pctText(L.five.used)} used so far).`;
  }
  red = dialSet('dCWeek', ...lim(L.week, 'Weekly limit')) || red;
  dialSet('dCWork', c.busy ? Math.max(0.06, c.stepsPerMin / 12) : 0, c.busy ? `${c.stepsPerMin}/MIN` : 'IDLE',
    'Steps Claude took in the last minute.', c.busy);
  $('#claudeLamp').classList.toggle('on', red);
  $('#claudeDoing').textContent = c.busy ? '▶ ' + (c.doing || 'Working') : 'IDLE';
  $('#claudeDoing').classList.toggle('busy', !!c.busy);
  // Hermes
  const hf = h.used != null && h.window ? h.used / h.window : null;
  let hred = dialSet('dHMem', hf, hf == null ? '--' : pctText(hf),
    hf == null ? 'No reply yet.' : `Last reply used ${Math.round(h.used / 1000)}k of ${Math.round(h.window / 1000)}k tokens (${h.model}).${hf >= .8 ? ' Start a fresh Hermes chat.' : ''}`);
  const wps = h.speed == null ? null : h.speed * 0.75;
  dialSet('dHSpeed', wps == null ? null : wps / 60, wps == null ? '--' : `${wps < 10 ? wps.toFixed(1) : Math.round(wps)} W/S`,
    `Words per second on its last reply${h.big ? ' (big job: includes reading time)' : ''}.`, h.busy);
  $('#hermesLamp').classList.toggle('on', hred);
  const model = String(h.model || '').replace(/:latest$/, '').toUpperCase();
  $('#hermesDoing').textContent = h.busy ? '▶ ' + (h.doing || 'Working') : `IDLE · ${model || '--'}`;
  $('#hermesDoing').classList.toggle('busy', !!h.busy);
}
// Red zones: Claude memory from 70% (= ~105k words), the rest from 80%.
for (const [id, r] of [['dCMem', .7], ['dC5h', .8], ['dCWeek', .8], ['dCWork', 2], ['dHMem', .8], ['dHSpeed', 2]]) { const el = document.getElementById(id); if (el) el.dataset.redFrom = r; }

async function refreshStatus() {
  try {
    const s = await api('/api/status');
    lastStatus = s;
    showSwitches(s);
    for (const el of $$('.light')) {
      const on = !!s[el.dataset.k];
      el.classList.toggle('on', on);
      el.classList.toggle('off', !on && (el.dataset.k === 'ollama'));
    }
    if (s.gpu) {
      const pct = Math.round((s.gpu.used / s.gpu.total) * 100);
      $('#gpuText').textContent = `${(s.gpu.used / 1024).toFixed(1)} / ${(s.gpu.total / 1024).toFixed(1)} GB`;
      $('#gpuFill').style.width = pct + '%';
      $('#gpuFill').classList.toggle('hot', pct > 80);
    }
    $('#gpuModels').textContent = s.loaded.length ? 'LOADED: ' + s.loaded.map(m => `${m.name} (${m.vramGB} GB)`).join(', ') : 'NO MODEL LOADED';
    showTokens(s.claudeTokens, s.claudeToday);
    try { showDials(s.dials); } catch (e) { console.warn('dials', e); }
    $('#backupSub').textContent = s.backup ? `last: ${ago(s.backup.time)}` : 'last: never';
    if (typeof s.silenced === 'boolean' && s.silenced !== silenced) showSilence(s.silenced);   // switched from the phone
    // Self-check warnings (something Centauri leans on moved, changed or is missing).
    const w = s.warnings || [];
    $('#sysWarn').hidden = !w.length;
    $('#sysWarn').innerHTML = w.map(t => `<li>&#x26A0; ${esc(t)}</li>`).join('');
    statusFails = 0; $('#serverDown').hidden = true;
    showPlain();
  } catch {
    $$('.light').forEach(el => el.classList.remove('on'));
    if (++statusFails >= 2 && !restarting) $('#serverDown').hidden = false;      // two misses in a row = the server really is down
  }
}

// ---------- one plain line per panel: what the switches add up to ----------
// PRIVATE, the Hermes mode, TALK/BUILD, the model and the picked project all change what happens to your
// next message. Instead of reading five switches, each panel says it in one sentence.
var statusFails = 0, restarting = false;      // var: used by the status refresh above
function showPlain() {
  const hp = $('#hermesPlain'), cp = $('#claudePlain');
  if (!hp || !cp) return;
  const p = typeof pickedProject === 'function' && projectList ? pickedProject() : null;
  const priv = $('#privateBtn').classList.contains('active');
  const mode = hermesMode();
  let h;
  if (lastStatus?.hermesOff) h = 'Hermes is switched OFF. Flip HERMES up in SYSTEMS to use it.';
  else if (mode === 'chat') h = 'Just talking. Everything stays on this laptop; no files, no web.';
  else {
    const brain = priv ? 'on this laptop only (slower)' : 'with the free online AI';
    h = mode === 'research' ? `Every message is a look-it-up job, done ${brain}. No files get changed.`
      : `Small talk stays on this laptop. Jobs (files, notes, web) use Hermes's tools, thinking ${brain}.`;
    if (!priv && typeof hermesModelBox !== 'undefined' && hermesModelBox.label) h += ` Job model: ${hermesModelBox.label()}.`;
    if (!priv && lastStatus && !lastStatus.freellm) h += ' FREE LLM is off, so jobs won\'t work until you flip it up.';
  }
  if (p) h += ` Project: ${p.title}.`;
  // Normal case: the sentence lives in the hover pop-up on the panel title. Warnings still show as a line.
  const hWarn = !!lastStatus?.hermesOff || (!priv && mode !== 'chat' && !!lastStatus && !lastStatus.freellm);
  hp.textContent = h;
  hp.classList.toggle('warn', hWarn); hp.hidden = !hWarn;
  $('#hermesHelp')?.setAttribute('data-help', h);
  const sel = $('#claudeModel'), model = sel && sel.value ? sel.options[sel.selectedIndex].text.replace(/\s*\(.*$/, '') : '';
  let c = claudeMode() === 'talk' ? 'Claude reads and plans only. Nothing gets changed until you flip to BUILD.'
    : 'Claude can change files in your vault. It asks first for anything else.';
  if (p && p.local) c = `Blocked: "${p.title}" is LOCAL ONLY, and Claude is online. Use Hermes, or unpick the project.`;
  else {
    if (model) c += ` Model: ${model}.`;
    const eff = store.get('claude.effort', 'auto');
    c += eff === 'auto' ? ' Effort: AUTO.' : ` Effort: ${eff.toUpperCase()}.`;
    if (p) c += ` Project: ${p.title}.`;
  }
  const cWarn = !!(p && p.local);
  cp.textContent = c;
  cp.classList.toggle('warn', cWarn); cp.hidden = !cWarn;
  $('#claudeHelp')?.setAttribute('data-help', c);
}

// ---------- hover help → TIPS tab (2026-12-05) ----------
// Nothing pops up over the screen any more. Pointing at something with help (data-help on panel titles,
// title on buttons) writes that help into the NOTE BOX's TIPS tab. The browser's own tooltip is stopped by
// lifting the title off while the mouse is on it; it goes back when the mouse leaves, so code that reads
// .title still works. The last tip stays in the box, so you can move the mouse over to read it.
(function () {
  const what = $('#tipWhat'), text = $('#tipText');
  let cur = null, lifted = '';
  function putBack() {
    if (cur && lifted && !cur.hasAttribute('title')) cur.setAttribute('title', lifted);   // code may have set a newer one meanwhile
    cur = null; lifted = '';
  }
  function nameOf(el) {
    const s = (el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || '').replace(/\s+/g, ' ').trim();
    return s.length > 40 ? s.slice(0, 40) + '…' : s;
  }
  function show(el) {
    if (!text || el.closest('[data-vview="tips"]')) return;        // keep the tip on screen while reading it
    let t = el.getAttribute('data-help') || lifted;
    // A thing inside a bigger area with its own help (a dial inside TELEMETRY): show the thing's tip, then the area's.
    const area = el.parentElement?.closest('[data-help]');
    if (area && area.getAttribute('data-help') !== t) t = (t ? t + '\n\n' : '') + area.getAttribute('data-help');
    if (!t) return;
    text.textContent = t; text.scrollTop = 0;
    if (what) what.textContent = nameOf(el) || 'TIP';
  }
  document.addEventListener('mouseover', e => {
    const el = e.target.closest && e.target.closest('[title],[data-help]');
    if (el === cur) return;
    putBack();
    if (!el) return;
    cur = el;
    if (el.hasAttribute('title')) { lifted = el.getAttribute('title'); el.removeAttribute('title'); }
    show(el);
  });
  // Some code refreshes a title every few seconds (the dials). If that happens to the thing under the mouse,
  // lift it off again so the browser's own pop-up can't sneak back, and show the fresh words.
  new MutationObserver(list => {
    if (list.some(m => m.target === cur) && cur.hasAttribute('title')) {
      lifted = cur.getAttribute('title'); cur.removeAttribute('title');
      if (!cur.hasAttribute('data-help')) { const top = text?.scrollTop || 0; show(cur); if (text) text.scrollTop = top; }
    }
  }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['title'] });
  // Long tip: while the mouse is on something with a tip, the mouse wheel scrolls the TIPS box instead of the page.
  // Once the box reaches its top/bottom (or the tip fits), the wheel scrolls the page as normal.
  document.addEventListener('wheel', e => {
    if (!text || text.closest('[data-vview]').hidden || text.contains(e.target) || !e.target.closest) return;
    const onTip = e.target.closest('[data-help],[title]') || (cur && cur.contains(e.target));
    if (!onTip) return;
    if (text.scrollHeight <= text.clientHeight) return;
    const down = e.deltaY > 0;
    const atEnd = down ? text.scrollTop + text.clientHeight >= text.scrollHeight - 1 : text.scrollTop <= 0;
    if (atEnd) return;
    e.preventDefault();
    text.scrollTop += e.deltaY;
  }, { passive: false });
  document.addEventListener('mouseout', e => { if (!e.relatedTarget) putBack(); });   // mouse left the window
})();

// ---------- RESTART (SYSTEMS) ----------
// Restarts the hidden server (so code changes load) and then reloads this window. No Task Manager needed.
$('#restartBtn').onclick = async () => {
  const btn = $('#restartBtn');
  const working = chats.some(c => c.isBusy()) || lastStatus?.claudeBusy;
  if (working && !confirm('An AI is in the middle of a job. Restarting now ends that job. Restart anyway?')) return;
  btn.disabled = true; btn.textContent = 'RESTARTING…'; restarting = true;
  try { await api('/api/restart', { body: {} }); }
  catch (e) { btn.disabled = false; btn.innerHTML = '&#x21BB; RESTART CENTAURI'; restarting = false; return toast(e.message, true); }
  // Wait for the old server to go away, then for the new one to answer, then reload the page.
  await new Promise(r => setTimeout(r, 1200));
  for (let i = 0; i < 60; i++) {
    try { await api('/api/status'); location.reload(); return; } catch {}
    await new Promise(r => setTimeout(r, 500));
  }
  restarting = false; btn.disabled = false; btn.innerHTML = '&#x21BB; RESTART CENTAURI';
  toast('The server didn\'t come back after 30 seconds. Close this window and open Centauri again from the desktop icon.', true);
};
refreshStatus();
setInterval(refreshStatus, 6000);

// ---------- Claude permissions ----------
// Claude can't show "may I?" pop-ups here, so it writes its requests down and they show up in SYSTEMS.
// APPROVE = Centauri adds them to Claude's settings file. ✕ = say no to that one.
async function loadPerms() {
  let p;
  try { p = await api('/api/perms'); } catch { return; }
  const n = p.pending.length;
  $('#perms').hidden = !n;
  if (!n) return;
  $('#permsTitle').textContent = `CLAUDE IS ASKING FOR ${n} PERMISSION${n === 1 ? '' : 'S'}`;
  $('#permsList').innerHTML = p.pending.map(r => `<li title="${esc(r.rule)}"><span>${esc(r.why || r.rule)}</span>`
    + `<button class="mini" data-deny="${esc(r.rule)}" title="Say no to this one">&#x2715;</button></li>`).join('');
}
$('#permsApprove').onclick = async () => {
  try { const r = await api('/api/perms/approve', { body: {} }); toast(`Approved ${r.approved}. Start a new Claude chat (NEW) so it takes effect.`); }
  catch (e) { toast(`Permissions: ${e.message}`, true); }
  loadPerms();
};
$('#permsList').onclick = async e => {
  const b = e.target.closest('[data-deny]');
  if (!b) return;
  try { await api('/api/perms/deny', { body: { rule: b.dataset.deny } }); } catch (err) { toast(err.message, true); }
  loadPerms();
};
loadPerms();
setInterval(loadPerms, 15000);

// ---------- SECRETS (SYSTEMS) ----------
// Names of the passwords/keys saved through Claude's SECRET box (never the values). FORGET deletes one.
async function loadSecrets() {
  let list;
  try { list = await api('/api/secrets'); } catch { return; }
  $('#secretsCount').textContent = list.length ? `(${list.length})` : '';
  $('#secretsList').innerHTML = list.length
    ? list.map(s => `<li title="${esc(s.reason)}"><span>${esc(s.name)}${s.saved ? ` <span class="dim">· ${esc(s.saved.slice(0, 10))}</span>` : ''}</span>`
      + `<button class="mini" data-forget="${esc(s.name)}" title="Delete this saved secret">FORGET</button></li>`).join('')
    : '<li><span class="dim">None saved yet. Claude asks with a SECRET box when it needs one.</span></li>';
}
$('#secretsList').onclick = async e => {
  const b = e.target.closest('[data-forget]');
  if (!b || !confirm(`Forget the saved secret "${b.dataset.forget}"? Claude would have to ask for it again.`)) return;
  try { await api('/api/secrets/forget', { body: { name: b.dataset.forget } }); toast(`Forgot ${b.dataset.forget}`); } catch (err) { toast(err.message, true); }
  loadSecrets();
};
$('#secretsBox').addEventListener('toggle', () => { if ($('#secretsBox').open) loadSecrets(); });
loadSecrets();
setInterval(loadSecrets, 30000);

// ---------- live permission pop-ups ----------
// While Claude or Hermes is working and needs permission, a box shows in that AI's panel, just above
// the typing box. ALLOW = just this once, ALWAYS = remember it, DENY = no. No answer in 2 minutes = DENY.
const askSeen = new Set();
function askBeep() {
  if (silenced) return;
  try {
    const ac = new AudioContext(), o = ac.createOscillator(), g = ac.createGain();
    o.type = 'square'; o.frequency.value = 880; g.gain.value = 0.05;
    o.connect(g); g.connect(ac.destination); o.start();
    o.frequency.setValueAtTime(660, ac.currentTime + 0.12); o.stop(ac.currentTime + 0.25);
    o.onended = () => ac.close();
  } catch {}
}
async function loadAsks() {
  let list;
  try { list = await api('/api/asks'); } catch { return; }
  for (const agent of ['hermes', 'claude']) {
    const panel = $(`#${agent}Panel`);
    let box = $('.asks', panel);
    if (!box) { box = document.createElement('div'); box.className = 'asks'; $('.composer', panel).before(box); }
    const mine = list.filter(a => a.agent === agent);
    // Something is waiting for the owner's answer: the YOU logo blinks bright (even while the AI is "thinking").
    const scope = $('.scope', panel);
    if (scope) scope.classList.toggle('asking', mine.length > 0);
    // Keep boxes that are still waiting; add new ones; drop finished ones.
    for (const el of $$('.ask', box)) if (!mine.some(a => a.id === el.dataset.id)) el.remove();
    for (const a of mine) {
      let el = $(`.ask[data-id="${a.id}"]`, box);
      if (!el && a.kind === 'secret') {
        // SECRET box: a password field (dots only). The value goes to Centauri and is saved; Claude only gets [SECRET:name].
        el = document.createElement('div');
        el.className = 'ask question secret'; el.dataset.id = a.id;
        el.innerHTML = `<div class="ask-title">&#x1F512; ${esc(a.title)}</div><div class="ask-q">${esc(a.detail)}</div>`
          + `<div class="ask-type"><input class="ask-secret-input" type="password" autocomplete="new-password" spellcheck="false" placeholder="Type or paste it here (shows as dots), then Enter" maxlength="4000">`
          + `<button class="ask-secret-save">SAVE</button><button class="ask-secret-cancel" title="Don't give it">CANCEL</button><span class="ask-left"></span></div>`
          + `<div class="ask-rule">Saved on this computer only. Claude never sees it, only a stand-in. Delete it any time in SYSTEMS &rarr; SECRETS.</div>`;
        box.appendChild(el);
        if (!askSeen.has(a.id)) { askSeen.add(a.id); askBeep(); }
        const log = $('.log', panel);
        if (log) log.scrollTop = log.scrollHeight;
        setTimeout(() => { try { $('.ask-secret-input', el).focus(); } catch {} }, 50);
      }
      if (!el && a.kind === 'question') {
        // Claude is asking the owner something: its choices as buttons, plus a box to type any other answer.
        el = document.createElement('div');
        el.className = 'ask question'; el.dataset.id = a.id;
        el.innerHTML = `<div class="ask-title">&#x2753; ${esc(a.title)}</div><div class="ask-q">${md(a.detail)}</div>`
          + (a.options.length ? `<div class="ask-btns ask-opts">${a.options.map(o => `<button class="ask-opt" data-answer="${esc(o)}">${esc(o)}</button>`).join('')}</div>` : '')
          + `<div class="ask-type"><input class="ask-text" placeholder="…or type your own answer, then Enter" maxlength="4000">`
          + `<button class="ask-send">SEND</button><button class="ask-skip" title="Don't answer: Claude uses its best judgment">SKIP</button><span class="ask-left"></span></div>`;
        box.appendChild(el);
        if (!askSeen.has(a.id)) { askSeen.add(a.id); askBeep(); }
        const log = $('.log', panel);
        if (log) log.scrollTop = log.scrollHeight;
      }
      if (!el) {
        el = document.createElement('div');
        el.className = 'ask'; el.dataset.id = a.id;
        el.innerHTML = `<div class="ask-title">&#x26A0; ${esc(a.title)}</div><pre class="ask-detail">${esc(a.detail)}</pre>`
          + `<div class="ask-btns"><button class="ask-allow" data-choice="allow" title="Yes, just this once">ALLOW</button>`
          + (a.always ? `<button class="ask-always" data-choice="always" title="Yes, and don't ask again: ${esc(a.always)}">ALWAYS</button>` : '')
          + `<button class="ask-deny" data-choice="deny" title="No">DENY</button><span class="ask-left"></span></div>`
          + (a.always ? `<div class="ask-rule">ALWAYS would allow from now on: ${esc(a.always)}</div>` : '');
        box.appendChild(el);
        if (!askSeen.has(a.id)) { askSeen.add(a.id); askBeep(); }
        const log = $('.log', panel);
        if (log) log.scrollTop = log.scrollHeight;
      }
      const s = Math.ceil(a.left / 1000);
      $('.ask-left', el).textContent = s >= 120 ? `${Math.ceil(s / 60)} min` : `${s} s`;
    }
  }
}
document.addEventListener('click', async e => {
  const b = e.target.closest('.ask [data-choice]');
  if (!b) return;
  const el = b.closest('.ask');
  $$('button', el).forEach(x => { x.disabled = true; });
  try { await api('/api/asks/answer', { body: { id: el.dataset.id, choice: b.dataset.choice } }); el.remove(); }
  catch (err) { toast(err.message, true); el.remove(); }
});
// Answering Claude's question: tap a choice, or type and press SEND / Enter. SKIP = Claude decides.
async function answerQuestion(el, body) {
  $$('button, input', el).forEach(x => { x.disabled = true; });
  try {
    await api('/api/asks/answer', { body: { id: el.dataset.id, ...body } });
    const panel = el.closest('.panel') || $('#claudePanel');
    const log = $('.log', panel);
    if (log && body.text) {
      const div = document.createElement('div');
      div.className = 'msg sys';
      div.innerHTML = `<div class="body">You answered: ${esc(body.text)}</div>`;
      log.appendChild(div); log.scrollTop = log.scrollHeight;
    }
    el.remove();
  } catch (err) { toast(err.message, true); $$('button, input', el).forEach(x => { x.disabled = false; }); if (/already ended/.test(err.message)) el.remove(); }
}
// SECRET box: SAVE / Enter sends the value (never shown in the chat log), CANCEL gives nothing.
async function answerSecret(el, cancel) {
  const inp = $('.ask-secret-input', el);
  const v = cancel ? '' : inp.value;
  if (!cancel && !v.trim()) return toast('Type the secret first, or press CANCEL.', true);
  $$('button, input', el).forEach(x => { x.disabled = true; });
  try {
    await api('/api/asks/answer', { body: { id: el.dataset.id, ...(cancel ? { choice: 'skip' } : { choice: 'answer', text: v }) } });
    inp.value = '';
    const log = $('.log', el.closest('.panel') || $('#claudePanel'));
    if (log) {
      const div = document.createElement('div');
      div.className = 'msg sys';
      div.innerHTML = `<div class="body">${cancel ? 'You cancelled the SECRET box.' : 'Secret saved. Claude got only the stand-in.'}</div>`;
      log.appendChild(div); log.scrollTop = log.scrollHeight;
    }
    el.remove();
  } catch (err) { toast(err.message, true); $$('button, input', el).forEach(x => { x.disabled = false; }); if (/already ended/.test(err.message)) el.remove(); }
}
document.addEventListener('click', e => {
  const el = e.target.closest('.ask.secret');
  if (!el) return;
  if (e.target.closest('.ask-secret-save')) answerSecret(el, false);
  if (e.target.closest('.ask-secret-cancel')) answerSecret(el, true);
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || !e.target.classList?.contains('ask-secret-input')) return;
  e.preventDefault();
  answerSecret(e.target.closest('.ask.secret'), false);
});
document.addEventListener('click', e => {
  const el = e.target.closest('.ask.question');
  if (!el || el.classList.contains('secret')) return;
  const opt = e.target.closest('.ask-opt');
  if (opt) return answerQuestion(el, { choice: 'answer', text: opt.dataset.answer });
  if (e.target.closest('.ask-send')) {
    const t = $('.ask-text', el).value.trim();
    if (!t) return toast('Type an answer first, or tap one of the choices.', true);
    return answerQuestion(el, { choice: 'answer', text: t });
  }
  if (e.target.closest('.ask-skip')) return answerQuestion(el, { choice: 'skip' });
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || !e.target.classList?.contains('ask-text')) return;
  e.preventDefault();
  const el = e.target.closest('.ask.question'), t = e.target.value.trim();
  if (el && t) answerQuestion(el, { choice: 'answer', text: t });
});
loadAsks();
setInterval(loadAsks, 1500);

// ---------- backup ----------
// The button runs it right away. Every 30 minutes it also runs by itself, but only if the vault
// or the chats changed since last time.
async function doBackup(auto = false) {
  const b = $('#backupBtn');
  if (b.classList.contains('busy')) return;
  // Send only the chat messages that haven't been put into the shared memory yet.
  const since = store.get('memory.lastAt', 0);
  const chats = {};
  for (const agent of ['hermes', 'claude']) {
    chats[agent] = store.get(`${agent}.history`, []).filter(m => (m.role === 'user' || m.role === 'bot') && (m.t ? m.t > since : since === 0)
      && !m.local                                   // LOCAL ONLY / PRIVATE talk never goes into the shared memory
      && (agent !== 'claude' || m.talk));           // Claude logs its own BUILD work in Sessions.md; only TALK chats need summarizing (no more double entries)
  }
  const startedAt = Date.now();
  if (auto) {
    // Chats count as "changed" only if they're newer than the last automatic try (so a failed summary doesn't repeat every 30 min).
    const tried = Math.max(since, store.get('autoBackup.lastTry', 0));
    const newChat = Object.values(chats).some(list => list.some(m => (m.t || 0) > tried));
    const { changed } = await api('/api/vault-changed').catch(() => ({ changed: false }));
    if (!changed && !newChat) return;
    store.set('autoBackup.lastTry', startedAt);
  }
  b.classList.add('busy');
  // In ComfyUI mode, don't load Hermes's model just to write the memory: it would steal the graphics card.
  const skipMemory = auto && !!lastStatus?.comfy;
  try {
    const r = await api('/api/backup', { body: { chats, skipMemory } });
    if (r.memoryOk) store.set('memory.lastAt', startedAt);
    toast((auto ? '✔ Auto-archive: ' : '✔ ') + [r.message, ...(r.memory || [])].join('  ·  '), !auto && !r.memoryOk);
    refreshStatus();
  }
  catch (e) { toast((auto ? 'AUTO-ARCHIVE FAILED: ' : 'ARCHIVE FAILED: ') + e.message, true); }
  finally { b.classList.remove('busy'); }
}
$('#backupBtn').onclick = () => doBackup(false);
setInterval(() => doBackup(true), 30 * 60 * 1000);

// ---------- inbox & capture ----------
function renderInbox(info) {
  $('#inboxCount').textContent = info.count;
  $('#inboxList').innerHTML = info.latest.length
    ? info.latest.map(t => `<li>${md(t)}</li>`).join('')
    : '<li class="empty">Inbox is empty.</li>';
}
async function loadInbox() { try { renderInbox(await api('/api/inbox')); } catch {} }
async function capture(text) {
  text = (text ?? $('#captureText').value).trim();
  if (!text) return;
  try { renderInbox(await api('/api/capture', { body: { text } })); $('#captureText').value = ''; toast('Added to Inbox.'); loadNotes(); }
  catch (e) { toast(e.message, true); }
}
$('#captureBtn').onclick = () => capture();
$('#captureText').addEventListener('keydown', e => { if (e.key === 'Enter') capture(); });
$('#captureMic').onclick = () => micClick($('#captureMic'), t => capture(t));
$('#organizeBtn').onclick = () => {
  claude.box.value = 'Please go through my Inbox.md and organize it: move each item into the right Project, Daily or Reference note (create notes if needed), link related notes, then clear the moved items from the Inbox. Tell me briefly what went where.';
  claude.box.focus();
  toast('Request is ready in the Claude box — hit SEND when you want it.');
};
loadInbox();
setInterval(loadInbox, 20000);

// ---------- notes, search, daily ----------
function noteItem(n, today) {
  const isToday = n.mtime && new Date(n.mtime).toDateString() === today;
  return `<li class="click" data-rel="${esc(n.rel)}">${esc(n.rel.replace(/\.md$/, ''))}${isToday ? '<span class="new">● TODAY</span>' : ''}
    <span class="meta">${n.line ? esc(n.line) : (n.mtime ? 'changed ' + ago(n.mtime) : '')}</span></li>`;
}
async function loadNotes() {
  if ($('#searchText').value.trim()) return;
  try {
    const notes = await api('/api/notes');
    const today = new Date().toDateString();
    $('#noteList').innerHTML = notes.map(n => noteItem(n, today)).join('') || '<li class="empty">No notes yet.</li>';
  } catch {}
}
let searchTimer;
$('#searchText').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    const q = $('#searchText').value.trim();
    if (!q) return loadNotes();
    try {
      const hits = await api('/api/search?q=' + encodeURIComponent(q));
      $('#noteList').innerHTML = hits.map(n => noteItem(n, '')).join('') || '<li class="empty">No matches.</li>';
    } catch (e) { toast(e.message, true); }
  }, 300);
});
$('#noteList').onclick = e => {
  const li = e.target.closest('[data-rel]');
  if (li) openReader({ rel: li.dataset.rel });
};

// ---------- NOTE BOX: the open note shows right under the list. Type to change it, SAVE writes it back. ----------
const nb = { rel: '', mtime: 0, saved: '', crlf: false };
const nbDirty = () => !!nb.rel && $('#nbText').value !== nb.saved;
function nbShowState(msg = '') {
  const dirty = nbDirty();
  $('#nbSave').disabled = !dirty;
  $('#nbState').textContent = dirty ? 'not saved yet' : msg;
  $('#noteBox').classList.toggle('dirty', dirty);
}
function nbOkToLeave() {
  return !nbDirty() || confirm(`"${nb.rel.replace(/\.md$/i, '')}" has changes that aren't saved yet. Throw them away?`);
}
async function openReader(where) {
  if (!nbOkToLeave()) return;
  try {
    const r = await api('/api/read?rel=' + encodeURIComponent(where.rel));
    const text = r.text.replace(/\r\n/g, '\n');
    Object.assign(nb, { rel: r.rel, mtime: r.mtime, saved: text, crlf: /\r\n/.test(r.text) });
    $('#nbTitle').textContent = r.rel.replace(/\.md$/i, '');
    $('#nbTitle').title = r.rel;
    $('#nbText').value = text;
    $('#nbText').scrollTop = 0;
    nbShowState();
    $('#noteBox').hidden = false;
    $('#vaultPanel').classList.add('noteopen');
    $('#noteBox').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  } catch (e) { toast(e.message, true); }
}
function closeNote() {
  if (!nbOkToLeave()) return;
  nb.rel = '';
  $('#noteBox').hidden = true;
  $('#vaultPanel').classList.remove('noteopen');
}
async function saveNote() {
  if (!nbDirty()) return;
  const text = $('#nbText').value;
  try {
    const r = await api('/api/save-note', { body: { rel: nb.rel, text: nb.crlf ? text.replace(/\n/g, '\r\n') : text, mtime: nb.mtime } });
    nb.mtime = r.mtime; nb.saved = text;
    nbShowState('saved ✓');
    toast('Saved.');
  } catch (e) { toast(e.message, true); }
}
$('#nbText').addEventListener('input', () => nbShowState());
$('#nbText').addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveNote(); } });
$('#nbSave').onclick = saveNote;
$('#nbClose').onclick = closeNote;
$('#nbObsidian').onclick = () => api('/api/open-note', { body: { rel: nb.rel } }).then(() => toast('Opened in Obsidian.')).catch(e => toast(e.message, true));
$('#nbCopy').onclick = async () => {
  try { await navigator.clipboard.writeText($('#nbText').value); toast('Note copied. Paste it with Ctrl+V.'); }
  catch { toast('Copy failed: select the text and press Ctrl+C.', true); }
};
window.addEventListener('beforeunload', e => { if (nbDirty()) { e.preventDefault(); e.returnValue = ''; } });

// NOTE BOX tabs: NOTES / FOLDERS / CAPTURE / COPY / JOT / TIPS
const NOTE_TABS = ['notes', 'folders'];   // the tabs where an open note shows under the list
function vaultTab(tab) {
  if (!$(`#vaultTabs [data-vtab="${tab}"]`)) tab = 'notes';
  $$('#vaultTabs [data-vtab]').forEach(b => b.classList.toggle('on', b.dataset.vtab === tab));
  $$('#vaultPanel [data-vview]').forEach(v => { v.hidden = v.dataset.vview !== tab; });
  $('#noteBox').hidden = !nb.rel || !NOTE_TABS.includes(tab);
  store.set('vaultTab', tab);
  if (tab === 'folders') loadFolder(store.get('vaultFolder', ''));
  if (tab === 'copy') $('#vaultTabs [data-vtab="copy"]').classList.remove('news');
  if (tab === 'jot') loadJot();
}

// JOT tab: scratch pad that saves itself a second after you stop typing.
let jotTimer = null, jotLoaded = false;
async function loadJot() {
  if (jotTimer) return;                       // unsaved typing: keep what's on screen
  try { const r = await api('/api/jot'); $('#jotText').value = r.text; jotLoaded = true; $('#jotState').textContent = ''; }
  catch (e) { toast(e.message, true); }
  $('#jotText').focus({ preventScroll: true });
}
async function saveJot() {
  clearTimeout(jotTimer); jotTimer = null;
  if (!jotLoaded) return;
  try { await api('/api/jot', { body: { text: $('#jotText').value } }); $('#jotState').textContent = 'saved ✓'; }
  catch (e) { $('#jotState').textContent = 'NOT saved: ' + e.message; }
}
$('#jotText').addEventListener('input', () => {
  $('#jotState').textContent = 'typing...';
  clearTimeout(jotTimer); jotTimer = setTimeout(saveJot, 1000);
});
$('#jotText').addEventListener('blur', () => { if (jotTimer) saveJot(); });
$('#vaultTabs').onclick = e => { const b = e.target.closest('[data-vtab]'); if (b) vaultTab(b.dataset.vtab); };

async function loadFolder(rel) {
  try {
    const r = await api('/api/browse?rel=' + encodeURIComponent(rel || ''));
    store.set('vaultFolder', r.rel);
    const parts = r.rel ? r.rel.split('/') : [];
    $('#folderPath').innerHTML = `<a data-folder="">VAULT</a>` + parts.map((p, i) => ` / <a data-folder="${esc(parts.slice(0, i + 1).join('/'))}">${esc(p)}</a>`).join('');
    const name = p => esc(p.split('/').pop());
    $('#folderList').innerHTML =
      (r.rel ? `<li class="click" data-folder="${esc(parts.slice(0, -1).join('/'))}">&#x2191; up</li>` : '') +
      r.folders.map(f => `<li class="click folder" data-folder="${esc(f)}">&#x25B8; ${name(f)}</li>`).join('') +
      r.files.map(f => `<li class="click" data-rel="${esc(f)}">${name(f).replace(/\.md$/i, '')}</li>`).join('') ||
      '<li class="empty">Nothing here.</li>';
  } catch (e) { if (rel) loadFolder(''); else toast(e.message, true); }
}
$('#folderPath').onclick = e => { const a = e.target.closest('[data-folder]'); if (a) loadFolder(a.dataset.folder); };
$('#folderList').onclick = e => {
  const f = e.target.closest('[data-folder]'); if (f) return loadFolder(f.dataset.folder);
  const li = e.target.closest('[data-rel]'); if (li) openReader({ rel: li.dataset.rel });
};
vaultTab(store.get('vaultTab', 'notes'));
$('#dailyBtn').onclick = async () => {
  try { const r = await api('/api/daily', { body: {} }); openReader({ rel: r.rel }); loadNotes(); }
  catch (e) { toast(e.message, true); }
};
loadNotes();
setInterval(loadNotes, 30000);

// ---------- systems & launchers ----------
$('#comfyBtn').onclick = async () => {
  const btn = $('#comfyBtn'), turnOn = !btn.classList.contains('lit');
  btn.classList.toggle('lit', turnOn);                       // lever moves right away
  try {
    toast((await api(turnOn ? '/api/comfy' : '/api/comfy/stop', { body: {} })).message);
    comfyHold = { on: turnOn, until: Date.now() + (turnOn ? 90000 : 10000) };
    setTimeout(refreshStatus, 3000);
  }
  catch (e) { toast(e.message, true); refreshStatus(); }
};
// PRIVATE (Hermes panel): Hermes thinks only with granite on this laptop and stays off the internet.
var privateBusy = false;   // var: the status refresh can run before this line
function showPrivate(on) {
  $('#privateBtn').classList.toggle('active', on);
  $('#hermesPanel').classList.toggle('private', on);
  const tag = $('#hermesTag');
  tag.textContent = on ? 'PRIVATE · THIS LAPTOP ONLY' : 'ONLINE JOBS';
  tag.className = `tag ${on ? 'cyan' : 'amber'}`;
  showPlain();
}
$('#privateBtn').onclick = async () => {
  if (privateBusy) return;
  const btn = $('#privateBtn'), turnOn = !btn.classList.contains('active');
  privateBusy = true; showPrivate(turnOn);                  // lever moves right away
  toast(turnOn ? 'Switching Hermes to private mode (restarting it, about 20 s)…' : 'Switching Hermes back to online models (restarting it, about 20 s)…');
  try { const r = await api('/api/hermes/private', { body: { on: turnOn } }); showPrivate(r.privateMode); toast(r.message); }
  catch (e) { toast(e.message, true); }
  finally { privateBusy = false; refreshStatus(); hermesModelBox?.load(); hermesToolsBox?.load(); }
};
$('#hermesBtn').onclick = async () => {
  const btn = $('#hermesBtn'), turnOn = !btn.classList.contains('lit');
  btn.classList.toggle('lit', turnOn);
  try { toast((await api('/api/hermes/switch', { body: { on: turnOn } })).message); }
  catch (e) { toast(e.message, true); }
  refreshStatus();
};
// FREE LLM: start or close FreeLLMAPI (Hermes's free online brain for big jobs).
$('#freellmBtn').onclick = async () => {
  if (freellmBusy) return;
  const btn = $('#freellmBtn'), turnOn = !btn.classList.contains('lit');
  freellmBusy = true; btn.classList.toggle('lit', turnOn);   // lever moves right away
  if (turnOn) toast('Starting FreeLLMAPI…');
  try { toast((await api(turnOn ? '/api/freellm' : '/api/freellm/stop', { body: {} })).message); }
  catch (e) { toast(e.message, true); }
  finally { freellmBusy = false; refreshStatus(); }
};
$('#freeBtn').onclick = async () => {
  try {
    const r = await api('/api/free-gpu', { body: {} });
    toast(r.unloaded ? 'GPU freed — model unloaded.' : 'GPU was already free.');
    refreshStatus();
  }
  catch (e) { toast(e.message, true); }
};
(async () => {
  try {
    const ls = await api('/api/launchers');
    $('#launchers').innerHTML = ls.map(l => `<button data-id="${esc(l.id)}">${esc(l.label.toUpperCase())}</button>`).join('');
    try { window.skinHooks?.launchers?.($('#launchers')); } catch (e) { console.warn('skin launchers', e); }   // LIVERY skins (skin.js)
    $('#launchers').onclick = e => {
      const b = e.target.closest('[data-id]');
      if (b) api('/api/launch', { body: { id: b.dataset.id } }).then(() => toast(`Opening ${b.textContent}...`)).catch(err => toast(err.message, true));
    };
  } catch {}
})();

// ---------- projects ----------
// One card per note in the vault's Projects folder. The note's properties (status, next, mode, local)
// are edited in Obsidian. Click a card = work on that project: Hermes switches to the project's mode,
// both AIs are told which project it is, and a LOCAL ONLY project keeps everything on this laptop
// (PRIVATE goes on, Claude won't take messages). Click it again to let go. ↗ opens the note.
var projectList = [];      // var: the chat panels can ask before the first load finishes
function pickedName() { return store.get('project.picked', ''); }
function pickedProject() { return projectList.find(p => p.name === pickedName()) || null; }
function hermesMode() { const m = store.get('hermes.mode', 'build'); return ['chat', 'research', 'build'].includes(m) ? m : 'build'; }

function showHermesMode() {
  const m = hermesMode();
  document.querySelectorAll('#hermesMode [data-mode]').forEach(b => {
    b.classList.toggle('on', b.dataset.mode === m);
    b.setAttribute('aria-checked', b.dataset.mode === m);
  });
}
function setHermesMode(m, quiet) {
  store.set('hermes.mode', m);
  showHermesMode(); showPlain();
  if (!quiet) toast({ chat: 'Hermes: CHAT (just talking, stays on this laptop)', research: 'Hermes: RESEARCH (looks things up, changes no files)', build: 'Hermes: BUILD (does jobs with its tools)' }[m]);
}
document.querySelectorAll('#hermesMode [data-mode]').forEach(b => { b.onclick = () => setHermesMode(b.dataset.mode); });
showHermesMode();

function showPicked() {
  const p = pickedProject();
  document.querySelectorAll('[data-projtag]').forEach(t => {
    t.innerHTML = p ? `PROJECT: <b>${esc(p.title)}</b>${p.local ? ' <span class="localtag">LOCAL ONLY</span>' : ''} <button class="projclear" title="Stop working on this project">✕</button>` : '';
    t.classList.toggle('local', !!(p && p.local));
  });
  document.querySelectorAll('#projectCards .card').forEach(c => c.classList.toggle('picked', !!p && c.dataset.name === p.name));
  $('#claudePanel').classList.toggle('blocked-local', !!(p && p.local));
  showPlain();
}
function pickProject(name) {
  if (!name || name === pickedName()) { store.set('project.picked', ''); showPicked(); toast('No project picked.'); return; }
  store.set('project.picked', name);
  const p = pickedProject();
  showPicked();
  if (!p) return;
  setHermesMode(p.mode, true);
  if (p.local && !$('#privateBtn').classList.contains('active')) $('#privateBtn').click();   // LOCAL ONLY: Hermes stays on this laptop
  toast(`Working on ${p.title}. Hermes: ${p.mode.toUpperCase()}.` + (p.local ? ' LOCAL ONLY: PRIVATE on, Claude is off-limits.' : ''));
}
document.addEventListener('click', e => { if (e.target.closest('.projclear')) pickProject(''); });

async function loadProjects() {
  try {
    projectList = await api('/api/projects');
    const statusClass = s => 'st-' + String(s || 'none').toLowerCase().replace(/[^a-z]+/g, '-');
    $('#projectCards').innerHTML = projectList.length ? projectList.map(p => `<div class="card${p.local ? ' local' : ''}" data-name="${esc(p.name)}" data-rel="${esc(p.rel)}" title="Click to work on this project">
      <button class="card-open" data-open="${esc(p.rel)}" title="Open the note in Obsidian">↗</button>
      <h3>${esc(p.title)}</h3>
      <div class="card-tags">${p.status ? `<span class="st ${statusClass(p.status)}">${esc(p.status.toUpperCase())}</span>` : ''}<span class="md">${esc(p.mode.toUpperCase())}</span>${p.local ? '<span class="localtag">LOCAL ONLY</span>' : ''}</div>
      ${p.steps.length ? `<ul>${p.steps.map(s => `<li>${esc(s)}</li>`).join('')}</ul>` : '<div class="empty">No next step yet.</div>'}</div>`).join('')
      : '<div class="empty">No projects yet. Add a note to the Projects folder and it shows up here.</div>';
    showPicked();
  } catch {}
}
$('#projectCards').onclick = e => {
  const open = e.target.closest('[data-open]');
  if (open) { api('/api/open-note', { body: { rel: open.dataset.open } }).catch(err => toast(err.message, true)); return; }
  const c = e.target.closest('.card[data-name]');
  if (c) pickProject(c.dataset.name);
};
loadProjects();
setInterval(loadProjects, 60000);

// ---------- big viewer (both galleries) ----------
// Click a picture or video to see it big. Left/right arrows = previous/next, C = check, Esc = close.
const viewer = (() => {
  let items = [], i = 0, hooks = null;
  const el = $('#viewer'), stage = $('#vwStage');
  function show() {
    const it = items[i];
    if (!it) return close();
    stage.innerHTML = it.kind === 'video'
      ? `<video src="${it.src}" controls autoplay playsinline></video>`
      : `<img src="${it.src}" alt="">`;
    $('#vwName').textContent = it.name;
    $('#vwPos').textContent = `${i + 1} / ${items.length}`;
    const on = hooks.isChecked(it);
    $('#vwCheck').classList.toggle('on', on);
    $('#vwCheck').textContent = on ? 'CHECKED ✓' : 'CHECK';
    $('#vwShow').hidden = !hooks.show;
    $('#vwLayout').hidden = !hooks.layout || it.kind === 'video';
    $('#vwPrev').disabled = i === 0;
    $('#vwNext').disabled = i === items.length - 1;
  }
  function open(list, at, h) { items = list; i = Math.max(0, at); hooks = h; el.hidden = false; show(); }
  function close() { el.hidden = true; stage.innerHTML = ''; }          // removing the video also stops it
  const go = d => { const j = i + d; if (j >= 0 && j < items.length) { i = j; show(); } };
  $('#vwPrev').onclick = () => go(-1);
  $('#vwNext').onclick = () => go(1);
  $('#vwClose').onclick = close;
  $('#vwCheck').onclick = () => { hooks.toggle(items[i]); show(); };
  $('#vwShow').onclick = () => hooks.show?.(items[i]);
  $('#vwLayout').onclick = () => { if (hooks.layout) { hooks.layout(items[i]); close(); } };
  el.addEventListener('click', e => { if (e.target === el || e.target === stage) close(); });   // click the dark area = close
  el.addEventListener('wheel', e => { e.preventDefault(); if (Math.abs(e.deltaY) > 20) go(e.deltaY > 0 ? 1 : -1); }, { passive: false });   // wheel = next / previous, never scrolls the page behind
  window.addEventListener('keydown', e => {
    if (el.hidden) return;
    const k = e.key;
    if (k === 'Escape') close();
    else if (k === 'ArrowLeft') go(-1);
    else if (k === 'ArrowRight') go(1);
    else if (k.toLowerCase() === 'c' && !e.ctrlKey && !e.metaKey) $('#vwCheck').click();
    else if (e.code === 'Space') { const v = $('video', stage); if (v) v.paused ? v.play() : v.pause(); }
    else return;
    e.preventDefault(); e.stopImmediatePropagation();          // the viewer gets these keys, not the rest of the page
  }, true);
  return { open, close };
})();

// Check boxes: click = check / uncheck one. Shift-click = check everything from the last one you clicked to this one.
function checkThumbs(box, attr, sel, t, shift, anchor) {
  const key = t.getAttribute(attr);
  const all = $$(`[${attr}]`, box);
  const a = shift && anchor != null ? all.findIndex(x => x.getAttribute(attr) === anchor) : -1;
  if (a >= 0) {
    const b = all.indexOf(t);
    for (const x of all.slice(Math.min(a, b), Math.max(a, b) + 1)) { sel.add(x.getAttribute(attr)); x.classList.add('sel'); }
  } else {
    sel.has(key) ? sel.delete(key) : sel.add(key);
    t.classList.toggle('sel', sel.has(key));
  }
  return key;
}

// ---------- gallery ----------
// Views: NEWEST (your latest work from every folder), LOOSE (files sitting directly in ComfyUI's output = the
// current job), or one folder (batch, video, ...). Videos show a ▶ and play silently when you point at them.
const galSel = new Set();
let galLoose = 0, galItems = [], galAnchor = null, galRoot = '', galView = store.get('gal.folder', '__newest');
const galSrc = rel => '/gallery/' + rel.split('/').map(encodeURIComponent).join('/');
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 'S'}`;
function galButtons() {
  const n = galSel.size;
  $('#galDelete').disabled = !n;
  $('#galDelete').textContent = n ? `DELETE CHECKED (${n})` : 'DELETE CHECKED';
  $('#galOrganize').disabled = !n && !galLoose;
  $('#galOrganize').textContent = n ? `MOVE CHECKED (${n}) TO FOLDER` : 'ORGANIZE TO FOLDER';
  $('#galNone').hidden = !n;
  $('#galChoose').disabled = !n;
  $('#galChoose').textContent = n ? `CHOOSE SELECTED (${n})` : 'CHOOSE SELECTED';
}
function galFolderBar(folders) {
  const btn = (v, label, count) => `<button class="mini${galView === v ? ' on' : ''}" data-view="${esc(v)}">${esc(label)}${count != null ? ` <b>${count}</b>` : ''}</button>`;
  $('#galFolders').innerHTML = btn('__newest', 'NEWEST') + btn('__loose', 'LOOSE', galLoose)
    + folders.map(f => btn(f.name, f.name, f.count)).join('');
}
function galThumb(i) {
  const media = i.kind === 'video'
    ? `<video muted loop playsinline preload="metadata" src="${galSrc(i.rel)}#t=0.1"></video><span class="play">&#x25B6;</span><span class="dur"></span>`
    : `<img loading="lazy" src="${galSrc(i.rel)}" alt="">`;
  return `<div class="thumb${galSel.has(i.rel) ? ' sel' : ''}${i.kind === 'video' ? ' vid' : ''}" data-rel="${esc(i.rel)}" title="${esc(i.rel)}">`
    + `${media}<span class="check" title="Check (shift-click = check a whole run)"></span></div>`;
}
async function loadGallery() {
  try {
    const g = await api('/api/gallery?folder=' + encodeURIComponent(galView));
    if (!galView.startsWith('__') && !g.folders.some(f => f.name === galView)) {   // that folder is gone
      galView = '__newest'; store.set('gal.folder', galView); loadGallery.key = null; return loadGallery();
    }
    galLoose = g.loose; galItems = g.images; galRoot = g.root || '';
    galFolderBar(g.folders);
    const shown = new Set(g.images.map(i => i.rel));
    for (const r of [...galSel]) if (!shown.has(r)) galSel.delete(r);
    const key = galView + '#' + g.images.map(i => i.rel + i.mtime).join('|');
    if (key === loadGallery.key) return galButtons();      // nothing new: don't reload the pictures
    loadGallery.key = key;
    $('#gallery').innerHTML = g.images.map(galThumb).join('')
      || `<div class="empty">${galView === '__loose' ? 'No loose files. New ComfyUI images show up here.' : 'Nothing in this folder.'}</div>`;
    for (const v of $$('video', $('#gallery'))) {
      const t = v.closest('.thumb');
      v.addEventListener('loadedmetadata', () => {
        const s = Math.round(v.duration || 0);
        $('.dur', t).textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
      });
      t.addEventListener('mouseenter', () => v.play().catch(() => {}));
      t.addEventListener('mouseleave', () => { v.pause(); v.currentTime = 0.1; });
    }
    {
      const vids = g.images.filter(i => i.kind === 'video').length, imgs = g.images.length - vids;
      $('#galCount').textContent = g.total
        ? [imgs && plural(imgs, 'IMAGE'), vids && plural(vids, 'VIDEO')].filter(Boolean).join(' · ') + (g.total > g.images.length ? ` (NEWEST ${g.images.length} OF ${g.total})` : '')
        : '';
    }
    galButtons();
  } catch {}
}
const galHooks = {
  layout: it => window.layoutOpen?.(galRoot ? galRoot.replace(/[\\/]+$/, '') + '\\' + it.rel.replace(/\//g, '\\') : it.rel),
  isChecked: it => galSel.has(it.rel),
  toggle: it => {
    galSel.has(it.rel) ? galSel.delete(it.rel) : galSel.add(it.rel);
    $(`#gallery [data-rel="${CSS.escape(it.rel)}"]`)?.classList.toggle('sel', galSel.has(it.rel));
    galAnchor = it.rel; galButtons();
  },
  show: it => api('/api/gallery/show', { body: { rel: it.rel } }).catch(err => toast(err.message, true)),
};
$('#gallery').addEventListener('mousedown', e => { if (e.shiftKey) e.preventDefault(); });   // no text highlighting on shift-click
$('#gallery').onclick = e => {
  const t = e.target.closest('[data-rel]');
  if (!t) return;
  if (e.shiftKey || e.target.closest('.check')) {
    galAnchor = checkThumbs($('#gallery'), 'data-rel', galSel, t, e.shiftKey, galAnchor);
    return galButtons();
  }
  const list = galItems.map(i => ({ ...i, src: galSrc(i.rel), name: i.rel }));
  viewer.open(list, list.findIndex(i => i.rel === t.dataset.rel), galHooks);
};
$('#galFolders').onclick = e => {
  const b = e.target.closest('[data-view]');
  if (!b || b.dataset.view === galView) return;
  galView = b.dataset.view; store.set('gal.folder', galView);
  galSel.clear(); galAnchor = null; loadGallery.key = null; loadGallery();
};
$('#galNone').onclick = () => { galSel.clear(); galAnchor = null; $$('#gallery .thumb.sel').forEach(t => t.classList.remove('sel')); galButtons(); };
$('#galleryRefresh').onclick = () => { loadGallery.key = null; loadGallery(); };
$('#galDelete').onclick = async () => {
  if (!galSel.size) return;
  try {
    const r = await api('/api/gallery/delete', { body: { rels: [...galSel] } });
    galSel.clear(); galAnchor = null;
    toast(`Moved ${plural(r.deleted, 'file').toLowerCase()} to the Recycle Bin (Mac: Trash).`);
  } catch (e) { toast(`Delete: ${e.message}`, true); }
  loadGallery();
};
// CHOOSE SELECTED: sends the checked pictures (full paths, in gallery order) straight to Claude (the owner, 2026-11-27).
// Anything already typed in the Claude box goes along as what to do with them. While Claude works it arrives as a mid-job note.
$('#galChoose').onclick = () => {
  if (!galSel.size) return;
  const picked = galItems.filter(i => galSel.has(i.rel)).map(i => galRoot ? galRoot.replace(/[\\/]+$/, '') + '\\' + i.rel.replace(/\//g, '\\') : i.rel);
  const extra = claude.box.value.trim();
  claude.box.value = `I picked these ${picked.length} from the gallery (ComfyUI output):\n${picked.map(p => '- ' + p).join('\n')}` + (extra ? `\n\n${extra}` : '');
  claude.send();
  claude.box.value = '';
  galSel.clear(); galAnchor = null; loadGallery.key = null; loadGallery();
  toast(`Sent your ${picked.length} pick${picked.length === 1 ? '' : 's'} to Claude.`);
};
$('#galOrganize').onclick = () => { $('#galFolderRow').hidden = false; $('#galFolder').focus(); };
$('#galFolderCancel').onclick = () => { $('#galFolderRow').hidden = true; };
async function organize() {
  const name = $('#galFolder').value.trim();
  if (!name) return $('#galFolder').focus();
  try {
    const r = await api('/api/gallery/organize', { body: { name, rels: [...galSel] } });
    galSel.clear(); galAnchor = null;
    $('#galFolder').value = ''; $('#galFolderRow').hidden = true;
    toast(`Moved ${plural(r.moved, 'file').toLowerCase()} into "${r.folder}".`);
  } catch (e) { toast(`Organize: ${e.message}`, true); }
  loadGallery.key = null; loadGallery();
}
$('#galFolderGo').onclick = organize;
$('#galFolder').addEventListener('keydown', e => { if (e.key === 'Enter') organize(); if (e.key === 'Escape') $('#galFolderRow').hidden = true; });
loadGallery();
setInterval(loadGallery, 30000);

// ---------- worn console: flip switches go "clack" ----------
// A tiny made-up click (no sound file): a short burst of noise through a filter, like a metal toggle snapping over.
let clickCtx = null;
function switchClick() {
  if (silenced) return;
  try {
    clickCtx ||= new AudioContext();
    const ctx = clickCtx, n = Math.floor(ctx.sampleRate * 0.025);
    const buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 6);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2600; bp.Q.value = 1.2;
    const gain = ctx.createGain(); gain.gain.value = 0.35;
    src.connect(bp).connect(gain).connect(ctx.destination);
    src.start();
  } catch { /* no sound is fine */ }
}
document.addEventListener('click', e => {
  const sw = e.target.closest?.('.flip');
  if (sw && !sw.disabled) switchClick();
}, true);

// ---------- COPY BOX: text to copy lands here (code boxes from replies, or ⧉ on any message) ----------
(() => {
  const box = $('#clipText'), pos = $('#clipPos');
  if (!box) return;
  let clips = store.get('clips', []), at = clips.length - 1;   // oldest first; "at" = the one showing
  const save = () => store.set('clips', clips.slice(-15));
  const show = () => {
    box.value = at >= 0 ? clips[at] : '';
    pos.textContent = `${clips.length ? at + 1 : 0}/${clips.length}`;
    $('#clipPrev').disabled = at <= 0;
    $('#clipNext').disabled = at >= clips.length - 1;
  };
  const flash = () => { box.classList.add('flash'); setTimeout(() => box.classList.remove('flash'), 900); };
  function put(text, { replaceIfGrowing = false } = {}) {
    text = String(text).replace(/\s+$/, '');
    if (!text) return;
    const last = clips[clips.length - 1];
    if (last === text) { at = clips.length - 1; show(); flash(); return; }
    if (replaceIfGrowing && last && text.startsWith(last)) clips[clips.length - 1] = text;   // same reply, still streaming
    else clips.push(text);
    clips = clips.slice(-15); at = clips.length - 1; save(); show(); flash();
    if (store.get('vaultTab') !== 'copy') $('#vaultTabs [data-vtab="copy"]')?.classList.add('news');   // a new clip waits behind the COPY tab
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch { box.focus(); box.select(); return document.execCommand('copy'); }
  }
  $('#clipCopy').onclick = async () => {
    if (!box.value) return toast('The copy box is empty.');
    toast(await copyText(box.value) ? 'Copied. Paste it with Ctrl+V.' : 'Copy failed: select the text and press Ctrl+C.', false);
  };
  $('#clipClear').onclick = () => { if (at < 0) return; clips.splice(at, 1); at = Math.min(at, clips.length - 1); save(); show(); };
  $('#clipPrev').onclick = () => { if (at > 0) { at--; show(); } };
  $('#clipNext').onclick = () => { if (at < clips.length - 1) { at++; show(); } };
  box.addEventListener('input', () => {   // typing or pasting in the box edits the clip showing
    if (at < 0) { clips.push(box.value); at = 0; } else clips[at] = box.value;
    save(); pos.textContent = `${at + 1}/${clips.length}`;
  });
  show();

  // Chat messages: a ⧉ button on each one, and code boxes in AI replies drop into the copy box by themselves.
  const seen = new WeakMap();   // <pre> → text already sent to the box
  function scan(auto) {
    for (const msg of $$('.chat .log .msg.bot, .chat .log .msg.user')) {
      if (!msg.querySelector(':scope > .clipbtn')) {
        const b = document.createElement('button');
        b.className = 'clipbtn'; b.textContent = '⧉'; b.title = 'Put this message in the COPY BOX';
        msg.appendChild(b);
      }
      if (!msg.classList.contains('bot')) continue;
      for (const pre of msg.querySelectorAll('.body pre')) {
        const t = pre.textContent;
        if (seen.get(pre) === t) continue;
        seen.set(pre, t);
        if (auto && t.trim()) put(t, { replaceIfGrowing: true });   // a block still being typed out replaces its earlier half
      }
    }
  }
  document.addEventListener('click', e => {
    const b = e.target.closest('.clipbtn');
    if (b) { const body = b.parentElement.querySelector('.body'); put(body ? body.innerText : ''); vaultTab('copy'); toast('In the COPY BOX.'); return; }
    const pre = e.target.closest('.chat .log .msg pre');
    if (pre && !getSelection().toString()) { put(pre.textContent); vaultTab('copy'); toast('In the COPY BOX.'); }
  });
  // Old messages shown at start-up don't fill the box; only new replies do (once they stop changing for 1.5 s).
  scan(false);
  let t = null;
  const obs = new MutationObserver(() => { clearTimeout(t); t = setTimeout(() => scan(true), 1500); });
  setTimeout(() => { scan(false); $$('.chat .log').forEach(l => obs.observe(l, { childList: true, subtree: true, characterData: true })); }, 2500);
})();

// ---------- CALENDAR: month grid + one-hour alerts (the server's calendar.js does the work) ----------
(() => {
  const grid = $('#calGrid');
  if (!grid) return;
  const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
  const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const t12 = hm => { if (!hm) return ''; let [h, m] = hm.split(':').map(Number); const ap = h < 12 ? 'a' : 'p'; h = h % 12 || 12; return `${h}${m ? ':' + pad(m) : ''}${ap}`; };
  const msg = (text, bad) => { $('#calMsg').textContent = text; $('#calMsg').classList.toggle('bad', !!bad); };
  let shown = new Date(); shown = new Date(shown.getFullYear(), shown.getMonth(), 1);
  let byDay = {}, picked = null, ccName = 'Shared calendar';

  async function load() {
    const first = new Date(shown.getFullYear(), shown.getMonth(), 1);
    const start = new Date(first.getFullYear(), first.getMonth(), 1 - first.getDay());      // the Sunday on or before the 1st
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 41);
    try {
      const r = await api(`/api/calendar?from=${ymd(start)}&to=${ymd(end)}`);
      byDay = {};
      for (const e of r.events) (byDay[e.date] ||= []).push(e);
      ccName = r.google.name || ccName;
      $('#calCcName').textContent = ccName.toUpperCase();
      if (r.google.error) msg(r.google.error, true);
      draw(start, r.today);
    } catch (e) { msg(e.message, true); }
  }
  function draw(start, today) {
    $('#calMonth').textContent = `${MONTHS[shown.getMonth()]} ${shown.getFullYear()}`;
    let h = DAYS.map(d => `<div class="cal-dow">${d}</div>`).join('');
    for (let i = 0; i < 42; i++) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i), key = ymd(d);
      const evs = byDay[key] || [];
      const cls = ['cal-cell', d.getMonth() !== shown.getMonth() ? 'out' : '', key === today ? 'today' : '', key === picked ? 'picked' : '', key < today ? 'past' : ''].join(' ');
      h += `<button class="${cls}" data-day="${key}"><span class="cal-num">${d.getDate()}</span>`
        + evs.slice(0, 3).map(e => `<span class="cal-chip ${e.src}" title="${esc((e.time ? t12(e.time) + ' ' : '') + e.title)}">${e.time ? `<b>${t12(e.time)}</b> ` : ''}${esc(e.title)}</span>`).join('')
        + (evs.length > 3 ? `<span class="cal-more">+${evs.length - 3} more</span>` : '') + '</button>';
    }
    grid.innerHTML = h;
    if (picked) showDay(picked);
  }
  function showDay(key) {
    picked = key;
    $$('.cal-cell', grid).forEach(c => c.classList.toggle('picked', c.dataset.day === key));
    const [y, m, d] = key.split('-').map(Number);
    $('#calDayTitle').textContent = new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).toUpperCase();
    const evs = byDay[key] || [];
    $('#calItems').innerHTML = evs.length ? evs.map(e => `<li class="${e.src}"><span class="cal-dot ${e.src}"></span><b>${e.time ? t12(e.time) : 'all day'}</b><span class="cal-t">${esc(e.title)}${e.where ? ` <i>· ${esc(e.where)}</i>` : ''}${e.repeats ? ' <i>(repeats)</i>' : ''}</span>`
      + (e.src === 'me' ? `<button class="mini danger" data-del="${esc(e.line)}" title="Remove this item${e.repeats ? ' (every time it repeats)' : ''}">&#x2715;</button>` : `<span class="cal-src" title="Change this one in Google Calendar">${esc(ccName)}</span>`) + '</li>').join('')
      : '<li class="empty">Nothing on this day.</li>';
    $('#calDay').hidden = false;
  }
  grid.addEventListener('click', e => { const c = e.target.closest('.cal-cell'); if (c) { showDay(c.dataset.day); $('#calTitle').focus(); } });
  $('#calItems').addEventListener('click', async e => {
    const b = e.target.closest('[data-del]');
    if (!b || !confirm('Remove this item from your calendar?')) return;
    try { await api('/api/calendar/delete', { body: { line: b.dataset.del } }); msg('Removed.'); load(); } catch (err) { msg(err.message, true); }
  });
  $('#calDayClose').onclick = () => { picked = null; $('#calDay').hidden = true; $$('.cal-cell.picked', grid).forEach(c => c.classList.remove('picked')); };
  $('#calPrev').onclick = () => { shown = new Date(shown.getFullYear(), shown.getMonth() - 1, 1); load(); };
  $('#calNext').onclick = () => { shown = new Date(shown.getFullYear(), shown.getMonth() + 1, 1); load(); };
  $('#calToday').onclick = () => { const n = new Date(); shown = new Date(n.getFullYear(), n.getMonth(), 1); load(); };
  $('#calRefresh').onclick = async () => { msg('Fetching the Google calendar…'); try { await api('/api/calendar/refresh', { body: {} }); await load(); msg('Up to date.'); } catch (e) { msg(e.message, true); } };
  $('#calAdd').onclick = async () => {
    if (!picked) return msg('Click a day first.', true);
    const title = $('#calTitle').value.trim();
    try {
      const r = await api('/api/calendar/add', { body: { date: picked, time: $('#calTime').value.trim(), title, every: $('#calEvery').value } });
      $('#calTitle').value = ''; $('#calTime').value = ''; $('#calEvery').value = '';
      msg('Added: ' + r.line.replace(/^- /, ''));
      load();
    } catch (e) { msg(e.message, true); }
  };
  $('#calTitle').addEventListener('keydown', e => { if (e.key === 'Enter') $('#calAdd').click(); });
  load();
  setInterval(load, 5 * 60 * 1000);

  // One-hour alerts: show the banner, say it out loud (unless SILENCE is on). Each alert only once on this computer.
  const seen = new Set(store.get('calSeen', []));
  async function poll() {
    let r; try { r = await api('/api/calendar/alerts?who=laptop'); } catch { return; }
    for (const a of r.alerts) {
      if (seen.has(a.id)) continue;
      seen.add(a.id); store.set('calSeen', [...seen].slice(-50));
      $('#calAlertText').textContent = a.text;
      $('#calAlert').hidden = false;
      if (!silenced) try { const t = await api('/api/tts', { body: { text: 'Reminder. ' + a.text } }); if (t.url) new Audio(t.url).play().catch(() => {}); } catch {}
    }
  }
  $('#calAlertOk').onclick = () => { $('#calAlert').hidden = true; };
  poll(); setInterval(poll, 20000);
})();

