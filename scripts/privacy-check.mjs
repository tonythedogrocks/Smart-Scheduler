// Blocks a push that would publish anything personal. Runs from .githooks/pre-push (set up by `npm install`) and in CI.
//   node scripts/privacy-check.mjs            the whole tree and the commits not yet on origin
// Needs LB_DATA (the private state.json) to compare with the real data; looks for it next to this repo. With no copy,
// a local run fails; CI (which can't have it) runs the other checks.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 1 << 28 });
const bad = [];
const TEXT = /\.(ts|tsx|js|mjs|css|html|json|md|yml|yaml|webmanifest)$|(^|\/)(\.gitignore|pre-push)$/;
const OK_BINARY = /^public\/icon-\d+\.png$/;

const files = git('ls-files').split('\n').filter(Boolean);
for (const f of files) if (!TEXT.test(f) && !OK_BINARY.test(f)) bad.push(`${f}: only code and the app icons may be published (no screenshots, documents or data)`);

let range = [];
try { range = git('log', '--format=%H', 'HEAD', '--not', '--remotes=origin').split('\n').filter(Boolean); } catch {}
for (const c of range) {
  for (const f of git('show', '--format=', '--name-only', '--diff-filter=AM', c).split('\n').filter(Boolean)) if (!TEXT.test(f) && !OK_BINARY.test(f)) bad.push(`${c.slice(0, 7)} adds ${f} (removing it later still leaves it in the history)`);
  for (const e of git('show', '-s', '--format=%ae%n%ce', c).split('\n').filter(Boolean)) if (!/noreply/.test(e)) bad.push(`${c.slice(0, 7)} carries a real email address`);
}

const text = files.filter((f) => TEXT.test(f) && f !== 'package-lock.json' && existsSync(f)).map((f) => [f, readFileSync(f, 'utf8')]);
for (const c of range) text.push([`commit ${c.slice(0, 7)}`, git('show', '-s', '--format=%B', c) + git('show', '-U0', '--format=', c, '--', '.', ':!package-lock.json').split('\n').filter((l) => l[0] === '+').map((l) => l.slice(1)).join('\n')]);
for (const [f, t] of text) for (const m of t.matchAll(/[\w.+-]+@[\w-]+\.[a-z]{2,}/gi)) if (!/noreply|example\./i.test(m[0])) bad.push(`${f}: email address`);

const near = existsSync('..') ? readdirSync('..').map((d) => `../${d}/state.json`).filter((p) => existsSync(p)) : [];
const data = process.env.LB_DATA || near[0];
if (data) {
  const s = JSON.parse(readFileSync(data, 'utf8'));
  // the private repo's list: "allow" = harmless phrases the app itself uses, "block" = extra words that never go out
  const listAt = data.replace(/state\.json$/, 'privacy.json');
  const list = existsSync(listAt) ? JSON.parse(readFileSync(listAt, 'utf8')) : {};
  const allow = new Set((list.allow || []).map((x) => x.toLowerCase()));
  const terms = new Set((list.block || []).map((x) => x.toLowerCase()));
  const walk = (o) => {
    if (Array.isArray(o)) return o.forEach(walk);
    if (!o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === 'string' && /^(title|sub|note|detail|status|target|name|lowTitle|restDayName|dinnerNote)$/.test(k)) for (const p of v.split(/\n|[:.] /)) if (p.trim().length >= 5) terms.add(p.trim().toLowerCase());
      walk(v);
    }
  };
  walk([s.skills, s.objectives, s.missions, s.events, s.achDefs, s.settings]);
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const res = [...terms].filter((t) => !allow.has(t)).map((t) => [t, new RegExp(`(?<![a-z0-9])${esc(t)}(?![a-z0-9])`, 'i')]);
  for (const [f, t] of text) { const low = t.toLowerCase(); for (const [term, re] of res) if (low.includes(term) && re.test(t)) bad.push(`${f}: "${term}"`); }
} else if (!process.env.CI) bad.push('no private data to compare with: clone the data repo next to this one, or set LB_DATA');

if (bad.length) { console.error('PRIVACY CHECK FAILED: nothing was pushed.\n' + [...new Set(bad)].map((b) => '  - ' + b).join('\n')); process.exit(1); }
console.log('Privacy check passed.');
