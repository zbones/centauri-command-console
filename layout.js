// LAYOUT panel (server side). the owner places text, logos, outline shapes and check marks on a picture; DONE saves the layout
// (layout.json + preview.jpg + text-only.png) to Desktop\Claude\Layouts\<name>\ and the page sends the numbers to Claude.
// Claude can fill the panel with its "layout" tool (picture + items), e.g. check boxes next to every number on a sheet.
// Only pictures that were opened on purpose (by Claude, the gallery, an upload or a saved layout) can be served.
'use strict';
const fs = require('fs'), fsp = fs.promises, path = require('path'), os = require('os'), crypto = require('crypto');

const PIC_EXT = /\.(png|jpe?g|webp|gif|bmp)$/i;
const SIZES = { '8x10': [2400, 3000], '4x6': [1200, 1800], wall: [1800, 840] };

module.exports = function makeLayout({ DATA, log, clip }) {
  const STATE = path.join(DATA, 'layout.json');
  const SAVE_DIR = path.join(os.homedir(), 'Desktop', 'Claude', 'Layouts');
  const allowed = new Set();
  let cur = null;
  try { cur = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch {}
  const allowFrom = st => { if (!st) return; if (st.picture) allowed.add(path.resolve(st.picture)); (st.items || []).forEach(i => i.path && allowed.add(path.resolve(i.path))); };
  allowFrom(cur); ((cur && cur.pages) || []).forEach(allowFrom);
  const save = () => { try { fs.writeFileSync(STATE, JSON.stringify(cur, null, 1)); } catch (e) { log('ERROR', 'layout save', e.message); } };

  async function checkPic(p, what) {
    p = String(p || '').trim().replace(/^["']|["']$/g, '');
    if (!p) return '';
    if (!path.isAbsolute(p)) throw new Error(`${what} needs a full path like C:\\...`);
    if (!PIC_EXT.test(p)) throw new Error(`${what} is not a picture (png, jpg, webp)`);
    try { if (!(await fsp.stat(p)).isFile()) throw 0; } catch { throw new Error(`${what} not found: ${p}`); }
    return path.resolve(p);
  }
  function cleanSize(s, picture) {
    s = String(s || '').toLowerCase().replace(/\s/g, '');
    if (s === '8x10' || s === 'poster') return '8x10';
    if (s === '4x6' || s === 'table') return '4x6';
    if (s === 'wall' || s === '1800x840') return 'wall';
    if (s === 'picture' || s === 'own') return 'picture';
    return picture ? 'picture' : '';
  }
  async function cleanItems(items, by) {
    const list = [];
    for (const it of (Array.isArray(items) ? items : []).slice(0, 400)) {
      if (!it || typeof it !== 'object') continue;
      const i = { ...it };
      if (i.type === 'image') { try { i.path = await checkPic(i.path, 'Logo picture'); } catch (e) { if (by === 'claude') throw e; continue; } }
      list.push(i);
    }
    return list;
  }
  // pages = a set of layouts opened together (e.g. 7 drink-special days); the owner flips between them and DONE saves them all
  async function open({ picture, size, items, note, by, pages }) {
    let pg = null;
    if (Array.isArray(pages) && pages.length) {
      pg = [];
      for (const [n, p] of pages.slice(0, 40).entries()) {
        const pic = await checkPic(p.picture, `Page ${n + 1} picture`);
        pg.push({ name: clip(String(p.name || `Page ${n + 1}`), 40), picture: pic, size: cleanSize(p.size || size, pic), items: await cleanItems(p.items, by) });
      }
      ({ picture, size, items } = pg[0]);
    }
    const pic = await checkPic(picture, 'Picture');
    const list = pg ? pg[0].items : await cleanItems(items, by);
    cur = { id: crypto.randomUUID(), picture: pic, size: cleanSize(size, pic), items: list, note: clip(String(note || ''), 200), by: by || 'z', at: Date.now() };
    if (pg) { cur.pages = pg; pg.forEach(allowFrom); }
    allowFrom(cur); save();
    log('LAYOUT', `opened by ${cur.by} |`, path.basename(pic || '(no picture)'), `| ${list.length} item(s)${pg ? ` | ${pg.length} pages` : ''}`);
    return { id: cur.id, size: cur.size, items: list.length, pages: pg ? pg.length : 0 };
  }
  async function upload(name, buf) {
    name = path.basename(String(name || 'picture.png')).replace(/[^\w .()-]/g, '_');
    if (!PIC_EXT.test(name)) throw new Error('Only pictures (png, jpg, webp) can go in LAYOUT');
    const dir = path.join(SAVE_DIR, 'pictures');
    await fsp.mkdir(dir, { recursive: true });
    const f = path.join(dir, name);
    await fsp.writeFile(f, buf);
    allowed.add(f);
    return { path: f };
  }
  const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}`; };
  async function done({ name, layout, preview, textOnly }) {
    if (!layout || typeof layout !== 'object') throw new Error('Nothing to save');
    const safe = String(name || '').replace(/[^\w .-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50) || 'layout';
    const dir = path.join(SAVE_DIR, `${stamp()} ${safe}`);
    await fsp.mkdir(dir, { recursive: true });
    const b64 = s => Buffer.from(String(s || '').replace(/^data:[^,]*,/, ''), 'base64');
    if (preview) await fsp.writeFile(path.join(dir, 'preview.jpg'), b64(preview));
    if (textOnly) await fsp.writeFile(path.join(dir, 'text-only.png'), b64(textOnly));
    await fsp.writeFile(path.join(dir, 'layout.json'), JSON.stringify({ name: safe, savedAt: new Date().toISOString(), ...layout }, null, 1));
    if (cur) { cur.saved = dir; save(); }
    log('LAYOUT', 'saved', dir);
    return { folder: dir };
  }
  async function savedList() {
    let names = [];
    try { names = (await fsp.readdir(SAVE_DIR, { withFileTypes: true })).filter(d => d.isDirectory() && d.name !== 'pictures').map(d => d.name); } catch {}
    return names.sort().reverse().slice(0, 60);
  }
  async function load({ folder }) {
    const dir = path.join(SAVE_DIR, path.basename(String(folder || '')));
    const j = JSON.parse(await fsp.readFile(path.join(dir, 'layout.json'), 'utf8'));
    return open({ picture: j.picture, size: j.size, items: j.items, note: `Reopened: ${j.name}`, by: 'z' });
  }
  function info() { return cur ? { ...cur, w: SIZES[cur.size]?.[0], h: SIZES[cur.size]?.[1] } : {}; }
  function filePath(p) { p = path.resolve(String(p || '')); return allowed.has(p) ? p : null; }
  return { open, upload, done, savedList, load, info, filePath, SAVE_DIR };
};
