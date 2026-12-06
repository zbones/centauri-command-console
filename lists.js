// Lists (phone): one vault note per list, in Lists/. Plain code only (no AI), so lists work even with Ollama off.
// Shared by server.js and (if you build one) a second computer's phone server, so both edit the list notes exactly the same way
// (Syncthing carries the changes between them).
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const DEFAULT_LISTS = ['Groceries', 'Hardware Store', 'To-Do'];
const SHOPPING_LIST = 'Shopping List';    // the old shopping list; Auto uses it when no store is named
const ITEM_RE = /^\s*[-*] \[( |x|X)\] (.*)$/;
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Resolve a path inside a base folder; refuse anything that escapes it.
function inside(base, rel) {
  if (!base) throw new Error('That folder is not set up on this computer');
  const full = path.resolve(base, rel);
  const b = path.resolve(base) + path.sep;
  if (full !== path.resolve(base) && !full.startsWith(b)) throw new Error('Path outside allowed folder');
  return full;
}

async function appendLine(file, line) {
  let txt = '';
  try { txt = await fsp.readFile(file, 'utf8'); } catch {}
  const sep = txt && !txt.endsWith('\n') ? '\n' : '';
  await fsp.writeFile(file, txt + sep + line + '\n', 'utf8');
}

// "Milk, eggs and bread." -> ["Milk", "eggs", "bread"]
function splitItems(text) {
  return String(text || '').replace(/^\s*(?:please\s+)?(?:add|put|buy|get)\s+/i, '')
    .split(/\s*(?:,|;|\n|\band\b)\s*/i)
    .map(s => s.replace(/^[-*\s]+|[.!?\s]+$/g, '').trim()).filter(Boolean).slice(0, 30);
}

module.exports = function makeLists({ VAULT, log = () => {} }) {
  const LISTS_DIR = () => path.join(VAULT, 'Lists');

  function listFile(name) {
    const clean = String(name || '').replace(/[^\p{L}\p{N} '&-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!clean) throw new Error('That list name won\'t work. Use letters and numbers.');
    return { name: clean, file: inside(LISTS_DIR(), clean + '.md') };
  }

  // First run only: create Lists/ with the starter lists and move the old Shopping List.md in.
  // (Only when the folder doesn't exist yet, so a list you delete in Obsidian stays deleted.)
  async function setupLists() {
    if (fs.existsSync(LISTS_DIR())) return;
    await fsp.mkdir(LISTS_DIR(), { recursive: true });
    const old = path.join(VAULT, `${SHOPPING_LIST}.md`);
    if (fs.existsSync(old)) await fsp.rename(old, path.join(LISTS_DIR(), `${SHOPPING_LIST}.md`));
    for (const n of DEFAULT_LISTS) await fsp.writeFile(path.join(LISTS_DIR(), `${n}.md`), `# ${n}\n\n`, 'utf8');
    log('Created Lists/ folder');
  }

  async function readList(name) {
    const { name: n, file } = listFile(name);
    if (!fs.existsSync(file)) throw new Error(`There's no list called ${n}`);
    const items = [];
    for (const l of (await fsp.readFile(file, 'utf8')).split(/\r?\n/)) {
      const m = l.match(ITEM_RE);
      if (m) items.push({ text: m[2].trim(), done: m[1] !== ' ' });
    }
    return { name: n, items };
  }

  async function allLists() {
    await setupLists();
    const names = (await fsp.readdir(LISTS_DIR()))
      .filter(f => f.endsWith('.md') && !f.includes('.sync-conflict')).map(f => f.slice(0, -3));
    const rank = n => { const i = DEFAULT_LISTS.indexOf(n); return i < 0 ? 99 : i; };
    names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    const out = [];
    for (const n of names) {
      try { const l = await readList(n); out.push({ name: l.name, open: l.items.filter(i => !i.done).length }); } catch {}
    }
    return out;
  }

  async function findList(phrase) {
    const want = norm(String(phrase || '').replace(/\s+list$/i, ''));
    if (!want) return null;
    const hit = (await allLists()).find(l => norm(l.name) === want || norm(l.name.replace(/\s+list$/i, '')) === want);
    return hit ? hit.name : null;
  }

  async function addToList(name, what) {
    const { name: n, file } = listFile(name);
    if (!fs.existsSync(file)) throw new Error(`There's no list called ${n}`);
    const items = (Array.isArray(what) ? what : splitItems(what))
      .map(s => String(s).replace(/\r?\n/g, ' ').trim()).filter(Boolean);
    if (!items.length) throw new Error('No items heard');
    for (const it of items) await appendLine(file, `- [ ] ${it}`);
    return { ...(await readList(n)), added: items };
  }

  async function setChecked({ name, index, text, done }) {
    const { name: n, file } = listFile(name);
    const lines = (await fsp.readFile(file, 'utf8')).split(/\r?\n/);
    let k = -1, at = -1;
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(ITEM_RE);
      if (!m) continue;
      k++;
      if (m[2].trim() !== text) continue;
      if (k === index) { at = i; break; }
      if (at < 0) at = i;                      // the file changed (e.g. edited in Obsidian): match by text
    }
    if (at < 0) throw new Error('That item changed. Go back and open the list again.');
    lines[at] = lines[at].replace(/\[( |x|X)\]/, done ? '[x]' : '[ ]');
    await fsp.writeFile(file, lines.join('\n'), 'utf8');
    return readList(n);
  }

  async function clearChecked(name) {
    const { name: n, file } = listFile(name);
    const lines = (await fsp.readFile(file, 'utf8')).split(/\r?\n/);
    const keep = lines.filter(l => { const m = l.match(ITEM_RE); return !(m && m[1] !== ' '); });
    await fsp.writeFile(file, keep.join('\n'), 'utf8');
    return { ...(await readList(n)), removed: lines.length - keep.length };
  }

  async function newList(name) {
    await setupLists();
    const { name: n, file } = listFile(name);
    if (await findList(n)) throw new Error(`There's already a list called ${n}`);
    await fsp.writeFile(file, `# ${n}\n\n`, 'utf8');
    return { name: n, lists: await allLists() };
  }

  async function ensureShoppingList() {
    await setupLists();
    const f = path.join(LISTS_DIR(), `${SHOPPING_LIST}.md`);
    if (!fs.existsSync(f)) await fsp.writeFile(f, `# ${SHOPPING_LIST}\n\n`, 'utf8');
    return SHOPPING_LIST;
  }

  return { LISTS_DIR, DEFAULT_LISTS, SHOPPING_LIST, listFile, setupLists, readList, allLists, findList, splitItems,
    addToList, setChecked, clearChecked, newList, ensureShoppingList, appendLine };
};
module.exports.splitItems = splitItems;
module.exports.appendLine = appendLine;
module.exports.inside = inside;
