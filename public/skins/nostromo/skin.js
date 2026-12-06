// NOSTROMO livery script, round 1: the SYSTEMS panel (see skin.css; hooks are explained in public/skin.js).
// It only ADDS things: picture layers (rocker caps, gauge bezels, key icons, stickers), the RESTART safety
// cover, and quiet sounds. Centauri's own buttons keep doing the real work, untouched.
(function () {
  const BASE = 'skins/nostromo/';
  const url = f => `url("${new URL(BASE + f, document.baseURI).href}")`;

  // glow-through icons (all made for this skin; no app logos are shipped, so an unknown button falls back to a plain key / the gpu icon)
  const SWITCH = { freellmBtn: 'icons/uplink.svg', freeBtn: 'icons/eject.svg' };
  const KEYS = {
    vaultdir: ['icons/dir-vault.svg', 'VAULT'], backupsdir: ['icons/dir-backups.svg', 'BACKUPS'], comfyout: ['icons/dir-comfy.svg', 'OUTPUT'],
    quickshare: ['icons/dir-quickshare.svg', 'QSHARE'],
  };
  const el = (tag, cls, html) => { const e = document.createElement(tag); e.className = cls; e.setAttribute('aria-hidden', 'true'); if (html) e.innerHTML = html; return e; };
  const ico = file => { const s = el('span', 'nst-ico'), i = document.createElement('i'); i.style.setProperty('--ico', url(file)); s.appendChild(i); return s; };

  // ---------- KLAXON: quiet clicks and thunks, made in code (no sound files). Silent while SILENCE is on. ----------
  let ac = null;
  function klaxon(kind) {
    if (window.silenced) return;
    try {
      ac = ac || new (window.AudioContext || window.webkitAudioContext)();
      if (ac.state === 'suspended') ac.resume();
      const t = ac.currentTime;
      const hiss = (dur, type, freq, vol) => {
        const buf = ac.createBuffer(1, Math.ceil(ac.sampleRate * dur), ac.sampleRate), d = buf.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 3);
        const src = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
        src.buffer = buf; f.type = type; f.frequency.value = freq; g.gain.value = vol;
        src.connect(f); f.connect(g); g.connect(ac.destination); src.start(t);
      };
      const thump = (f0, f1, dur, vol) => {
        const o = ac.createOscillator(), g = ac.createGain();
        o.type = 'sine'; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
        g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
        o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + dur + .02);
      };
      if (kind === 'switch') { hiss(.035, 'bandpass', 2600, .10); thump(220, 120, .05, .06); }
      else if (kind === 'key') hiss(.022, 'highpass', 3200, .06);
      else if (kind === 'clack') { hiss(.05, 'bandpass', 1400, .11); thump(300, 160, .06, .05); }
      else if (kind === 'thunk') { hiss(.09, 'lowpass', 500, .22); thump(110, 42, .22, .26); }
    } catch (e) { /* no sound is fine */ }
  }

  // ---------- gauges: metal plate + ring + glowing face behind the needle, glass on top ----------
  window.skinHooks.dial = function (d) {
    if (d.querySelector('.nst-gauge')) return;
    const svg = d.querySelector('svg');
    if (!svg) return;
    d.insertBefore(el('span', 'nst-gauge', '<i class="nst-face"></i>'), svg);
    svg.after(el('span', 'nst-glass'));
  };

  // ---------- keypad: logo + a short word on each key (the full name stays as hover help) ----------
  window.skinHooks.launchers = function (box) {
    box.querySelectorAll('button[data-id]').forEach(b => {
      if (b.querySelector('.nst-ico')) return;
      const name = b.textContent.trim(), k = KEYS[b.dataset.id];
      if (!b.title) b.title = 'Open ' + name;
      b.setAttribute('aria-label', name);
      if (!k) return;                               // a launcher this skin doesn't know: plain lettered key
      b.insertBefore(ico(k[0]), b.firstChild);
      b.dataset.nstLegend = k[1];
    });
  };

  function fitOut() {
    const panel = document.getElementById('dials')?.closest('section.panel');
    if (!panel || panel.dataset.nst) return;
    panel.dataset.nst = '1';

    // rockers: a tilting cap with the logo on it. The word stays as the small plate under it.
    panel.querySelectorAll('.sys-row .sys').forEach(b => {
      const word = b.textContent.trim();
      const rocker = el('span', 'nst-rocker'), cap = el('span', 'nst-cap');
      cap.appendChild(ico(SWITCH[b.id] || 'icons/gpu.svg')); rocker.appendChild(cap);
      b.insertBefore(rocker, b.firstChild);
      b.setAttribute('aria-label', word);
      if (!b.title) b.title = b.id === 'freeBtn' ? 'EJECT MODEL: lit = the graphics card is empty. Press to unload Hermes\'s model from it.' : word;
      b.addEventListener('click', () => {           // amber = busy for a moment, then the lamp shows the real state
        klaxon('switch');
        b.classList.add('nst-busy'); clearTimeout(b._nstBusy);
        b._nstBusy = setTimeout(() => b.classList.remove('nst-busy'), 1600);
      });
    });

    // SERVER ROOM / SECRETS: drop the typed arrow (the hatch draws its own, so there is only one)
    panel.querySelectorAll('.rylos-ops > summary').forEach(s => {
      const t = s.firstChild;
      if (t && t.nodeType === 3) t.nodeValue = t.nodeValue.replace(/^\s*[▸▶]\s*/, '');
      s.classList.add('nst-hatch');
      s.addEventListener('click', () => klaxon('clack'));
    });


    // RESTART: first click lifts the safety cover (and stops there); a second press while it's up goes
    // through to Centauri's own restart. The cover drops back by itself after a few seconds.
    const rb = document.getElementById('restartBtn');
    if (rb) {
      const help = rb.title;
      rb.title = help + ' NOSTROMO: the first click lifts the safety cover, the second press restarts.';
      let timer = 0;
      const drop = () => { clearTimeout(timer); if (rb.classList.contains('nst-armed') && !rb.disabled) { rb.classList.remove('nst-armed'); klaxon('clack'); } };
      rb.parentElement.addEventListener('click', e => {
        if (!(e.target instanceof Element) || e.target.closest('#restartBtn') !== rb) return;
        clearTimeout(timer);
        timer = setTimeout(drop, 4500);
        if (!rb.classList.contains('nst-armed')) {
          e.stopPropagation(); e.preventDefault();   // cover was down: lift it, don't restart yet
          rb.classList.add('nst-armed'); klaxon('clack');
        } else klaxon('thunk');                       // cover is up: the real press
      }, true);
    }
  }
  // every other key on the console: a quiet tick (lever switches: a click). Not the mic / voice / REC / SILENCE
  // buttons, so no click lands in a recording.
  document.addEventListener('pointerdown', e => {
    const b = e.target instanceof Element && e.target.closest('button');
    if (!b || b.disabled || b.closest('.sys-row') || b.id === 'restartBtn') return;
    if (b.matches('.mic, .hold, .micmode, .rec-btn, .silence-btn')) return;
    klaxon(b.classList.contains('flip') ? 'switch' : 'key');
  });
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', fitOut) : fitOut();
})();
