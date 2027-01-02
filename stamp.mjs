// Lists every app file with its fingerprint in sw.js. Run after any change.
import fs from 'node:fs'; import path from 'node:path'; import { createHash } from 'node:crypto';
const root = process.argv[2], out = {};
const walk = (d) => { for (const f of fs.readdirSync(path.join(root, d), { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) { const p = path.posix.join(d, f.name); if (f.name.startsWith('.') || /^(sw\.js|README\.md|stamp\.mjs)$/.test(f.name) || /LICENSE/.test(f.name)) continue; f.isDirectory() ? walk(p) : out[p] = createHash('sha256').update(fs.readFileSync(path.join(root, p))).digest('hex').slice(0, 20); } };
walk(''); const file = path.join(root, 'sw.js'), s = fs.readFileSync(file, 'utf8');
fs.writeFileSync(file, s.replace(/const FILES = \{.*?\};/s, `const FILES = {\n${Object.entries(out).map(([k, v]) => `  '${k}': '${v}',`).join('\n')}\n};`)); console.log(Object.keys(out).length, 'files');
