// JOBS (phone): what Claude, Hermes and ComfyUI are working on right now, and the jobs that finished lately.
// The phone's JOBS screen shows this, and the phone gives a short buzz when a long job (2 min or more) finishes.
// Shared by server.js and (if you build one) a second computer's phone server. The last 20 finished jobs are kept in data/jobs.json.
'use strict';
const fs = require('fs');
const path = require('path');

module.exports = function makeJobs({ DATA, where = 'laptop' }) {
  const file = path.join(DATA, 'jobs.json');
  let done = [];
  try { done = JSON.parse(fs.readFileSync(file, 'utf8')).filter(j => j && j.id); } catch {}
  const running = new Map();
  const one = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const save = () => { try { fs.writeFileSync(file, JSON.stringify(done.slice(-20), null, 1)); } catch {} };

  // who = 'claude' | 'hermes' | 'comfy'; what = the owner's words (first line), shown on the JOBS screen.
  function start(who, what) {
    const id = `${where}-${who}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    running.set(id, { id, who, where, what: one(what), start: Date.now(), doing: '' });
    return id;
  }
  function doing(id, text) { const j = running.get(id); if (j) j.doing = one(text); }
  function end(id, outcome = 'done') {          // outcome: done | stopped | failed
    const j = running.get(id);
    if (!j) return;
    running.delete(id);
    done.push({ id: j.id, who: j.who, where, what: j.what, start: j.start, end: Date.now(), ms: Date.now() - j.start, outcome });
    done = done.slice(-20);
    save();
  }
  // ComfyUI: counted from its queue (renders and overnight batches); one "job" from first queued to queue empty.
  let comfyId = null;
  function comfyQueue(n, label) {
    if (n > 0 && !comfyId) comfyId = start('comfy', label || 'ComfyUI renders');
    if (comfyId) doing(comfyId, n > 0 ? `${n} render${n === 1 ? '' : 's'} left in the queue` : '');
    if (n === 0 && comfyId) { end(comfyId); comfyId = null; }
  }
  function list() {
    return { where, now: [...running.values()].map(j => ({ ...j, ms: Date.now() - j.start })), done: done.slice(-10).reverse() };
  }
  return { start, doing, end, comfyQueue, list };
};
