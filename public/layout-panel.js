// ---------- LAYOUT panel (the owner's plan: Reference/LAYOUT panel plan.md) ----------
// A picture with layers on top: text, logo pictures, outline shapes and tick boxes. Drag = move, corner square = size,
// round knob = tilt, click a tick box = tick it. DONE draws the layout at full size, saves it (Desktop\Claude\Layouts)
// and sends Claude the exact numbers. Claude fills the panel with its "layout" tool (the page checks every 3 s).
// Everything is drawn on one canvas, so the saved picture looks exactly like the screen (minus the guide lines).
'use strict';
(function makeLayout() {
  const panel = $('#layoutPanel');
  if (!panel) return;
  const cv = $('#lyCanvas'), stage = $('#lyStage');
  const SIZES = { '8x10': [2400, 3000], '4x6': [1200, 1800], wall: [1800, 840] };
  const OVERLAP = 60;                      // wall: keep text this far from each seam (side screens overlap the middle)
  const SAFE = 75;                        // flyers: keep text 1/4 inch (75 px at 300 dpi) in from the edges
  // Fonts that come with Windows. Any font you have installed works too: add its name to this list.
  const FONTS = ['Times New Roman', 'Bodoni MT', 'Bodoni MT Black', 'Monotype Corsiva', 'Georgia', 'Arial', 'Arial Black', 'Impact',
    'Segoe Script', 'Segoe UI', 'Calibri', 'Cambria', 'Consolas', 'Courier New', 'Comic Sans MS', 'Trebuchet MS', 'Verdana',
    'Palatino Linotype', 'Lucida Handwriting', 'Brush Script MT'];
  const imgs = {};                         // picture cache by path
  const picURL = p => '/layout/file?p=' + encodeURIComponent(p);
  function img(p, then) {
    if (!p) return null;
    if (!imgs[p]) { const i = new Image(); i.onload = () => { then && then(i); draw(); }; i.onerror = () => toast('LAYOUT: could not load ' + p, true); i.src = picURL(p); imgs[p] = i; }
    else if (then && imgs[p].complete) then(imgs[p]);
    return imgs[p];
  }

  let L = { id: '', size: 'picture', picture: '', items: [], note: '' };
  let sel = null, nextId = 1, undo = [], markMode = false, pickMode = false, penMode = false, k = 1, drag = null, snapLines = [];

  // ---- canvas size ----
  function dims() {
    if (SIZES[L.size]) return SIZES[L.size];
    const p = L.picture && imgs[L.picture];
    return p && p.naturalWidth ? [p.naturalWidth, p.naturalHeight] : [1800, 840];
  }
  function fit() {
    const [W, H] = dims();
    const big = panel.classList.contains('ly-big');
    const maxW = Math.max(200, stage.clientWidth - 4), maxH = big ? window.innerHeight - 190 : 620;
    // popped out: fill the width and scroll down tall sheets (readable); in the dashboard: fit the whole thing
    k = big && H / W > 1.6 ? Math.min(1, maxW / W) : Math.min(maxW / W, maxH / H);
    const dpr = window.devicePixelRatio || 1;
    cv.style.width = Math.round(W * k) + 'px'; cv.style.height = Math.round(H * k) + 'px';
    cv.width = Math.round(W * k * dpr); cv.height = Math.round(H * k * dpr);
    draw();
  }

  // ---- item geometry ----
  const fontOf = it => `${it.italic ? 'italic ' : ''}${it.bold ? 'bold ' : ''}${it.size || 100}px "${it.font || 'Times New Roman'}"`;
  const mctx = document.createElement('canvas').getContext('2d');
  function box(it) {
    if (it.type === 'text') {
      mctx.font = fontOf(it);
      const lines = String(it.text || '').split('\n');
      return [Math.max(10, ...lines.map(l => mctx.measureText(l).width)), lines.length * (it.size || 100) * 1.15];
    }
    if (it.type === 'check') { const s = it.size || 30; return [s, s]; }
    if (it.type === 'draw') {                // strokes sit around the layer's center; the box hugs them
      let mx = 20, my = 20;
      for (const s of it.strokes || []) for (const [x, y] of s.pts) { mx = Math.max(mx, Math.abs(x) + s.size / 2); my = Math.max(my, Math.abs(y) + s.size / 2); }
      const sc = it.scale || 1; return [mx * 2 * sc, my * 2 * sc];
    }
    return [it.w || 300, it.h || 300];
  }
  const rad = d => (d || 0) * Math.PI / 180;
  function toLocal(it, p) {               // canvas point → the item's own (unrotated, centered) frame
    const dx = p.x - it.x, dy = p.y - it.y, a = -rad(it.rotate);
    return { x: dx * Math.cos(a) - dy * Math.sin(a), y: dx * Math.sin(a) + dy * Math.cos(a) };
  }
  function hit(p) {
    for (let i = L.items.length - 1; i >= 0; i--) {
      const it = L.items[i]; if (it.hidden) continue;
      const [w, h] = box(it), q = toLocal(it, p), pad = 6 / k;
      if (it.type === 'draw') {                // only grab a drawing where there's ink
        const sc = it.scale || 1;
        if ((it.strokes || []).some(s => s.pts.some(([x, y]) => Math.hypot(x * sc - q.x, y * sc - q.y) <= s.size * sc / 2 + 8 / k))) return it;
        continue;
      }
      if (Math.abs(q.x) <= w / 2 + pad && Math.abs(q.y) <= h / 2 + pad) return it;
    }
    return null;
  }
  function handleAt(p) {
    if (!sel || sel.locked || sel.hidden) return null;
    const [w, h] = box(sel), q = toLocal(sel, p), r = 9 / k;
    if (Math.hypot(q.x - (w / 2 + 6 / k), q.y - (h / 2 + 6 / k)) <= r * 1.6) return 'scale';
    if (Math.hypot(q.x, q.y - (-h / 2 - 34 / k)) <= r * 1.6) return 'rotate';
    return null;
  }

  // ---- drawing ----
  function drawItem(c, it, sc) {
    const [w, h] = box(it);
    c.save(); c.translate(it.x, it.y); c.rotate(rad(it.rotate));
    if (it.type === 'text') {
      c.font = fontOf(it); c.fillStyle = it.color || '#ffffff'; c.textAlign = 'center'; c.textBaseline = 'middle';
      const lines = String(it.text || '').split('\n'), lh = (it.size || 100) * 1.15;
      if (it.stroke > 0) {                    // black (or chosen) outline around the letters, drawn under the fill
        c.lineJoin = 'round'; c.miterLimit = 2; c.lineWidth = it.stroke * 2; c.strokeStyle = it.strokeColor || '#000000';
        lines.forEach((l, n) => c.strokeText(l, 0, -h / 2 + lh * (n + .5)));
      }
      lines.forEach((l, n) => c.fillText(l, 0, -h / 2 + lh * (n + .5)));
    } else if (it.type === 'image') {
      const im = img(it.path);
      if (im && im.complete && im.naturalWidth) c.drawImage(im, -w / 2, -h / 2, w, h);
    } else if (it.type === 'shape') {
      c.strokeStyle = it.color || '#ffffff'; c.lineWidth = it.line || Math.max(3, Math.min(w, h) / 50); c.lineJoin = 'round';
      const s = it.shape || 'rect';
      if (s === 'rect') c.strokeRect(-w / 2, -h / 2, w, h);
      else if (s === 'ellipse') { c.beginPath(); c.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2); c.stroke(); }
      else {
        c.save(); c.translate(-w / 2, -h / 2); c.scale(w / 100, h / 100); c.lineWidth /= Math.min(w, h) / 100;
        try { c.stroke(new Path2D(s)); } catch {}
        c.restore();
      }
    } else if (it.type === 'draw') {
      const sc = it.scale || 1; c.scale(sc, sc); c.lineCap = c.lineJoin = 'round';
      for (const s of it.strokes || []) {
        c.strokeStyle = c.fillStyle = s.color; c.lineWidth = s.size;
        if (s.pts.length === 1) { c.beginPath(); c.arc(s.pts[0][0], s.pts[0][1], s.size / 2, 0, Math.PI * 2); c.fill(); continue; }
        c.beginPath(); c.moveTo(...s.pts[0]); for (const q of s.pts.slice(1)) c.lineTo(...q); c.stroke();
      }
    } else if (it.type === 'check') {
      const s = it.size || 30, lw = Math.max(2, s / 10);
      c.fillStyle = it.checked ? '#2ee86f' : 'rgba(0,0,0,.55)'; c.fillRect(-s / 2, -s / 2, s, s);
      c.strokeStyle = it.checked ? '#2ee86f' : (it.color || '#ffc23d'); c.lineWidth = lw; c.strokeRect(-s / 2, -s / 2, s, s);
      if (it.checked) {
        c.strokeStyle = '#06210f'; c.lineWidth = lw * 1.4; c.lineCap = 'round'; c.beginPath();
        c.moveTo(-s * .3, 0); c.lineTo(-s * .08, s * .24); c.lineTo(s * .32, -s * .26); c.stroke();
      }
    }
    c.restore();
  }
  function paint(c, W, H, { picture = true, guides = false } = {}) {
    if (picture) {
      c.fillStyle = '#000'; c.fillRect(0, 0, W, H);
      const p = L.picture && img(L.picture);
      if (p && p.complete && p.naturalWidth) {           // cover: fill the canvas, centered, crop the overflow
        const s = Math.max(W / p.naturalWidth, H / p.naturalHeight), pw = p.naturalWidth * s, ph = p.naturalHeight * s;
        c.drawImage(p, (W - pw) / 2, (H - ph) / 2, pw, ph);
      }
    }
    for (const it of L.items) if (!it.hidden) drawItem(c, it);
    if (!guides) return;
    c.save(); c.lineWidth = 2 / k; c.setLineDash([10 / k, 8 / k]); c.font = `${12 / k}px Share Tech Mono, monospace`;
    if (L.size === 'wall') {
      // overlap bands: the side screens sit in front of the middle one; keep text out of these strips
      c.fillStyle = 'rgba(255,75,58,.18)';
      for (const x of [480, 1320]) c.fillRect(x - OVERLAP, 0, OVERLAP * 2, H);
      c.strokeStyle = 'rgba(255,75,58,.9)';
      for (const x of [480, 1320]) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, H); c.stroke(); }
      c.fillStyle = 'rgba(255,75,58,.9)'; c.fillText('SEAM', 486, 16 / k); c.fillText('SEAM', 1326, 16 / k);
      c.fillText('OVERLAP', 480 - OVERLAP + 4 / k, H - 10 / k); c.fillText('OVERLAP', 1320 - OVERLAP + 4 / k, H - 10 / k);
      // any item touching an overlap band gets a red box
      c.setLineDash([]); c.lineWidth = 3 / k; c.strokeStyle = 'rgba(255,40,30,.95)';
      for (const it of L.items) {
        if (it.hidden || it.type !== 'text') continue;
        const [w, h] = box(it), a = rad(it.rotate);
        const hw = (Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a))) / 2, hh = (Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a))) / 2;
        const x1 = it.x - hw, x2 = it.x + hw;
        if ([480, 1320].some(x => x2 > x - OVERLAP && x1 < x + OVERLAP)) c.strokeRect(x1, it.y - hh, hw * 2, hh * 2);
      }
      c.lineWidth = 2 / k; c.setLineDash([10 / k, 8 / k]);
    }
    if (L.size === '8x10' || L.size === '4x6') {
      c.strokeStyle = 'rgba(255,194,61,.85)'; c.strokeRect(SAFE, SAFE, W - SAFE * 2, H - SAFE * 2);
      c.fillStyle = 'rgba(255,194,61,.85)'; c.fillText('SAFE LINE', SAFE + 6 / k, SAFE + 16 / k);
    }
    c.strokeStyle = 'rgba(98,245,154,.95)'; c.setLineDash([]);
    for (const s of snapLines) { c.beginPath(); s.x != null ? (c.moveTo(s.x, 0), c.lineTo(s.x, H)) : (c.moveTo(0, s.y), c.lineTo(W, s.y)); c.stroke(); }
    c.restore();
  }
  function draw() {
    const [W, H] = dims(), c = cv.getContext('2d'), dpr = window.devicePixelRatio || 1;
    c.setTransform(k * dpr, 0, 0, k * dpr, 0, 0);
    c.clearRect(0, 0, W, H);
    paint(c, W, H, { guides: true });
    if (sel && !sel.hidden) {                              // selection frame + size square + tilt knob
      const [w, h] = box(sel), pad = 6 / k;
      c.save(); c.translate(sel.x, sel.y); c.rotate(rad(sel.rotate));
      c.strokeStyle = sel.locked ? '#7d8877' : '#ffc23d'; c.lineWidth = 1.5 / k; c.setLineDash([6 / k, 4 / k]);
      c.strokeRect(-w / 2 - pad, -h / 2 - pad, w + pad * 2, h + pad * 2); c.setLineDash([]);
      if (!sel.locked) {
        c.fillStyle = '#ffc23d'; const r = 9 / k;
        c.fillRect(w / 2 + pad - r, h / 2 + pad - r, r * 2, r * 2);
        c.beginPath(); c.moveTo(0, -h / 2 - pad); c.lineTo(0, -h / 2 - 34 / k); c.stroke();
        c.beginPath(); c.arc(0, -h / 2 - 34 / k, r, 0, Math.PI * 2); c.fill();
      }
      c.restore();
    }
    $('#lyEmpty').hidden = !!(L.picture || L.items.length);
  }

  // ---- keeping state: undo + a copy in the browser so a page reload doesn't lose work ----
  const clean = it => { const o = { ...it }; delete o.img; return o; };
  function snapshot() { undo.push(JSON.stringify(L.items.map(clean))); if (undo.length > 80) undo.shift(); }
  function keep() { store.set('layout.work', { id: L.id, L: { ...L, items: L.items.map(clean) }, nextId }); }
  function changed() { keep(); draw(); layers(); props(); }
  function doUndo() {
    if (!undo.length) return toast('Nothing to undo.');
    const selId = sel && sel.id;
    L.items = JSON.parse(undo.pop()); sel = L.items.find(i => i.id === selId) || null; changed();
  }

  // ---- loading what the server holds (Claude's tool, the gallery, a saved layout) ----
  function adopt(j) {
    const local = store.get('layout.work', null);
    const serverPages = Array.isArray(j.pages) && j.pages.length;
    if (local && local.id === j.id && local.L && (!serverPages || local.L.pages)) { L = local.L; nextId = local.nextId || 1; if (L.pages) L.pages[L.page].items = L.items; }
    else {
      L = { id: j.id, size: j.size || 'picture', picture: j.picture || '', note: j.note || '', items: [] };
      if (Array.isArray(j.pages) && j.pages.length) {
        L.pages = j.pages.map(pg => ({ name: pg.name, picture: pg.picture, size: pg.size, items: (pg.items || []).map(normal) }));
        L.page = 0; L.items = L.pages[0].items;
      } else for (const raw of j.items || []) L.items.push(normal(raw));
      if (j.by === 'claude') toast('Claude opened something in LAYOUT.');
    }
    sel = null; undo = []; markMode = false; $('#lyMark').classList.remove('on');
    $('#lySize').value = L.size; $('#lyNote').textContent = L.note || '';
    if (L.picture) img(L.picture, () => fit());
    L.items.filter(i => i.type === 'image').forEach(i => img(i.path));
    (L.pages || []).forEach(pg => { img(pg.picture); pg.items.filter(i => i.type === 'image').forEach(i => img(i.path)); });
    pagesBar(); fit(); layers(); props(); keep();
  }
  function normal(r) {
    const [W, H] = dims();
    const it = { id: nextId++, type: ['text', 'image', 'shape', 'check', 'draw'].includes(r.type) ? r.type : 'text', x: +r.x || W / 2, y: +r.y || H / 2, rotate: +r.rotate || 0,
      name: r.name || '', hidden: !!r.hidden, locked: !!r.locked };
    if (it.type === 'text') Object.assign(it, { text: r.text ?? 'Text', font: r.font || 'Times New Roman', size: +r.size || 120, color: r.color || '#ffffff', bold: !!r.bold, italic: !!r.italic, stroke: +r.stroke || 0, strokeColor: r.strokeColor || '#000000' });
    if (it.type === 'image') Object.assign(it, { path: r.path, w: +r.w || 600, h: +r.h || 300 });
    if (it.type === 'shape') Object.assign(it, { shape: r.shape || 'rect', w: +r.w || 400, h: +r.h || 400, color: r.color || '#ffffff' });
    if (it.type === 'check') Object.assign(it, { text: r.text ?? r.label ?? '', size: +r.size || 30, checked: !!r.checked, color: r.color || '#ffc23d' });
    if (it.type === 'draw') Object.assign(it, { strokes: Array.isArray(r.strokes) ? r.strokes : [], scale: +r.scale || 1 });
    if (!it.name) it.name = it.type === 'draw' ? 'Drawing' : it.type === 'text' ? String(it.text).split('\n')[0].slice(0, 24) : it.type === 'check' ? `Tick ${it.text}` : it.type;
    return it;
  }
  async function poll() {
    let j; try { j = await api('/api/layout'); } catch { return; }
    if (j.id && j.id !== L.id) adopt(j);
  }
  // Start fresh on the server (new picture or size) but keep the layers the owner already has.
  async function reopen(picture, size) {
    const items = L.items.map(clean);
    try {
      const r = await api('/api/layout/open', { body: { picture, size, items } });
      store.set('layout.work', { id: r.id, L: { id: r.id, size: r.size || size || 'picture', picture: picture || '', note: '', items }, nextId });
      await poll();
    } catch (e) { toast('LAYOUT: ' + e.message, true); }
  }
  window.layoutOpen = path => { reopen(path, $('#lySize').value); panel.scrollIntoView({ behavior: 'smooth', block: 'start' }); toast('Opened in LAYOUT.'); };

  // ---- pages: a set of layouts (e.g. one ad per day) flipped with the arrows; DONE saves them all ----
  const pbar = document.createElement('span'); pbar.className = 'ly-pages'; pbar.hidden = true;
  pbar.innerHTML = '<button class="mini" id="lyPrev" title="Previous picture (Page Up)">&#x25C0; PREV PIC</button>'
    + '<select id="lyPage" title="Pick a page"></select><button class="mini" id="lyNext" title="Next picture (Page Down)">NEXT PIC &#x25B6;</button>';
  $('#lySize').before(pbar);
  function pagesBar() {
    pbar.hidden = !L.pages;
    if (!L.pages) return;
    $('#lyPage').innerHTML = L.pages.map((pg, n) => `<option value="${n}"${n === L.page ? ' selected' : ''}>${n + 1}/${L.pages.length} ${esc(pg.name)}</option>`).join('');
  }
  function goPage(n) {
    if (!L.pages) return;
    n = (n + L.pages.length) % L.pages.length;
    Object.assign(L.pages[L.page], { picture: L.picture, size: L.size, items: L.items });
    L.page = n; const pg = L.pages[n];
    L.picture = pg.picture; L.size = pg.size; L.items = pg.items;
    sel = null; undo = []; $('#lySize').value = L.size;
    if (L.picture) img(L.picture, () => fit());
    pagesBar(); fit(); layers(); props(); keep();
  }
  $('#lyPrev').onclick = () => goPage(L.page - 1);
  $('#lyNext').onclick = () => goPage(L.page + 1);
  $('#lyPage').onchange = e => goPage(+e.target.value);

  // ---- pictures from this computer: PICTURE button or drag and drop ----
  async function upload(file) {
    const r = await fetch('/api/layout/upload?name=' + encodeURIComponent(file.name), { method: 'POST', headers: { 'X-Centauri': '1', 'Content-Type': 'application/octet-stream' }, body: file });
    const j = await r.json(); if (!r.ok) throw new Error(j.error || 'upload failed'); return j.path;
  }
  async function takeFile(file, asLayer) {
    if (!file || !/^image\//.test(file.type)) return toast('That isn\'t a picture.', true);
    try {
      const p = await upload(file);
      if (asLayer) {
        img(p, im => {
          const [W] = dims(), w = W * .4, h = w * im.naturalHeight / im.naturalWidth;
          snapshot(); const it = normal({ type: 'image', path: p, w, h, name: file.name.replace(/\.\w+$/, '') }); L.items.push(it); sel = it; changed();
        });
      } else await reopen(p, $('#lySize').value);
    } catch (e) { toast('LAYOUT: ' + e.message, true); }
  }
  $('#lyPic').onclick = () => $('#lyFile').click();
  $('#lyFile').onchange = e => { takeFile(e.target.files[0], false); e.target.value = ''; };
  stage.addEventListener('dragover', e => { e.preventDefault(); stage.classList.add('drop'); });
  stage.addEventListener('dragleave', () => stage.classList.remove('drop'));
  stage.addEventListener('drop', e => {
    e.preventDefault(); stage.classList.remove('drop');
    const f = e.dataTransfer.files[0]; if (!f) return;
    const asLayer = !!L.picture && !confirm('Use this as the BACKGROUND picture?\n\nOK = background\nCancel = add it on top as a layer (like a logo)');
    takeFile(f, asLayer);
  });

  // ---- mouse on the canvas ----
  const pt = e => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k }; };
  function snapMove(it) {
    snapLines = [];
    if (!$('#lySnap').checked) return;
    const [W, H] = dims(), [w, h] = box(it), t = 10 / k;
    const xs = [W / 2], ys = [H / 2];
    const tryX = (target, off) => { if (Math.abs(it.x + off - target) < t) { it.x = target - off; snapLines.push({ x: target }); return true; } };
    const tryY = (target, off) => { if (Math.abs(it.y + off - target) < t) { it.y = target - off; snapLines.push({ y: target }); return true; } };
    xs.some(x => tryX(x, 0));
    ys.some(y => tryY(y, 0));
    if (L.size === '8x10' || L.size === '4x6') {
      if (!it.rotate) { tryX(SAFE, -w / 2) || tryX(W - SAFE, w / 2); tryY(SAFE, -h / 2) || tryY(H - SAFE, h / 2); }
    }
  }
  cv.addEventListener('pointerdown', e => {
    const p = pt(e);
    if (pickMode) { pickMode = false; cv.classList.remove('picking'); return pickColor(p); }
    if (penMode) {                              // pen: ink goes on the selected drawing layer, or a new one
      snapshot();
      let it = sel && sel.type === 'draw' && !sel.locked && !sel.hidden ? sel : null;
      if (!it) it = newDrawLayer();
      const sc = it.scale || 1, q = toLocal(it, p);
      const stroke = { color: $('#lyPenColor').value, size: Math.max(1, +$('#lyPenSize').value || 12) / sc, pts: [[q.x / sc, q.y / sc]] };
      it.strokes.push(stroke);
      drag = { pen: true, it, stroke }; cv.setPointerCapture(e.pointerId);
      return draw();
    }
    if (markMode) {
      snapshot(); const n = L.items.filter(i => i.type === 'check' && !i.text).length + 1;
      const [W] = dims(); L.items.push(normal({ type: 'check', checked: true, x: p.x, y: p.y, size: Math.round(W / 45), name: `Mark ${n}` }));
      return changed();
    }
    const h = handleAt(p);
    let it = h ? sel : hit(p);
    if (!h && it !== sel) sel = it;
    drag = { mode: h || 'move', it, start: p, sx: e.clientX, sy: e.clientY, moved: false, orig: it && { ...it } };
    if (it) { snapshot(); cv.setPointerCapture(e.pointerId); }
    else drag = null;
    draw(); layers(); props();
  });
  cv.addEventListener('pointermove', e => {
    const p = pt(e);
    if (!drag) { cv.style.cursor = penMode || markMode ? 'crosshair' : handleAt(p) ? 'pointer' : hit(p) ? 'move' : 'default'; return; }
    if (drag.pen) {
      const sc = drag.it.scale || 1, q = toLocal(drag.it, p), last = drag.stroke.pts[drag.stroke.pts.length - 1];
      const pt_ = [Math.round(q.x / sc * 10) / 10, Math.round(q.y / sc * 10) / 10];
      if (Math.hypot(pt_[0] - last[0], pt_[1] - last[1]) * k * sc >= 1.5) { drag.stroke.pts.push(pt_); draw(); }
      return;
    }
    if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 3) drag.moved = true;
    const it = drag.it, o = drag.orig;
    if (it.locked || !drag.moved) return;
    if (drag.mode === 'move') { it.x = o.x + p.x - drag.start.x; it.y = o.y + p.y - drag.start.y; snapMove(it); }
    if (drag.mode === 'scale') {
      const f = Math.max(.05, Math.hypot(p.x - o.x, p.y - o.y) / Math.max(1, Math.hypot(drag.start.x - o.x, drag.start.y - o.y)));
      if (it.type === 'text' || it.type === 'check') it.size = Math.max(4, Math.round(o.size * f));
      else if (it.type === 'draw') it.scale = Math.max(.05, (o.scale || 1) * f);
      else { it.w = Math.max(8, Math.round(o.w * f)); it.h = Math.max(8, Math.round(o.h * f)); }
    }
    if (drag.mode === 'rotate') {
      let a = Math.atan2(p.y - o.y, p.x - o.x) * 180 / Math.PI + 90;
      if (a > 180) a -= 360;
      if ($('#lySnap').checked) { const s = Math.round(a / 15) * 15; if (Math.abs(a - s) < 4) a = s; }
      it.rotate = Math.round(a * 10) / 10;
    }
    draw(); props();
  });
  cv.addEventListener('pointerup', () => {
    if (!drag) return;
    if (drag.pen) { drag = null; return changed(); }
    const { it, moved } = drag;
    if (!moved) {
      undo.pop();                                             // nothing changed: drop the snapshot
      if (it && it.type === 'check' && drag.mode === 'move') { snapshot(); it.checked = !it.checked; }
    }
    drag = null; snapLines = []; changed();
  });

  // ---- color: picker, eyedropper, favorites ----
  async function pickColor(p) {
    const [W, H] = dims(), off = document.createElement('canvas'); off.width = W; off.height = H;
    const c = off.getContext('2d'); paint(c, W, H, { picture: true });
    const d = c.getImageData(Math.round(p.x), Math.round(p.y), 1, 1).data;
    setColor('#' + [d[0], d[1], d[2]].map(v => v.toString(16).padStart(2, '0')).join(''));
  }
  function setColor(hex) {
    if (!sel) return toast('Pick a layer first.');
    snapshot(); sel.color = hex; changed();
  }
  $('#lyDrop').onclick = async () => {
    if (!sel) return toast('Pick a layer first.');
    if (window.EyeDropper) { try { const r = await new EyeDropper().open(); setColor(r.sRGBHex); } catch {} return; }
    pickMode = true; cv.classList.add('picking'); toast('Click the picture where the color is.');
  };
  let favs = store.get('layout.favs', ['#d0101e', '#ffffff', '#000000', '#e8c25a', '#9fd8ff']);
  function paintFavs() {
    $('#lyFavs').innerHTML = favs.map((c, i) => `<button class="ly-fav" data-i="${i}" style="background:${c}" title="${c} (right-click to remove)"></button>`).join('');
  }
  $('#lyFavs').onclick = e => { const b = e.target.closest('[data-i]'); if (b) setColor(favs[+b.dataset.i]); };
  $('#lyFavs').oncontextmenu = e => { const b = e.target.closest('[data-i]'); if (!b) return; e.preventDefault(); favs.splice(+b.dataset.i, 1); store.set('layout.favs', favs); paintFavs(); };
  $('#lyFav').onclick = () => { const c = $('#lyColor').value; if (!favs.includes(c)) { favs.push(c); favs = favs.slice(-12); store.set('layout.favs', favs); paintFavs(); } };
  paintFavs();

  // ---- the selected layer's settings ----
  function props() {
    const it = sel, box_ = $('#lyProps');
    box_.hidden = !it;
    if (!it) return;
    const isText = it.type === 'text';
    $('#lyTextBox').hidden = !isText && it.type !== 'check';
    $('#lyTextBox').placeholder = isText ? 'Text' : 'Label sent to Claude';
    if (document.activeElement !== $('#lyTextBox')) $('#lyTextBox').value = it.text || '';
    if (document.activeElement !== $('#lyFs')) $('#lyFs').value = Math.round(it.type === 'text' || it.type === 'check' ? it.size : it.type === 'draw' ? box(it)[0] : it.w);
    if (document.activeElement !== $('#lyRot')) $('#lyRot').value = Math.round(it.rotate || 0);
    $('#lyB').hidden = $('#lyI').hidden = !isText;
    $('#lyB').classList.toggle('on', !!it.bold); $('#lyI').classList.toggle('on', !!it.italic);
    $('#lyColor').value = /^#[0-9a-f]{6}$/i.test(it.color || '') ? it.color : '#ffffff';
  }
  const edit = (fn) => { if (!sel) return; fn(sel); keep(); draw(); layers(); };
  $('#lyTextBox').onfocus = $('#lyFs').onfocus = $('#lyRot').onfocus = () => snapshot();
  $('#lyTextBox').oninput = e => edit(it => { it.text = e.target.value; });
  $('#lyFs').oninput = e => edit(it => {
    const v = +e.target.value; if (!(v > 0)) return;
    if (it.type === 'text' || it.type === 'check') it.size = v;
    else if (it.type === 'draw') it.scale = (it.scale || 1) * v / Math.max(1, box(it)[0]);
    else { it.h = Math.round(it.h * v / it.w); it.w = v; }
  });
  $('#lyRot').oninput = e => edit(it => { it.rotate = +e.target.value || 0; });
  $('#lyB').onclick = () => { snapshot(); edit(it => { it.bold = !it.bold; }); props(); };
  $('#lyI').onclick = () => { snapshot(); edit(it => { it.italic = !it.italic; }); props(); };
  $('#lyColor').oninput = e => edit(it => { it.color = e.target.value; });
  $('#lyColor').onfocus = () => snapshot();

  // ---- layers list (top row = front). All tick boxes share one row so a sheet of 50 doesn't flood it. ----
  let dragRow = null;
  function layers() {
    const ul = $('#lyLayers'), rows = [];
    const checks = L.items.filter(i => i.type === 'check');
    let checksShown = false;
    for (let n = L.items.length - 1; n >= 0; n--) {
      const it = L.items[n];
      if (it.type === 'check') {
        if (checksShown) continue; checksShown = true;
        const ticked = checks.filter(c => c.checked).length, hid = checks.every(c => c.hidden);
        rows.push(`<li class="ly-checks"><button class="mini ly-eye${hid ? '' : ' on'}" data-checks="eye" title="Show / hide all tick boxes">${hid ? '&#x25CC;' : '&#x25C9;'}</button>`
          + `<span class="ly-name">&#x2611; ${checks.length} TICK BOX${checks.length === 1 ? '' : 'ES'} <b>${ticked} ticked</b></span>`
          + `<button class="mini" data-checks="clear" title="Untick them all">UNTICK ALL</button></li>`);
        continue;
      }
      const fontSel = it.type === 'text'
        ? `<select class="ly-font" data-id="${it.id}" title="Font">${[...new Set([it.font, ...FONTS])].map(f => `<option${f === it.font ? ' selected' : ''} style="font-family:'${esc(f)}'">${esc(f)}</option>`).join('')}</select>` : '';
      const color = it.type === 'text' || it.type === 'shape' ? `<input type="color" class="ly-col" data-id="${it.id}" value="${/^#[0-9a-f]{6}$/i.test(it.color || '') ? it.color : '#ffffff'}" title="Color">` : '';
      rows.push(`<li draggable="true" data-id="${it.id}" class="${sel === it ? 'sel' : ''}${it.hidden ? ' hid' : ''}">`
        + `<span class="ly-grip" title="Drag up/down to change the order">&#x2630;</span>`
        + `<button class="mini ly-eye${it.hidden ? '' : ' on'}" data-act="eye" title="Show / hide">${it.hidden ? '&#x25CC;' : '&#x25C9;'}</button>`
        + `<button class="mini ly-lock${it.locked ? ' on' : ''}" data-act="lock" title="Lock (can't be moved)">${it.locked ? '&#x1F512;&#xFE0E;' : '&#x1F513;&#xFE0E;'}</button>`
        + `<span class="ly-name" title="Double-click to rename">${esc(it.name || it.type)}</span>${fontSel}${color}</li>`);
    }
    ul.innerHTML = rows.join('') || '<li class="empty">No layers yet. Claude adds them, or press + TEXT.</li>';
  }
  const byId = id => L.items.find(i => i.id === +id);
  $('#lyLayers').onclick = e => {
    const ck = e.target.closest('[data-checks]');
    if (ck) {
      snapshot(); const checks = L.items.filter(i => i.type === 'check');
      if (ck.dataset.checks === 'eye') { const h = !checks.every(c => c.hidden); checks.forEach(c => { c.hidden = h; }); }
      else checks.forEach(c => { c.checked = false; });
      return changed();
    }
    const li = e.target.closest('li[data-id]'); if (!li) return;
    const it = byId(li.dataset.id), act = e.target.closest('[data-act]');
    if (act) { snapshot(); if (act.dataset.act === 'eye') it.hidden = !it.hidden; else it.locked = !it.locked; return changed(); }
    if (e.target.closest('select,input')) return;
    sel = it; draw(); layers(); props();
  };
  $('#lyLayers').ondblclick = e => {
    const li = e.target.closest('li[data-id]'); if (!li || !e.target.closest('.ly-name')) return;
    const it = byId(li.dataset.id), n = prompt('Layer name:', it.name || '');
    if (n != null) { snapshot(); it.name = n.trim().slice(0, 40) || it.name; changed(); }
  };
  $('#lyLayers').onchange = e => {
    const it = byId(e.target.dataset.id); if (!it) return;
    snapshot();
    if (e.target.classList.contains('ly-font')) it.font = e.target.value;
    if (e.target.classList.contains('ly-col')) it.color = e.target.value;
    changed();
  };
  $('#lyLayers').addEventListener('dragstart', e => { const li = e.target.closest('li[data-id]'); dragRow = li && +li.dataset.id; });
  $('#lyLayers').addEventListener('dragover', e => { if (dragRow != null) e.preventDefault(); });
  $('#lyLayers').addEventListener('drop', e => {
    e.preventDefault();
    const li = e.target.closest('li[data-id]'); if (!li || dragRow == null) return;
    const from = L.items.findIndex(i => i.id === dragRow), target = byId(li.dataset.id); dragRow = null;
    if (from < 0 || !target || target.id === L.items[from].id) return;
    snapshot(); const [it] = L.items.splice(from, 1);
    const to = L.items.indexOf(target), r = li.getBoundingClientRect();
    // rows run front-to-back, the list runs back-to-front: dropping on a row's top half puts it in front of that row
    L.items.splice(e.clientY < r.top + r.height / 2 ? to + 1 : to, 0, it);
    changed();
  });

  // ---- tool buttons ----
  $('#lySize').onchange = e => { if (L.pages) { L.size = e.target.value; keep(); return fit(); } reopen(L.picture, e.target.value); };
  $('#lyText').onclick = () => { snapshot(); const [W] = dims(); const it = normal({ type: 'text', text: 'Text', size: Math.round(W / 12), name: 'Text' }); L.items.push(it); sel = it; changed(); $('#lyTextBox').focus(); $('#lyTextBox').select(); };
  function newDrawLayer() {
    const [W, H] = dims(), n = L.items.filter(i => i.type === 'draw').length + 1;
    const it = normal({ type: 'draw', x: W / 2, y: H / 2, name: `Drawing ${n}` });
    L.items.push(it); sel = it; layers(); return it;
  }
  function setPen(on) {
    penMode = on; $('#lyPen').classList.toggle('on', on);
    if (on && markMode) { markMode = false; $('#lyMark').classList.remove('on'); }
  }
  $('#lyLayer').onclick = () => { snapshot(); newDrawLayer(); setPen(true); changed(); toast('New drawing layer. PEN is on: draw on the picture.'); };
  $('#lyPen').onclick = () => { setPen(!penMode); toast(penMode ? 'PEN on: draw on the picture. Press PEN again to move things.' : 'PEN off.'); };
  $('#lyMark').onclick = () => { setPen(false); markMode = !markMode; $('#lyMark').classList.toggle('on', markMode); sel = null; draw(); props(); toast(markMode ? 'MARK on: click the picture to drop tick marks.' : 'MARK off.'); };
  $('#lyUndo').onclick = doUndo;
  $('#lyDup').onclick = () => { if (!sel) return toast('Pick a layer first.'); snapshot(); const c = { ...clean(sel), id: nextId++, x: sel.x + 40, y: sel.y + 40, name: (sel.name || '') + ' copy', locked: false }; L.items.splice(L.items.indexOf(sel) + 1, 0, c); sel = c; changed(); };
  $('#lyDel').onclick = () => { if (!sel) return toast('Pick a layer first.'); snapshot(); L.items.splice(L.items.indexOf(sel), 1); sel = null; changed(); };
  $('#lyBig').onclick =() => { panel.classList.toggle('ly-big'); $('#lyBig').innerHTML = panel.classList.contains('ly-big') ? '&#x2923; BACK' : '&#x2922; POP OUT'; fit(); };
  window.addEventListener('keydown', e => {
    if (!panel.contains(document.activeElement) && document.activeElement !== document.body) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && panel.matches(':hover, .ly-big')) { e.preventDefault(); return doUndo(); }
    if (L.pages && (e.key === 'PageUp' || e.key === 'PageDown') && panel.matches(':hover, .ly-big')) { e.preventDefault(); return goPage(L.page + (e.key === 'PageDown' ? 1 : -1)); }
    if (!sel || !panel.matches(':hover, .ly-big')) return;
    if (e.key === 'Delete') { e.preventDefault(); return $('#lyDel').click(); }
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (d && !sel.locked) { e.preventDefault(); snapshot(); const s = e.shiftKey ? 10 : 1; sel.x += d[0] * s; sel.y += d[1] * s; changed(); }
    if (e.key === 'Escape' && panel.classList.contains('ly-big')) $('#lyBig').click();
  });
  window.addEventListener('resize', fit);

  // ---- saved layouts ----
  $('#lySaved').onfocus = async () => {
    try {
      const list = await api('/api/layout/saved');
      $('#lySaved').innerHTML = '<option value="">SAVED...</option>' + list.map(n => `<option>${esc(n)}</option>`).join('');
    } catch {}
  };
  $('#lySaved').onchange = async e => {
    const f = e.target.value; e.target.value = ''; if (!f) return;
    try { await api('/api/layout/load', { body: { folder: f } }); await poll(); toast('Reopened ' + f); } catch (err) { toast('LAYOUT: ' + err.message, true); }
  };

  // ---- DONE: save at full size and tell Claude ----
  const r0 = v => Math.round(v);
  function describe(it) {
    const at = `center (${r0(it.x)}, ${r0(it.y)})`, tilt = it.rotate ? `, tilt ${Math.round(it.rotate * 10) / 10}°` : '', [w, h] = box(it);
    const extra = (it.hidden ? ' [hidden]' : '') + (it.locked ? ' [locked]' : '');
    if (it.type === 'text') return `- ${it.name}: text "${String(it.text).replace(/\n/g, ' / ')}", ${it.font}${it.bold ? ' bold' : ''}${it.italic ? ' italic' : ''} ${r0(it.size)}px ${it.color}${it.stroke ? `, outline ${it.stroke}px ${it.strokeColor}` : ''}, ${at}, box ${r0(w)}x${r0(h)}${tilt}${extra}`;
    if (it.type === 'image') return `- ${it.name}: picture ${it.path}, ${r0(w)}x${r0(h)}, ${at}${tilt}${extra}`;
    if (it.type === 'shape') return `- ${it.name}: outline ${/^(rect|ellipse)$/.test(it.shape) ? it.shape : 'shape'} ${r0(w)}x${r0(h)} ${it.color}, ${at}${tilt}${extra}`;
    if (it.type === 'draw') {
      const cols = [...new Set((it.strokes || []).map(s => s.color))].join(' ');
      return `- ${it.name}: ${OWNER}'s pen drawing, ${(it.strokes || []).length} strokes (${cols || 'empty'}), covers ${r0(w)}x${r0(h)} around ${at}${tilt}${extra}. See preview.jpg.`;
    }
    return '';
  }
  const loaded = p => new Promise(res => { const i = img(p); if (!i || (i.complete && i.naturalWidth)) return res(); i.addEventListener('load', res, { once: true }); i.addEventListener('error', res, { once: true }); setTimeout(res, 8000); });
  async function saveOne() {                // render + save the page that's showing; returns its folder
    await loaded(L.picture); for (const i of L.items) if (i.type === 'image') await loaded(i.path);
    const [W, H] = dims();
    const full = document.createElement('canvas'); full.width = W; full.height = H;
    paint(full.getContext('2d'), W, H, { picture: true });
    const textOnly = document.createElement('canvas'); textOnly.width = W; textOnly.height = H;
    paint(textOnly.getContext('2d'), W, H, { picture: false });
    const items = L.items.map(clean).map(i => { const o = { ...i }; delete o.id; for (const key of ['x', 'y', 'w', 'h', 'size']) if (o[key] != null) o[key] = r0(o[key]); return o; });
    const name = L.pages ? L.pages[L.page].name : L.picture ? L.picture.split(/[\\/]/).pop().replace(/\.\w+$/, '') : 'layout';
    const r = await api('/api/layout/done', { body: { name, preview: full.toDataURL('image/jpeg', .92), textOnly: textOnly.toDataURL('image/png'),
      layout: { size: L.size, width: W, height: H, picture: L.picture, items } } });
    return r.folder;
  }
  $('#lyDone').onclick = async () => {
    if (!L.picture && !L.items.length) return toast('Nothing in LAYOUT yet.');
    const btn = $('#lyDone'); btn.disabled = true; btn.textContent = 'SAVING...';
    if (L.pages) {
      try {
        const start = L.page, lines = [`LAYOUT done: a set of ${L.pages.length} pages, each saved in its own folder (layout.json, preview.jpg, text-only.png). Positions are in canvas pixels.`];
        for (let n = 0; n < L.pages.length; n++) {
          goPage(n); btn.textContent = `SAVING ${n + 1}/${L.pages.length}`;
          const folder = await saveOne(), [W, H] = dims();
          lines.push('', `Page ${n + 1} "${L.pages[n].name}": ${folder}`, `Canvas ${W}x${H}, picture ${L.picture}. Layers, back to front:`, ...L.items.filter(i => i.type !== 'check').map(describe));
        }
        goPage(start);
        const claude = chats.find(c => c.panel.id === 'claudePanel'), typed = claude.box.value.trim();
        claude.box.value = lines.join('\n') + (typed ? `\n\n${typed}` : ''); claude.send(); claude.box.value = '';
        toast('All pages saved and sent to Claude.'); btn.textContent = 'SENT ✓'; setTimeout(() => { btn.textContent = 'DONE'; }, 2500);
      } catch (e) { toast('LAYOUT: ' + e.message, true); btn.textContent = 'DONE'; }
      btn.disabled = false; return;
    }
    try {
      const [W, H] = dims();
      const full = document.createElement('canvas'); full.width = W; full.height = H;
      paint(full.getContext('2d'), W, H, { picture: true });
      const textOnly = document.createElement('canvas'); textOnly.width = W; textOnly.height = H;
      paint(textOnly.getContext('2d'), W, H, { picture: false });
      const items = L.items.map(clean).map(i => { const o = { ...i }; delete o.id; for (const key of ['x', 'y', 'w', 'h', 'size']) if (o[key] != null) o[key] = r0(o[key]); return o; });
      const name = L.picture ? L.picture.split(/[\\/]/).pop().replace(/\.\w+$/, '') : 'layout';
      const r = await api('/api/layout/done', { body: { name, preview: full.toDataURL('image/jpeg', .92), textOnly: textOnly.toDataURL('image/png'),
        layout: { size: L.size, width: W, height: H, picture: L.picture, items } } });
      const checks = L.items.filter(i => i.type === 'check');
      const labelled = checks.filter(c => c.text), marks = checks.filter(c => !c.text && c.checked);
      const lines = [`LAYOUT done: saved in ${r.folder} (layout.json, preview.jpg = the whole layout, text-only.png = layers without the picture).`,
        `Canvas ${W}x${H} (${L.size === 'picture' ? 'the picture\'s own size' : L.size})${L.picture ? `, picture ${L.picture}` : ', no picture'}. Positions are in canvas pixels.`];
      if (labelled.length) lines.push(`Ticked ${labelled.filter(c => c.checked).length} of ${labelled.length}: ${labelled.filter(c => c.checked).map(c => c.text).join(', ') || 'none'}`);
      if (marks.length) lines.push(`Tick marks I dropped (${marks.length}): ${marks.map(m => `(${r0(m.x)}, ${r0(m.y)})`).join(' ')}. Look at preview.jpg to see what they point at.`);
      const rest = L.items.filter(i => i.type !== 'check').map(describe);
      if (rest.length) lines.push('Layers, back to front:', ...rest);
      const claude = chats.find(c => c.panel.id === 'claudePanel');
      const typed = claude.box.value.trim();
      claude.box.value = lines.join('\n') + (typed ? `\n\n${typed}` : ''); claude.send(); claude.box.value = '';
      toast('Layout saved and sent to Claude.');
      btn.textContent = 'SENT ✓'; setTimeout(() => { btn.textContent = 'DONE'; }, 2500);
    } catch (e) { toast('LAYOUT: ' + e.message, true); btn.textContent = 'DONE'; }
    btn.disabled = false;
  };

  // start: show what's there and keep checking for Claude's layouts
  api('/api/layout').then(j => { if (j.id) adopt(j); else { fit(); layers(); } }).catch(() => { fit(); layers(); });
  setInterval(poll, 3000);
  new ResizeObserver(() => fit()).observe(stage);
})();
