// The few jobs that are done differently on Windows and on a Mac, in one place.
// Everything else in Centauri is plain Node and works the same on both.
//   openTarget  - open a file, folder or web address (obsidian:// links too) with its usual program
//   revealFile  - open the folder with one file highlighted (Explorer / Finder)
//   killTree    - end a program and everything it started (the STOP button)
//   killByName  - end every copy of a program by its name
//   processName - the name of a running program, by its number (PID)
//   moveToTrash - send files to the Recycle Bin / Trash (not a permanent delete)
//   zipFolder   - the ARCHIVE backup: zip a folder, keep the newest few
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, execFile, execFileSync } = require('child_process');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const quiet = { stdio: 'ignore' };

function openTarget(target) {
  if (IS_WIN) spawn('explorer.exe', [target], { detached: true, stdio: 'ignore' }).unref();
  else spawn(IS_MAC ? 'open' : 'xdg-open', [target], { detached: true, ...quiet }).on('error', () => {}).unref();
}

function revealFile(full) {
  if (IS_WIN) spawn('explorer.exe', [`/select,"${full}"`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
  else if (IS_MAC) spawn('open', ['-R', full], { detached: true, ...quiet }).on('error', () => {}).unref();
  else openTarget(path.dirname(full));
}

// A program's children, and their children (Mac/Linux). Windows' taskkill /T does this by itself.
function childPids(pid) {
  try {
    const kids = execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 })
      .split(/\s+/).filter(Boolean).map(Number);
    return kids.flatMap(k => [...childPids(k), k]);
  } catch { return []; }
}
function killTree(child) {
  if (!child || !child.pid) return;
  if (IS_WIN) {
    try { spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {}); } catch {}
  } else {
    for (const k of childPids(child.pid)) { try { process.kill(k, 'SIGTERM'); } catch {} }
  }
  try { child.kill(); } catch {}
}

function killByName(name, cb) {
  if (IS_WIN) execFile('taskkill.exe', ['/IM', name.endsWith('.exe') ? name : name + '.exe', '/T', '/F'], { windowsHide: true, timeout: 20000 }, e => cb(e));
  else execFile('pkill', ['-x', name.replace(/\.exe$/i, '')], { timeout: 20000 }, e => cb(e));
}

function processName(pid) {
  return new Promise(res => {
    if (IS_WIN) execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true }, (e, out) => res(String(out || '')));
    else execFile('ps', ['-p', String(pid), '-o', 'command='], {}, (e, out) => res(String(out || '')));
  });
}

// Paths go in as data (an environment variable on Windows, separate arguments on the Mac),
// so no file name can ever be read as a command.
function moveToTrash(files) {
  return new Promise((resolve, reject) => {
    const done = (e, _o, err) => e ? reject(new Error(String(err || e.message).trim().slice(0, 300))) : resolve();
    if (IS_WIN) {
      const script = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName Microsoft.VisualBasic; " +
        "foreach ($f in ($env:CENTAURI_FILES | ConvertFrom-Json)) { " +
        "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($f, 'OnlyErrorDialogs', 'SendToRecycleBin') }";
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
        { windowsHide: true, timeout: 60000, env: { ...process.env, CENTAURI_FILES: JSON.stringify(files) } }, done);
    } else if (IS_MAC) {
      const as = ['on run argv', 'repeat with f in argv', 'tell application "Finder" to delete (POSIX file (f as text) as alias)', 'end repeat', 'end run'];
      execFile('osascript', [...as.flatMap(l => ['-e', l]), ...files], { timeout: 60000 }, done);
    } else {
      execFile('gio', ['trash', '--', ...files], { timeout: 60000 }, done);
    }
  });
}

// ARCHIVE backup. Windows: backup-vault.ps1 (as before). Mac/Linux: the built-in "zip" program.
// Resolves with one line for the screen; rejects with a line that has FAILED in it.
const SKIP_DIRS = new Set(['.stversions', '.stfolder', '.trash']);
function countFiles(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) n += countFiles(path.join(dir, e.name)); }
    else if (e.isFile()) n++;
  }
  return n;
}
function zipFolder({ vault, dest, prefix, keep = 30, psScript }) {
  return new Promise((resolve, reject) => {
    if (IS_WIN) {
      return execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psScript,
        '-Vault', vault, '-Dest', dest, '-Prefix', prefix], { windowsHide: true, timeout: 120000 }, (e, stdout) => {
        const text = String(stdout || '').trim();
        if (e || /FAILED/.test(text)) reject(new Error(text || (e && e.message) || 'Backup failed'));
        else resolve(text);
      });
    }
    try { fs.mkdirSync(dest, { recursive: true }); } catch (e) { return reject(new Error('Backup FAILED: ' + e.message)); }
    const d = new Date(), z = n => String(n).padStart(2, '0');
    const zip = path.join(dest, `${prefix}-${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}.zip`);
    const tmp = path.join(dest, '.partial-' + path.basename(zip));      // "zip" insists on a .zip ending; the dot keeps it out of the backup list
    try { fs.rmSync(tmp, { force: true }); } catch {}
    const exclude = [...SKIP_DIRS].flatMap(s => [`${s}/*`, `*/${s}/*`]);
    execFile('zip', ['-r', '-q', '-y', tmp, '.', '-x', ...exclude], { cwd: vault, timeout: 120000 }, e => {
      // zip exit 18 = some files could not be read (busy); the rest is saved and the next backup gets them.
      if (e && e.code !== 18) { try { fs.rmSync(tmp, { force: true }); } catch {} return reject(new Error('Backup FAILED: ' + (e.code === 'ENOENT' ? 'the zip program is missing' : e.message))); }
      try {
        fs.renameSync(tmp, zip);
        const old = fs.readdirSync(dest).filter(f => f.startsWith(prefix + '-') && f.endsWith('.zip'))
          .map(f => ({ f, t: fs.statSync(path.join(dest, f)).mtimeMs })).sort((a, b) => b.t - a.t).slice(keep);
        for (const o of old) { try { fs.unlinkSync(path.join(dest, o.f)); } catch {} }
        const mb = Math.round(fs.statSync(zip).size / 1048576 * 10) / 10;
        let count = '';
        try { count = countFiles(vault) + ' '; } catch {}
        resolve(`Backed up ${count}files (${mb} MB) to ${zip}${e ? ' (some busy files skipped)' : ''}`);
      } catch (e2) { reject(new Error('Backup FAILED: ' + e2.message)); }
    });
  });
}

module.exports = { IS_WIN, IS_MAC, openTarget, revealFile, killTree, killByName, processName, moveToTrash, zipFolder };
