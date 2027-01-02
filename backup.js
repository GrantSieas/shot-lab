// Reading and writing backups. A restore only adds: a shot you already have is never replaced.
import { METRICS } from './analysis.js';
import { AREAS } from './court.js';

const KEYS = new Set([...METRICS.side, ...METRICS.front].map((m) => m.key)), ZONES = new Set(AREAS.map((a) => a.id));
const text = (v, most = 120) => typeof v === 'string' && v.length <= most;
const day = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v);

export const pack = (docs) => JSON.stringify({ app: 'shot-lab', version: 1, saved: new Date().toISOString(), docs });
export const countShots = (docs) => docs.reduce((n, d) => n + (!d.kind ? 1 : d.kind === 'log' ? d.entries.reduce((m, e) => m + (e.n ?? 1), 0) : 0), 0);

function good(d) {
  if (!d || typeof d !== 'object' || !text(d.id, 80) || !d.id || /[/\\]/.test(d.id)) return false;
  if (d.kind === 'focus') return d.id === 'focus' && text(d.text, 400) && Number.isFinite(d.since) && ['side', 'front'].includes(d.view);
  if (d.kind === 'log') return day(d.session) && Array.isArray(d.entries) && d.entries.every((e) => e && ZONES.has(e.z) && Number.isFinite(e.t) && (e.n == null || (Number.isInteger(e.n) && e.n > 0 && e.n <= 500 && e.m >= 0 && e.m <= e.n)));
  return d.kind == null && day(d.session) && ['side', 'front'].includes(d.view) && ['make', 'miss'].includes(d.result) && Number.isFinite(d.order) && ['ft', 'mid', 'three'].includes(d.type) && (!d.zone || ZONES.has(d.zone)) && d.metrics && typeof d.metrics === 'object'
    && Object.entries(d.metrics).every(([k, v]) => KEYS.has(k) && (v === null || Number.isFinite(v)));
}

// Returns { add, had, bad } for a backup file, or a CSV exported before backups existed.
export function unpack(content, docs) {
  let found;
  if (content.trimStart().startsWith('{')) {
    const file = JSON.parse(content);
    if (file.app !== 'shot-lab' || !Array.isArray(file.docs)) throw new Error('not a backup');
    found = file.docs;
  } else found = fromCsv(content);
  const ids = new Set(docs.map((d) => d.id)), add = new Map(); let had = 0, bad = 0;
  for (const d of found) { if (!good(d)) bad++; else if (ids.has(d.id) || add.has(d.id)) had += countShots([d]); else add.set(d.id, d); }
  return { add: [...add.values()], had, bad };
}

function cells(content) {
  const rows = [[]]; let cell = '', quoted = false;
  for (let i = 0; i < content.length; i++) {
    const c = content[i];
    if (quoted) { if (c === '"') { if (content[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c; }
    else if (c === '"') quoted = true;
    else if (c === ',' || c === '\n') { rows.at(-1).push(cell); cell = ''; if (c === '\n') rows.push([]); }
    else if (c !== '\r') cell += c;
  }
  if (cell || rows.at(-1).length) rows.at(-1).push(cell);
  return rows.filter((r) => r.length > 1);
}
function fromCsv(content) {
  const [head, ...rows] = cells(content.replace(/^\uFEFF/, ''));
  if (!head || head[0] !== 'id' || !head.includes('result') || !head.includes('session')) throw new Error('not a backup');
  const logs = new Map(), shots = [];
  for (const r of rows) {
    const get = (k) => (r[head.indexOf(k)] ?? '').replace(/^'(?=[=+\-@])/, ''), value = (k) => get(k) === '' ? null : Number(get(k));
    if (get('quick') === 'true') { // one row a shot: gather them back into their log
      const [id, i] = get('id').split(':');
      if (!logs.has(id)) logs.set(id, { id, kind: 'log', session: get('session'), at: new Map() });
      const at = logs.get(id).at, e = at.get(i) ?? { z: get('zone'), h: get('hand'), f: get('fatigue'), p: get('pressure'), t: value('order'), n: 0, m: 0, d: get('missDir') };
      e.n++; if (get('result') === 'make') e.m++; at.set(i, e);
    } else shots.push({ ...Object.fromEntries(['id', 'session', 'clip', 'view', 'hand', 'type', 'zone', 'fatigue', 'pressure', 'result', 'missDir'].map((k) => [k, get(k)])), order: value('order'), quality: value('quality'), fps: value('fps'),
      metrics: Object.fromEntries(head.filter((k) => KEYS.has(k) && get(k) !== '').map((k) => [k, value(k)])) });
  }
  return [...shots, ...[...logs.values()].map(({ at, ...log }) => ({ ...log, entries: [...at.values()].map(({ n, m, d, ...e }) => n > 1 ? { ...e, n, m } : { ...e, r: m, ...(d && { d }) }) }))];
}
