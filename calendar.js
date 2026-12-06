// CALENDAR for Centauri: the owner's own items (vault note Schedule.md) + an optional shared Google Calendar (read-only).
// - Google: the private "Secret address in iCal format" link sits in data\calendar-link.txt (never in the vault or git).
//   It is fetched every 15 minutes; the last good copy is kept in data\calendar-cache.ics so the grid works offline.
// - Alerts: one hour before a timed item, an alert is raised; the dashboard speaks it and the phone buzzes.
// - Heads-up: the day before, the next Hermes / Claude chat is told about tomorrow's items once, to bring up.
'use strict';
const OWNER = require('./owner.js');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

let VAULT, DATA, log = () => {};
const SCHEDULE_REL = 'Schedule.md';
const DAY = 24 * 3600 * 1000;
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const nice = d => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const WD = ['su', 'mo', 'tu', 'we', 'th', 'fr', 'sa'];

// ---------- time zones: turn "9 pm in America/New_York" into a real moment ----------
function tzOffset(t, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(t)).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - t;
}
function wallToMs(w, tz) {
  if (!tz) return new Date(w.y, w.m - 1, w.d, w.h, w.mi).getTime();            // this computer's time
  if (tz === 'UTC') return Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi);
  const guess = Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi);
  let off; try { off = tzOffset(guess, tz); } catch { return new Date(w.y, w.m - 1, w.d, w.h, w.mi).getTime(); }
  let t = guess - off;
  const off2 = tzOffset(t, tz);
  if (off2 !== off) t = guess - off2;
  return t;
}

// ---------- reading the Google calendar file (iCal) ----------
function parseStamp(prop) {          // prop = { params, value }
  const v = prop.value.trim();
  const m = v.match(/^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)?(Z)?)?$/);
  if (!m) return null;
  const w = { y: +m[1], m: +m[2], d: +m[3], h: +(m[4] || 0), mi: +(m[5] || 0) };
  const allDay = !m[4];
  const tz = allDay ? null : m[7] ? 'UTC' : (prop.params.TZID || null);
  return { w, allDay, tz };
}
function parseIcs(text) {
  const lines = String(text).replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/);
  const events = [];
  let cur = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = { exdates: [] }; continue; }
    if (line === 'END:VEVENT') { if (cur && cur.start) events.push(cur); cur = null; continue; }
    if (!cur) continue;
    const i = line.indexOf(':');
    if (i < 0) continue;
    const [name, ...ps] = line.slice(0, i).split(';');
    const params = Object.fromEntries(ps.map(p => p.split('=')).map(([k, v]) => [k.toUpperCase(), (v || '').replace(/^"|"$/g, '')]));
    const value = line.slice(i + 1);
    const prop = { params, value };
    switch (name.toUpperCase()) {
      case 'UID': cur.uid = value; break;
      case 'SUMMARY': cur.title = value.replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\n/gi, ' ').replace(/\\\\/g, '\\').trim(); break;
      case 'LOCATION': cur.where = value.replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\n/gi, ' ').replace(/\\\\/g, '\\').trim(); break;
      case 'DTSTART': cur.start = parseStamp(prop); break;
      case 'DTEND': cur.end = parseStamp(prop); break;
      case 'RRULE': cur.rrule = Object.fromEntries(value.split(';').map(p => p.split('='))); break;
      case 'EXDATE': for (const v of value.split(',')) { const s = parseStamp({ params, value: v }); if (s) cur.exdates.push(s); } break;
      case 'RECURRENCE-ID': cur.recurId = parseStamp(prop); break;
      case 'STATUS': cur.cancelled = /CANCELLED/i.test(value); break;
    }
  }
  return events;
}
const stampMs = s => s.allDay ? new Date(s.w.y, s.w.m - 1, s.w.d).getTime() : wallToMs(s.w, s.tz);

