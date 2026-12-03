// Debug: which repair routes fire for UTF-8 text shown as Latin-1, and their scores.
const path = require('path');
const t = require(path.join(__dirname, '..', 'shelldeck', 'dist', 'main', 'tools2'));
const iconv = require(path.join(__dirname, '..', 'shelldeck', 'node_modules', 'iconv-lite'));
const enc = (s, e) => Uint8Array.from(iconv.encode(s, e));
const orig = '设备离线'; // 设备离线
const g = Buffer.from(orig, 'utf8').toString('latin1');
const out = t.repairMojibake(g, enc).map((r) => ({ score: +r.score.toFixed(3), enc: r.enc, why: r.why, text: r.text, isOrig: r.text === orig }));
require('fs').writeFileSync(path.join(__dirname, '_rep.json'), JSON.stringify({ garbledCodes: [...g].map((c) => c.charCodeAt(0)), routes: out }, null, 1));
