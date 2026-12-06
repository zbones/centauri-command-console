// Centauri SECRET box: output filter. secret-hook.js pipes a command's output through this, so any saved
// secret the command prints comes back to Claude as its stand-in ([SECRET:name]) instead of the real value.
'use strict';
const { load, redact } = require('./secrets.js');
const all = load();
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => { buf += d; });
process.stdin.on('end', () => { process.stdout.write(redact(buf, all)); });
