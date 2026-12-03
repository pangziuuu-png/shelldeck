// Read the RT_GROUP_ICON / RT_ICON resources straight out of a PE file (no Windows icon cache),
// list the embedded icon sizes, and dump the largest one as PNG for viewing.
const fs = require('fs'), path = require('path');
const file = process.argv[2];
const b = fs.readFileSync(file);
const pe = b.readUInt32LE(0x3c);
const nsec = b.readUInt16LE(pe + 6), optSize = b.readUInt16LE(pe + 20);
const opt = pe + 24, magic = b.readUInt16LE(opt);
const ddir = opt + (magic === 0x20b ? 112 : 96);
const rsrcRva = b.readUInt32LE(ddir + 2 * 8);
const secs = []; let so = opt + optSize;
for (let i = 0; i < nsec; i++, so += 40) secs.push({ va: b.readUInt32LE(so + 12), vs: b.readUInt32LE(so + 8), raw: b.readUInt32LE(so + 20) });
const off = (rva) => { const s = secs.find((x) => rva >= x.va && rva < x.va + Math.max(x.vs, 1)); return rva - s.va + s.raw; };
const base = off(rsrcRva);
const dir = (o) => { const n = b.readUInt16LE(o + 12) + b.readUInt16LE(o + 14); return Array.from({ length: n }, (_, i) => { const e = o + 16 + i * 8; return { id: b.readUInt32LE(e), to: b.readUInt32LE(e + 4) }; }); };
const leaves = (typeId) => {
  const t = dir(base).find((e) => e.id === typeId); if (!t) return [];
  const out = [];
  for (const nm of dir(base + (t.to & 0x7fffffff))) for (const lg of dir(base + (nm.to & 0x7fffffff))) {
    const de = base + lg.to; out.push({ id: nm.id, data: b.subarray(off(b.readUInt32LE(de)), off(b.readUInt32LE(de)) + b.readUInt32LE(de + 4)) });
  }
  return out;
};
const icons = new Map(leaves(3).map((x) => [x.id, x.data]));
const groups = leaves(14);
if (!groups.length) { console.log('NO ICON RESOURCE'); process.exit(0); }
const g = groups[0].data, n = g.readUInt16LE(4);
const ents = Array.from({ length: n }, (_, i) => { const o = 6 + i * 14; return { w: g[o] || 256, id: g.readUInt16LE(o + 12) }; });
console.log('sizes', ents.map((e) => e.w).join(','));
const best = ents.sort((a, c) => c.w - a.w)[0];
const data = icons.get(best.id);
const isPng = data.subarray(1, 4).toString() === 'PNG';
const outp = path.join(__dirname, 'shots53', `rsrc-${path.basename(file).replace(/\W+/g, '_')}.png`);
if (isPng) fs.writeFileSync(outp, data);
// The same bytes as our build/icon.ico 256 entry?
const ico = fs.readFileSync(path.join(__dirname, '..', 'shelldeck', 'build', 'icon.ico'));
const cnt = ico.readUInt16LE(4); let same = false;
for (let i = 0; i < cnt; i++) { const o = 6 + i * 16; const len = ico.readUInt32LE(o + 8), at = ico.readUInt32LE(o + 12); if (ico.subarray(at, at + len).equals(data)) same = true; }
console.log('largest', best.w, isPng ? 'png' : 'bmp', 'matches build/icon.ico:', same);
