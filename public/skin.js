// LIVERY: switchable skins (paint jobs) for the console.
// Each skin lives in public/skins/<id>/ with skin.css (required) and skin.js (optional), listed in public/skins/skins.json.
// The active skin's CSS is added after style.css, and <body> gets the class "skin-<id>", so a skin only
// restyles things and never changes how they work. CLASSIC = no extra files (the original look).
// Switching reloads the page, so a skin's script only ever runs while that skin is on.
//
// Hooks a skin's skin.js can set on window.skinHooks (app.js calls them):
//   dial(el)       after a needle dial is built (el = the .dial div with its <svg>)
//   launchers(el)  after the launcher keys are drawn (el = #launchers)
// When the skin's script loads late, these are replayed on anything already on screen.
// Sounds: check window.silenced (true = SILENCE is on) before playing anything.
(function () {
  const KEY = 'centauri.livery';
  let id = 'classic';
  try { id = localStorage.getItem(KEY) || 'classic'; } catch (e) {}
  window.skinHooks = window.skinHooks || {};
  window.currentLivery = id;

  function replay() {
    const h = window.skinHooks;
    try { if (h.dial) document.querySelectorAll('.dial').forEach(d => { if (d.querySelector('svg')) h.dial(d); }); } catch (e) { console.warn('skin replay dial', e); }
    try { const l = document.getElementById('launchers'); if (h.launchers && l && l.children.length) h.launchers(l); } catch (e) { console.warn('skin replay launchers', e); }
  }

  function apply(list) {
    const skin = list.find(s => s.id === id);
    if (!skin || id === 'classic') return;
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = `skins/${id}/skin.css?v=${skin.v || 1}`; css.id = 'liveryCss';
    document.head.appendChild(css);
    const addClass = () => document.body.classList.add('skin-' + id);
    document.body ? addClass() : document.addEventListener('DOMContentLoaded', addClass);
    if (skin.js) {
      const s = document.createElement('script');
      s.src = `skins/${id}/skin.js?v=${skin.v || 1}`;
      s.onload = () => (document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', replay) : replay());
      document.head.appendChild(s);
    }
  }

  function fillPicker(list) {
    const sel = document.getElementById('liverySel');
    if (!sel) return;
    sel.innerHTML = list.map(s => `<option value="${s.id}">${s.name}</option>`).join('');
    sel.value = list.some(s => s.id === id) ? id : 'classic';
    sel.onchange = () => { try { localStorage.setItem(KEY, sel.value); } catch (e) {} location.reload(); };
  }

  fetch('skins/skins.json', { cache: 'no-store' })
    .then(r => r.json())
    .then(list => {
      if (!list.some(s => s.id === 'classic')) list.unshift({ id: 'classic', name: 'CLASSIC' });
      apply(list);
      document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', () => fillPicker(list)) : fillPicker(list);
    })
    .catch(e => console.warn('LIVERY list', e));
})();
