// Self-test for calendar.js: repeats, time zones, own lines, adding/removing items, alerts and heads-up.
// Runs against a throwaway vault + data folder, so nothing real is touched.  node test-calendar.js
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const cal = require('./calendar.js');
const { parseIcs, occurrences, parseOwnLine, parseTime } = cal._test;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'caltest-'));
const VAULT = path.join(tmp, 'vault'), DATA = path.join(tmp, 'data');
fs.mkdirSync(VAULT); fs.mkdirSync(DATA);
let ok = 0; const t = (name, fn) => Promise.resolve().then(fn).then(() => { ok++; console.log('ok  ', name); }, e => { console.log('FAIL', name, '\n    ', e.message); process.exitCode = 1; });
const D = (y, m, d, h = 0, mi = 0) => new Date(y, m - 1, d, h, mi).getTime();

const ICS = `BEGIN:VCALENDAR\r\nX-WR-CALNAME:Team Calendar\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20260217\r\nDTEND;VALUE=DATE:20260218\r\nRRULE:FREQ=YEARLY;WKST=SU;INTERVAL=1;BYMONTHDAY=17;BYMONTH=2\r\nSUMMARY:Sam's Birthday\r\nUID:a\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nDTSTART;TZID=America/New_York:20260216T200000\r\nDTEND;TZID=America/New_York:20260216T230000\r\nRRULE:FREQ=WEEKLY;WKST=SU;UNTIL=20260401T035959Z;BYDAY=MO\r\nEXDATE;TZID=America/New_York:20260302T200000\r\nSUMMARY:Sloss Drone Derby Plan\r\n ning\r\nUID:b\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nDTSTART:20261125T190000Z\r\nDTEND:20261125T200000Z\r\nSUMMARY:Call\\, with team\r\nUID:c\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;

(async () => {
  const evs = parseIcs(ICS);
  await t('reads 3 events, folded lines and escapes', () => {
    assert.strictEqual(evs.length, 3);
    assert.strictEqual(evs[1].title, 'Sloss Drone Derby Planning');
    assert.strictEqual(evs[2].title, 'Call, with team');
  });
  await t('yearly birthday lands on Feb 17 2027', () => {
    const o = occurrences(evs[0], D(2027, 1, 1), D(2028, 1, 1));
    assert.strictEqual(o.length, 1);
    assert.strictEqual(new Date(o[0].start).getDate(), 17);
  });
  await t('weekly Monday 8pm New York, until Apr 1, minus the skipped Mar 2', () => {
    const o = occurrences(evs[1], D(2026, 1, 1), D(2026, 12, 31));
    const days = o.map(x => new Date(x.start).toISOString());
    assert.strictEqual(o.length, 6, days.join(' '));            // Feb 16,23, Mar 9,16,23,30
    assert.strictEqual(new Date(o[0].start).toISOString(), '2026-02-17T01:00:00.000Z');   // 8 pm EST
    assert.strictEqual(new Date(o[3].start).toISOString(), '2026-03-17T00:00:00.000Z');   // 8 pm EDT (summer time)
  });
  await t('UTC time converts', () => assert.strictEqual(occurrences(evs[2], D(2026, 11, 1), D(2026, 12, 1))[0].start, Date.UTC(2026, 10, 25, 19)));
  await t('own lines', () => {
    assert.strictEqual(parseOwnLine('- 2026-11-21 14:30 Doctor appointment').title, 'Doctor appointment');
    assert.strictEqual(parseOwnLine('- 2026-11-21 2:30pm Dentist').start.w.h, 14);
    assert.ok(parseOwnLine('- 2026-11-22 Mom\'s birthday').start.allDay);
    assert.strictEqual(parseOwnLine('- 2026-11-22 5 guys lunch').title, '5 guys lunch');
    const club = parseOwnLine('- every mon,thu 12:00 Gym class');
    const o = occurrences(club, D(2026, 11, 16), D(2026, 11, 23));
    assert.deepStrictEqual(o.map(x => new Date(x.start).getDay()), [1, 4]);
    assert.strictEqual(new Date(o[0].start).getHours(), 12);
    const bd = parseOwnLine('- every year 02-17 Sam birthday');
    assert.strictEqual(occurrences(bd, D(2030, 1, 1), D(2031, 1, 1)).length, 1);
    assert.strictEqual(parseOwnLine('- every blursday 10:00 x'), null);
    assert.strictEqual(parseTime('12am').h, 0); assert.strictEqual(parseTime('12:15 pm').h, 12); assert.strictEqual(parseTime('5'), null);
  });

  fs.writeFileSync(path.join(DATA, 'calendar-cache.ics'), ICS);
  cal.init({ VAULT, DATA, log: () => {} });
  const n = new Date(), pad = x => String(x).padStart(2, '0');
  const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const soon = new Date(Date.now() + 40 * 60000), tomorrow = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, 15, 0);

  await t('add items makes Schedule.md and they show in the month', async () => {
    await cal.addItem({ date: ymd(soon), time: `${pad(soon.getHours())}:${pad(soon.getMinutes())}`, title: 'Test soon thing' });
    await cal.addItem({ date: ymd(tomorrow), time: '3pm', title: 'Doctor appointment' });
    await cal.addItem({ date: ymd(tomorrow), title: 'Weekly thing', every: 'week' });
    const text = fs.readFileSync(path.join(VAULT, 'Schedule.md'), 'utf8');
    assert.ok(/## Items/.test(text) && /Doctor appointment/.test(text) && /- every \w\w Weekly thing/.test(text), text);
    const r = await cal.range(ymd(n), ymd(new Date(n.getFullYear(), n.getMonth(), n.getDate() + 8)));
    assert.strictEqual(r.events.filter(e => e.title === 'Weekly thing').length, 2);
    assert.ok(r.events.some(e => e.title === 'Doctor appointment' && e.time === '15:00'));
    assert.strictEqual(r.google.name, 'Team Calendar');
  });
  await t('bad input is refused', async () => {
    await assert.rejects(cal.addItem({ date: ymd(n), title: '' }));
    await assert.rejects(cal.addItem({ date: ymd(n), time: '25:99', title: 'x' }));
  });
  await t('an item 40 minutes away raises one alert', async () => {
    await cal.checkAlerts(); await cal.checkAlerts();
    const a = cal.alertsFor('phone').alerts.filter(x => /Test soon thing/.test(x.text));
    assert.strictEqual(a.length, 1);
    assert.ok(/^In \d+ minutes: Test soon thing, at /.test(a[0].text), a[0].text);
  });
  await t('heads-up mentions tomorrow once', async () => {
    const h1 = await cal.headsUp();
    assert.ok(/TOMORROW/.test(h1) && /Doctor appointment at 3:00 PM/.test(h1), h1);
    assert.strictEqual(await cal.headsUp(), '');
  });
  await t('remove an item', async () => {
    await cal.deleteItem({ line: '- ' + ymd(tomorrow) + ' 15:00 Doctor appointment' });
    assert.ok(!/15:00 Doctor/.test(fs.readFileSync(path.join(VAULT, 'Schedule.md'), 'utf8')));
  });
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(process.exitCode ? 'CALENDAR TEST FAILED' : `All ${ok} calendar checks passed.`);
  process.exit();
})();