// All the times a repeating event happens between from and to (ms). Handles the usual Google repeats:
// daily / weekly (with days) / monthly / yearly, every N, until, count, and skipped dates.
function occurrences(ev, from, to) {
  const s = ev.start, base = s.w;
  const len = ev.end ? Math.max(0, stampMs(ev.end) - stampMs(s)) : (s.allDay ? DAY : 3600 * 1000);
  const make = w => { const st = s.allDay ? new Date(w.y, w.m - 1, w.d).getTime() : wallToMs(w, s.tz); return { start: st, end: st + len }; };
  if (!ev.rrule) { const o = make(base); return o.end > from && o.start < to ? [o] : []; }
  const r = ev.rrule, every = Math.max(1, +r.INTERVAL || 1);
  const until = r.UNTIL ? stampMs(parseStamp({ params: {}, value: r.UNTIL })) + (/T/.test(r.UNTIL) ? 0 : DAY - 1) : Infinity;
  const count = +r.COUNT || Infinity;
  const ex = new Set(ev.exdates.map(stampMs));
  const out = [];
  let n = 0;
  const take = w => {                        // false = stop
    const o = make(w);
    if (o.start > until || n >= count || o.start >= to) return false;
    n++;
    if (o.end > from && !ex.has(o.start)) out.push(o);
    return true;
  };
  const dateOf = (y, m, d) => { const x = new Date(y, m - 1, d); return { y: x.getFullYear(), m: x.getMonth() + 1, d: x.getDate(), h: base.h, mi: base.mi }; };
  const startMs = make(base).start;
  // Jump close to "from" for daily / weekly repeats (no count to keep), so old start dates don't take thousands of steps.
  const period = r.FREQ === 'DAILY' ? every * DAY : r.FREQ === 'WEEKLY' ? every * 7 * DAY : 0;
  const k0 = period && count === Infinity && from > startMs ? Math.max(0, Math.floor((from - startMs) / period) - 2) : 0;
  for (let k = k0; k < k0 + 4000; k++) {
    if (r.FREQ === 'WEEKLY' && r.BYDAY) {
      const days = r.BYDAY.split(',').map(x => WD.indexOf(x.slice(-2).toLowerCase())).filter(x => x >= 0).sort();
      const wk0 = new Date(base.y, base.m - 1, base.d - new Date(base.y, base.m - 1, base.d).getDay());
      let stop = false;
      for (const wd of days) {
        const w = dateOf(wk0.getFullYear(), wk0.getMonth() + 1, wk0.getDate() + k * 7 * every + wd);
        if (make(w).start < startMs) continue;
        if (!take(w)) { stop = true; break; }
      }
      if (stop) break;
    } else {
      let w;
      if (r.FREQ === 'DAILY') w = dateOf(base.y, base.m, base.d + k * every);
      else if (r.FREQ === 'WEEKLY') w = dateOf(base.y, base.m, base.d + k * 7 * every);
      else if (r.FREQ === 'MONTHLY') { w = { ...base, m: base.m + k * every }; w = { ...w, y: base.y + Math.floor((w.m - 1) / 12), m: ((w.m - 1) % 12) + 1 }; if (new Date(w.y, w.m - 1, w.d).getDate() !== w.d) continue; }
      else if (r.FREQ === 'YEARLY') { w = { ...base, y: base.y + k * every }; if (new Date(w.y, w.m - 1, w.d).getDate() !== w.d) continue; }
      else break;
      if (!take(w)) break;
    }
  }
  return out;
}

// ---------- the Google link: fetched every 15 minutes, last good copy kept ----------
const LINK = () => path.join(DATA, 'calendar-link.txt');
const CACHE = () => path.join(DATA, 'calendar-cache.ics');
const google = { events: [], at: 0, error: '', name: 'Shared calendar' };
async function refreshGoogle() {
  let url = '';
  try { url = (await fsp.readFile(LINK(), 'utf8')).trim(); } catch {}
  if (!/^https:\/\/calendar\.google\.com\/\S+\.ics$/i.test(url)) { google.error = url ? 'The calendar link doesn\'t look right.' : ''; return; }
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 20000);
    const r = await fetch(url, { signal: ctl.signal }).finally(() => clearTimeout(t));
    if (!r.ok) throw new Error(`Google answered ${r.status}`);
    const text = await r.text();
    if (!/BEGIN:VCALENDAR/.test(text)) throw new Error('Google sent something that isn\'t a calendar');
    await fsp.writeFile(CACHE(), text, 'utf8');
    loadGoogle(text);
    google.at = Date.now(); google.error = '';
  } catch (e) { google.error = 'Couldn\'t reach Google: ' + e.message; log('CALENDAR', google.error); }
}
function loadGoogle(text) {
  const m = String(text).match(/X-WR-CALNAME:(.*)/);
  if (m) google.name = m[1].trim();
  google.events = parseIcs(text).filter(e => !e.cancelled);
}

