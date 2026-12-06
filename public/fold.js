// Fold buttons: CALENDAR and PROJECTS can shrink to just their title bar.
// The ▾ / ▸ button sits at the right end of the title bar; the choice is remembered in this browser.
(function () {
  const PANELS = ['calPanel', 'projectsPanel'];
  for (const id of PANELS) {
    const panel = document.getElementById(id);
    const head = panel && panel.querySelector('.panel-head');
    if (!head) continue;
    const key = 'centauri.fold.' + id;
    const btn = document.createElement('button');
    btn.className = 'mini fold-btn';
    head.appendChild(btn);
    const set = (folded) => {
      panel.classList.toggle('folded', folded);
      btn.innerHTML = folded ? '<span class="fold-arrow">&#x25BC;</span> DEPLOY' : '<span class="fold-arrow">&#x25B2;</span> RETRACT';
      btn.title = folded ? 'DEPLOY: open this panel back up' : 'RETRACT: fold this panel down to just its title bar';
      btn.setAttribute('aria-expanded', String(!folded));
      try { localStorage.setItem(key, folded ? '1' : '0'); } catch (e) {}
    };
    let start = false;
    try { start = localStorage.getItem(key) === '1'; } catch (e) {}
    set(start);
    btn.addEventListener('click', () => set(!panel.classList.contains('folded')));
    // Clicking the title word itself also folds/unfolds.
    const h2 = head.querySelector('h2');
    if (h2) { h2.style.cursor = 'pointer'; h2.addEventListener('click', () => set(!panel.classList.contains('folded'))); }
  }
})();
