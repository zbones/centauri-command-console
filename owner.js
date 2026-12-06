// The name this Centauri calls its owner ("ownerName" in config.json, asked by Setup). Shared by the helper programs.
const fs = require('fs');
const path = require('path');
let name = 'friend';
try { name = String(JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8')).ownerName || name); } catch {}
module.exports = name;