// ---------- the owner's own items: Schedule.md in the vault ----------
// One line each, under "## Items". Examples:
//   - 2026-11-21 14:30 Doctor appointment
//   - 2026-11-22 Mom's birthday              (no time = all day)
//   - every mon,thu 12:00 Gym class
//   - every year 02-17 Sam's birthday
const SCHEDULE_HEAD = '# Schedule\n\n' + OWNER + '\'s own calendar items for Centauri\'s CALENDAR grid. One item per line under "Items". '
  + 'Centauri says each timed item out loud and buzzes the phone an hour before, and Hermes / Claude mention it the day before.\n\n'
  + 'Line examples:\n- `- 2026-11-21 14:30 Doctor appointment`\n- `- 2026-11-22 Mom\'s birthday` (no time = all day)\n'
  + '- `- every mon,thu 12:00 Gym class` (repeats weekly)\n- `- every year 02-17 Sam\'s birthday`\n\n'
  + 'A shared Google Calendar can show in the grid too (see the README), but its events are changed in Google, not here.\n\n## Items\n';
const schedPath = () => path.join(VAULT, SCHEDULE_REL);
function parseTime(s) {
  const m = String(s || '').trim().toLowerCase().match(/^(\d{1,2})(?::(\d\d))?\s*(am|pm|a|p)?$/);
  if (!m) return null;
  let h = +m[1]; const mi = +(m[2] || 0);
  if (m[3]) { if (h === 12) h = 0; if (m[3][0] === 'p') h += 12; }
  else if (!m[2]) return null;                        // a bare "5" isn't a time
  return h < 24 && mi < 60 ? { h, mi } : null;
}
function parseOwnLine(line) {
  const t = line.replace(/^\s*-\s+/, '').trim();
  let m = t.match(/^(\d{4})-(\d\d)-(\d\d)(?:\s+(\d{1,2}(?::\d\d)?\s*(?:am|pm|a|p)?)(?=\s))?\s+(.+)$/i);
  if (m) {
    const tm = m[4] ? parseTime(m[4]) : null;
    const title = (m[4] && !tm ? m[4] + ' ' : '') + m[5];
    return { start: { w: { y: +m[1], m: +m[2], d: +m[3], h: tm ? tm.h : 0, mi: tm ? tm.mi : 0 }, allDay: !tm, tz: null }, title, exdates: [] };
  }
  m = t.match(/^every\s+year\s+(\d\d)-(\d\d)(?:\s+(\d{1,2}(?::\d\d)?\s*(?:am|pm|a|p)?)(?=\s))?\s+(.+)$/i);
  if (m) {
    const tm = m[3] ? parseTime(m[3]) : null;
    return { start: { w: { y: 2000, m: +m[1], d: +m[2], h: tm ? tm.h : 0, mi: tm ? tm.mi : 0 }, allDay: !tm, tz: null }, title: m[4], exdates: [], rrule: { FREQ: 'YEARLY' } };
  }
  m = t.match(/^every\s+(day|[a-z]{2,9}(?:\s*,\s*[a-z]{2,9})*)(?:\s+(\d{1,2}(?::\d\d)?\s*(?:am|pm|a|p)?)(?=\s))?\s+(.+)$/i);
  if (m) {
    const tm = m[2] ? parseTime(m[2]) : null;
    const days = m[1].toLowerCase() === 'day' ? null : m[1].toLowerCase().split(/\s*,\s*/).map(d => WD.indexOf(d.slice(0, 2)));
    if (days && days.some(d => d < 0)) return null;
    const rrule = days ? { FREQ: 'WEEKLY', BYDAY: days.map(d => WD[d].toUpperCase()).join(',') } : { FREQ: 'DAILY' };
    return { start: { w: { y: 2020, m: 1, d: 5, h: tm ? tm.h : 0, mi: tm ? tm.mi : 0 }, allDay: !tm, tz: null }, title: m[3], exdates: [], rrule };   // 2020-01-05 was a Sunday
  }
  return null;
}
async function ownItems() {
  let text = '';
  try { text = await fsp.readFile(schedPath(), 'utf8'); } catch { return []; }
  const part = text.split(/^##\s*Items\s*$/mi)[1] || '';
  return part.split(/\r?\n/).filter(l => /^\s*-\s+\S/.test(l)).map(l => { const e = parseOwnLine(l); return e && { ...e, line: l.trim() }; }).filter(Boolean);
}
async function addItem({ date, time, title, every }) {
  title = String(title || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 140);
  if (!title) throw new Error('Type what it is first.');
  const tm = time ? parseTime(time) : null;
  if (time && !tm) throw new Error('That time doesn\'t look right (try 2:30 pm or 14:30).');
  const m = String(date || '').match(/^(\d{4})-(\d\d)-(\d\d)$/);
  if (!m) throw new Error('Pick a day first.');
  const t = tm ? ` ${pad(tm.h)}:${pad(tm.mi)}` : '';
  const wd = WD[new Date(+m[1], +m[2] - 1, +m[3]).getDay()];
  const line = every === 'week' ? `- every ${wd}${t} ${title}` : every === 'year' ? `- every year ${m[2]}-${m[3]}${t} ${title}` : `- ${date}${t} ${title}`;
  let text = '';
  try { text = await fsp.readFile(schedPath(), 'utf8'); } catch { text = SCHEDULE_HEAD; }
  if (!/^##\s*Items\s*$/mi.test(text)) text = text.replace(/\s*$/, '\n\n## Items\n');
  text = text.replace(/\s*$/, '\n') + line + '\n';
  await fsp.writeFile(schedPath(), text, 'utf8');
  log('CALENDAR added |', line);
  return { line };
}
async function deleteItem({ line }) {
  line = String(line || '').trim();
  const all = (await fsp.readFile(schedPath(), 'utf8')).split(/\r?\n/);
  const i = all.findIndex(l => l.trim() === line);
  if (i < 0) throw new Error('That item isn\'t in Schedule.md any more.');
  all.splice(i, 1);
  await fsp.writeFile(schedPath(), all.join('\n'), 'utf8');
  log('CALENDAR removed |', line);
  return { ok: true };
}

// ---------- everything between two dates, both sources ----------
async function events(from, to) {
  const out = [];
  const push = (src, e, o, extra = {}) => {
    const d = new Date(o.start);
    out.push({ id: `${src}:${e.uid || e.line || e.title}:${o.start}`, src, title: e.title || '(no title)', where: e.where || '', start: o.start, end: o.end,
      allDay: e.start.allDay, date: ymd(d), time: e.start.allDay ? '' : hm(d), ...extra });
  };
  for (const e of await ownItems()) for (const o of occurrences(e, from, to)) push('me', e, o, { line: e.line, repeats: !!e.rrule });
  // Google: a changed single meeting (RECURRENCE-ID) replaces that one time of the repeating one.
  const moved = new Set(google.events.filter(e => e.recurId).map(e => `${e.uid}@${stampMs(e.recurId)}`));
  for (const e of google.events) {
    for (const o of occurrences(e, from, to)) {
      if (!e.recurId && e.rrule && moved.has(`${e.uid}@${o.start}`)) continue;
      // all-day items that span several days show on each day
      if (e.start.allDay && o.end - o.start > DAY) {
        for (let t = o.start; t < o.end && t < to; t = new Date(new Date(t).getFullYear(), new Date(t).getMonth(), new Date(t).getDate() + 1).getTime())
          if (t + DAY > from) push('cc', e, { start: t, end: t + DAY });
      } else push('cc', e, o);
    }
  }
  return out.sort((a, b) => (a.allDay === b.allDay ? a.start - b.start : a.allDay ? -1 : 1) || a.start - b.start);
}
async function range(fromYmd, toYmd) {
  const p = s => { const m = String(s || '').match(/^(\d{4})-(\d\d)-(\d\d)$/); return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : null; };
  let from = p(fromYmd), to = p(toYmd);
  if (from == null || to == null) { const n = new Date(); from = new Date(n.getFullYear(), n.getMonth(), 1).getTime(); to = new Date(n.getFullYear(), n.getMonth() + 1, 1).getTime(); }
  if (to - from > 62 * DAY) to = from + 62 * DAY;
  return {
    events: await events(from, to + DAY),
    google: { name: google.name, linked: !!google.events.length || !!google.at, at: google.at, error: google.error },
    today: ymd(new Date()),
  };
}

// ---------- alerts (an hour before) + heads-up (the day before) ----------
const STATE = () => path.join(DATA, 'calendar-state.json');
let state = { alerted: {}, told: {} };
const saveState = () => { try { fs.writeFileSync(STATE(), JSON.stringify(state)); } catch (e) { log('ERROR', 'calendar state', e.message); } };
let alerts = [];                                     // raised in the last 2 hours
const LEAD = 60 * 60 * 1000;
async function checkAlerts() {
  const now = Date.now();
  let list; try { list = await events(now - DAY, now + LEAD + 60000); } catch { return; }
  for (const e of list) {
    if (e.allDay || e.start <= now || e.start - now > LEAD || state.alerted[e.id]) continue;
    state.alerted[e.id] = now;
    const mins = Math.round((e.start - now) / 60000);
    const when = mins >= 55 ? 'In one hour' : `In ${mins} minute${mins === 1 ? '' : 's'}`;
    const text = `${when}: ${e.title}, at ${nice(new Date(e.start))}.`;
    alerts.push({ id: e.id, text, at: now, src: e.src });
    log('CALENDAR alert |', text);
    saveState();
  }
  for (const [k, t] of Object.entries(state.alerted)) if (now - t > 3 * DAY) delete state.alerted[k];
  for (const [k, t] of Object.entries(state.told)) if (now - t > 3 * DAY) delete state.told[k];
  alerts = alerts.filter(a => now - a.at < 2 * 3600 * 1000);
}
let lastLaptopPoll = 0;
function alertsFor(who) {
  if (who === 'laptop') lastLaptopPoll = Date.now();
  return { alerts, laptopOpen: Date.now() - lastLaptopPoll < 90 * 1000 };
}
// Tomorrow's items not yet mentioned. Each is handed out once (to whichever chat comes first), then marked told.
async function headsUp() {
  const n = new Date();
  const t0 = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1).getTime();
  let list; try { list = await events(t0, t0 + DAY); } catch { return ''; }
  list = list.filter(e => e.start >= t0 && !state.told[e.id]);
  if (!list.length) return '';
  for (const e of list) state.told[e.id] = Date.now();
  saveState();
  const items = list.map(e => `${e.title}${e.allDay ? ' (all day)' : ` at ${nice(new Date(e.start))}`}${e.src === 'cc' ? ` (${google.name} calendar)` : ''}`);
  return `[Calendar heads-up from Centauri: ${OWNER} has this TOMORROW: ${items.join('; ')}. Mention it once, briefly and casually, at the start of your reply (for example: "Hey, remember you've got ${list[0].title} tomorrow${list[0].allDay ? '' : ` at ${nice(new Date(list[0].start))}`}."), then answer ${OWNER}'s message as normal. Don't bring it up again later.]\n\n`;
}

function init(opts) {
  ({ VAULT, DATA } = opts); log = opts.log || log;
  try { state = { alerted: {}, told: {}, ...JSON.parse(fs.readFileSync(STATE(), 'utf8')) }; } catch {}
  try { loadGoogle(fs.readFileSync(CACHE(), 'utf8')); } catch {}
  refreshGoogle().then(checkAlerts);
  setInterval(refreshGoogle, 15 * 60 * 1000);
  setInterval(checkAlerts, 30 * 1000);
}

module.exports = { init, range, addItem, deleteItem, refreshGoogle, alertsFor, headsUp, checkAlerts, SCHEDULE_REL, _test: { parseIcs, occurrences, parseOwnLine, parseTime } };
