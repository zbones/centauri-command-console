// Centauri REC (top bar): one button for filming Centauri for public videos.
// On:  starts a screen + mic recording (ffmpeg: main screen, full size, the laptop mic) and tells the
//      screen to hide private things (business names, people, paths, home IPs, emails, keys).
//      Claude also gets a note to leave private details out of its replies.
// Off: stops the recording cleanly. The video lands in Desktop/Claude/Recordings.
// Windows and Mac both work; each needs ffmpeg installed (Mac: brew install ffmpeg).
// Recording first goes to .mkv (safe even if the laptop crashes), then is copied to .mp4 at the end.
// What gets hidden is set in data/rec-mask.json (made the first time REC is used).
'use strict';
const OWNER = require('./owner.js');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const OUT_DIR = path.join(os.homedir(), 'Desktop', 'Claude', 'Recordings');

module.exports = function makeRec({ DATA, log, ffmpeg = 'ffmpeg', micDevice = '' }) {
  const STATE_FILE = path.join(DATA, 'rec.json');
  const MASK_FILE = path.join(DATA, 'rec-mask.json');
  const MASK_TEMPLATE = {
    _help: 'REC hides these on screen. replace: [real, shown instead]. names: always shown as [name]. keep: words never hidden.',
    replace: [],
    names: [],
    keep: [OWNER, 'Centauri', 'Hermes', 'Claude'],
  };

  let state = { on: false, since: 0, file: '' };
  let child = null;
  let lastError = '';

  function save() { try { fs.writeFileSync(STATE_FILE, JSON.stringify(state)); } catch {} }

  function maskList() {
    let cfg = MASK_TEMPLATE;
    try {
      if (!fs.existsSync(MASK_FILE)) fs.writeFileSync(MASK_FILE, JSON.stringify(MASK_TEMPLATE, null, 2));
      cfg = JSON.parse(fs.readFileSync(MASK_FILE, 'utf8'));
    } catch {}
    const keep = new Set((cfg.keep || []).map(s => String(s).toLowerCase()));
    const names = new Set((cfg.names || []).filter(Boolean));
    const replace = (cfg.replace || []).filter(p => Array.isArray(p) && p[0]);
    return {
      replace,
      names: [...names].filter(n => n.length >= 3 && !keep.has(n.toLowerCase())),
      user: os.userInfo().username,
    };
  }

  const MAC = process.platform === 'darwin';

  // Which mic: the one named in config.json (micName) if it's plugged in, else the first one the computer lists.
  // Mac: also finds the number of the main screen ("Capture screen 0"). Mac asks once to allow screen recording + mic.
  function pickMic() {
    return new Promise(resolve => {
      const p = MAC
        ? spawn(ffmpeg, ['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', ''])
        : spawn(ffmpeg, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], { windowsHide: true });
      let out = '';
      p.stderr.on('data', d => { out += d; });
      p.on('error', () => resolve(MAC ? { mic: '', micIdx: '', screenIdx: '' } : ''));
      p.on('close', () => {
        const want = String(micDevice || '').toLowerCase();
        if (!MAC) {
          const mics = [...out.matchAll(/"([^"]+)" \(audio\)/g)].map(m => m[1]);
          return resolve((want && mics.find(m => m.toLowerCase().includes(want))) || mics[0] || '');
        }
        const [vid, aud = ''] = out.split(/AVFoundation audio devices:/);
        const list = s => [...s.matchAll(/\[(\d+)\] (.+)/g)].map(m => ({ idx: m[1], name: m[2].trim() })).filter(d => !/^AVFoundation/.test(d.name));
        const screen = list(vid).find(d => /^Capture screen 0/i.test(d.name)) || list(vid).find(d => /^Capture screen/i.test(d.name));
        const mics = list(aud);
        const mic = (want && mics.find(m => m.name.toLowerCase().includes(want))) || mics[0];
        resolve({ mic: mic ? mic.name : '', micIdx: mic ? mic.idx : '', screenIdx: screen ? screen.idx : '' });
      });
    });
  }

  function stamp() {
    const d = new Date(), z = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}-${z(d.getMinutes())}-${z(d.getSeconds())}`;
  }

  async function start() {
    if (child) return status();
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const picked = await pickMic();
    const mic = MAC ? picked.mic : picked;
    const file = path.join(OUT_DIR, `Centauri REC ${stamp()}.mkv`);
    const args = ['-hide_banner', '-loglevel', 'error', '-y'];
    if (MAC) {
      // avfoundation = the Mac's own screen + mic capture; the main screen only. VideoToolbox = the Mac's video chip.
      if (picked.screenIdx === '') { lastError = 'No screen found to record. Check that ffmpeg is installed and allowed to record the screen.'; return status(); }
      args.push('-f', 'avfoundation', '-capture_cursor', '1', '-framerate', '30', '-i', `${picked.screenIdx}:${picked.micIdx === '' ? 'none' : picked.micIdx}`);
      args.push('-c:v', 'h264_videotoolbox', '-b:v', '8M', '-pix_fmt', 'yuv420p');
    } else {
      // ddagrab = Windows' own screen copy (fast, full size); output 0 = the main screen only,
      // so a teleprompter on a second screen stays out of the video.
      args.push('-f', 'lavfi', '-i', 'ddagrab=output_idx=0:framerate=30,hwdownload,format=bgra');
      if (mic) args.push('-f', 'dshow', '-i', `audio=${mic}`);
      args.push('-c:v', 'h264_nvenc', '-cq', '23', '-pix_fmt', 'yuv420p');
    }
    if (mic) args.push('-c:a', 'aac', '-b:a', '160k');
    args.push(file);
    lastError = '';
    child = spawn(ffmpeg, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    child.stderr.on('data', d => { lastError = (lastError + d).slice(-600); });
    child.on('error', e => { lastError = e.message; });
    child.on('close', code => {
      const was = child; child = null;
      if (state.on && was) {                            // stopped by itself: say so instead of pretending
        log(`REC: recording stopped by itself (code ${code}) ${lastError}`);
        state = { on: false, since: 0, file: state.file }; save();
      }
    });
    state = { on: true, since: Date.now(), file, mic };
    save();
    log(`REC on → ${file} (mic: ${mic || 'none found'})`);
    return status();
  }

  function stop() {
    return new Promise(resolve => {
      const mkv = state.file;
      state = { on: false, since: 0, file: mkv };
      save();
      if (!child) return resolve(status());
      const c = child;
      const done = () => {
        clearTimeout(kill);
        // Copy into an .mp4 (no re-encode, a few seconds) so it opens anywhere; keep the .mkv if that fails.
        const mp4 = mkv.replace(/\.mkv$/i, '.mp4');
        const r = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', mkv, '-c', 'copy', '-movflags', '+faststart', mp4], { windowsHide: true });
        r.on('error', () => resolve({ ...status(), saved: mkv }));
        r.on('close', code => {
          if (code === 0) { try { fs.unlinkSync(mkv); } catch {} state.file = mp4; save(); log(`REC off → ${mp4}`); resolve({ ...status(), saved: mp4 }); }
          else { log(`REC off → ${mkv} (mp4 copy failed)`); resolve({ ...status(), saved: mkv }); }
        });
      };
      c.once('close', done);
      const kill = setTimeout(() => { try { c.kill(); } catch {} }, 8000);
      try { c.stdin.write('q'); c.stdin.end(); } catch { try { c.kill(); } catch {} }
    });
  }

  function status() { return { on: state.on, since: state.since, file: state.file, folder: OUT_DIR, error: state.on ? '' : lastError, mask: maskList() }; }

  // Added to Claude's instructions while REC is on.
  function claudeNote() {
    if (!state.on) return '';
    const fake = (maskList().replace[0] || [])[1] || '[name]';
    return '\n\nREC is ON: ' + OWNER + ' is filming this screen for a public video. In replies, questions and tool commands, leave out any real business or organization name, '
      + 'customers\', coworkers\' and other people\'s names, addresses, phone numbers, emails, money figures, home network addresses and private paths. '
      + 'If that name comes up, call it "' + fake + '" (a made-up name for this video). Write [name], [amount] instead of real details. Do not open or talk about LOCAL ONLY projects. Keep it high level.';
  }

  // A RESTART while recording: the old ffmpeg died with the server, so REC is off now.
  try { const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); if (s.on) { state = { on: false, since: 0, file: s.file }; save(); } } catch {}

  // Centauri closing: tell ffmpeg to finish the file (the .mkv stays playable) so it doesn't run on alone.
  function quit() { if (child) { try { child.stdin.write('q'); child.stdin.end(); } catch {} } }

  return { start, stop, status, claudeNote, maskList, quit, isOn: () => state.on };
};
