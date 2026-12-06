// Centauri REC (top bar): one press = start a screen + mic recording AND hide private things on screen.
// Hides: names you list (shown as a fake one), people's names, LOCAL ONLY project names,
// the Windows user folder in paths, home network addresses, emails, phone numbers and keys.
// Pictures and videos in the panels are blurred, and the note / jot / copy boxes are fogged.
// Press again: the recording stops and saves, and the page reloads to show everything normally again.
// The list of what to hide: data/rec-mask.json on the laptop (Claude edits it when the owner says).
'use strict';
(() => {
  const btn = document.getElementById('recBtn');
  const sub = document.getElementById('recSub');
  if (!btn) return;
  let on = false, since = 0, timer = null, observer = null, rules = [];

  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function makeRules(mask) {
    const r = [];
    for (const [real, fake] of mask.replace || []) r.push([new RegExp(`(?<![\\w])${esc(real)}(?![\\w])`, 'gi'), fake || '[name]']);
    for (const t of mask.private || []) r.push([new RegExp(esc(t), 'gi'), '[private project]']);
    const names = (mask.names || []).slice().sort((a, b) => b.length - a.length).map(esc);
    if (names.length) r.push([new RegExp(`(?<![\\w])(?:${names.join('|')})(?:'s)?(?![\\w])`, 'g'), '[name]']);
    if (mask.user) r.push([new RegExp(`(Users[\\\\/])${esc(mask.user)}(?=[\\\\/]|$|\\s)`, 'gi'), '$1you']);
    r.push(
      [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '•••@•••'],
      [/\b(?:sk-ant-|sk-|ghp_|gho_|github_pat_|hf_|xox[abprs]-|AIza)[A-Za-z0-9_-]{12,}/g, '••••••••'],
      [/(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])/g, '•••.•••.•••.•••'],
      [/(?<![\w.])(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?![\w.])/g, '•••-•••-••••'],
    );
    return r;
  }
  function maskText(s) {
    let out = s;
    for (const [re, to] of rules) out = out.replace(re, to);
    return out;
  }
  const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT', 'NOSCRIPT']);
  function maskNode(n) {
    if (n.nodeType === 3) {
      const p = n.parentNode;
      if (!p || SKIP.has(p.nodeName)) return;
      const v = maskText(n.nodeValue);
      if (v !== n.nodeValue) n.nodeValue = v;
    } else if (n.nodeType === 1 && !SKIP.has(n.nodeName)) {
      if (n.title) { const t = maskText(n.title); if (t !== n.title) n.title = t; }
      for (const c of n.childNodes) maskNode(c);
    }
  }
  function startMasking(mask) {
    rules = makeRules(mask || {});
    document.body.classList.add('rec-on');
    maskNode(document.body);
    observer = new MutationObserver(list => {
      for (const m of list) {
        if (m.type === 'characterData') maskNode(m.target);
        else for (const n of m.addedNodes) maskNode(n);
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  }

  function clock() {
    const s = Math.max(0, Math.floor((Date.now() - since) / 1000));
    sub.textContent = `recording ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }
  function show(st) {
    on = !!st.on;
    btn.classList.toggle('lit', on);
    btn.innerHTML = on ? '&#x25CF; REC' : '&#x25CB; REC';
    clearInterval(timer);
    if (on) { since = st.since || Date.now(); clock(); timer = setInterval(clock, 1000); }
    else sub.textContent = 'safe record';
  }

  btn.onclick = async () => {
    btn.disabled = true;
    try {
      if (!on) {
        const r = await fetch('/api/rec', { method: 'POST', headers: { 'X-Centauri': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ on: true }) }).then(x => x.json());
        if (!r.on) throw new Error('The recording did not start. ' + (r.error || ''));
        show(r); startMasking(r.mask);
      } else {
        sub.textContent = 'saving...';
        const r = await fetch('/api/rec', { method: 'POST', headers: { 'X-Centauri': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ on: false }) }).then(x => x.json());
        sessionStorage.setItem('rec.saved', r.saved || r.file || '');
        location.reload();                                  // brings back the real names on screen
      }
    } catch (e) { (window.toast || alert)(e.message, true); show({ on: false }); }
    btn.disabled = false;
  };

  // After a REC stop the page reloads: say where the video went.
  const saved = sessionStorage.getItem('rec.saved');
  if (saved) {
    sessionStorage.removeItem('rec.saved');
    setTimeout(() => (window.toast || alert)('REC saved: ' + saved.split(/[\\/]/).pop() + ' (Desktop\\Claude\\Recordings)'), 800);
  }
  fetch('/api/rec', { headers: { 'X-Centauri': '1' } }).then(x => x.json()).then(st => { show(st); if (st.on) startMasking(st.mask); }).catch(() => {});
})();
