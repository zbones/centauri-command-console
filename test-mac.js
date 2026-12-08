// Self-test for the Mac parts, run on any computer: pretends to be a Mac and checks the safe list reads
// Mac paths (/Users/...) the right way. It can't test the real Mac programs (open, zip, pkill); try those on a Mac.
// Run:  node test-mac.js
'use strict';
Object.defineProperty(process, 'platform', { value: 'darwin' });
const { autoAllow } = require('./auto-allow.js');
const P = require('./platform.js');

const roots = ['/Users/sam/Documents/Centauri Notes', '/Users/sam/centauri-command-console'];
const o = level => ({ level, roots, cwd: '/Users/sam/Documents/Centauri Notes' });
const cases = [
  ['careful: write inside the notes folder goes through', 'Write', { file_path: '/Users/sam/Documents/Centauri Notes/Inbox.md' }, 'careful', true],
  ['careful: relative write inside notes goes through', 'Edit', { file_path: 'Projects/x.md' }, 'careful', true],
  ['careful: write on the Desktop asks', 'Write', { file_path: '/Users/sam/Desktop/x.txt' }, 'careful', false],
  ['careful: look-alike folder name asks', 'Write', { file_path: '/Users/sam/Documents/Centauri Notes2/x.md' }, 'careful', false],
  ['loose: write on the Desktop goes through', 'Write', { file_path: '/Users/sam/Desktop/x.txt' }, 'loose', true],
  ['loose: write into /Library asks', 'Write', { file_path: '/Library/x.plist' }, 'loose', false],
  ['loose: write into .git asks', 'Write', { file_path: '/Users/sam/centauri-command-console/.git/config' }, 'loose', false],
  ['loose: sudo asks', 'Bash', { command: 'sudo ls' }, 'loose', false],
  ['loose: launchctl asks', 'Bash', { command: 'launchctl load foo.plist' }, 'loose', false],
  ['careful: brew install asks', 'Bash', { command: 'brew install ffmpeg' }, 'careful', false],
  ['careful: ls goes through', 'Bash', { command: 'ls -la' }, 'careful', true],
  ['careful: "--port" is not an install', 'Bash', { command: 'node server.js --port 4747' }, 'careful', true],
];
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(ok ? 'PASS ' : 'FAIL ', name, extra); };
for (const [name, tool, input, level, want] of cases) {
  const got = !!autoAllow(tool, input, o(level));
  check(name, got === want, got === want ? '' : `(got ${got ? 'goes through' : 'asks'})`);
}
check('platform.js knows it is a Mac', P.IS_MAC && !P.IS_WIN);
console.log(bad ? `\n${bad} FAILED` : '\nALL PASSED');
process.exit(bad ? 1 : 0);
