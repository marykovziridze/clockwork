// onboard source: coverage: every line of an old design file is accounted for. Built into plugin/onboard/onboard.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncedRoots, syncedRootOf as syncedRootOfShared, claudeSpawn, shellArgs } from './platform.mjs';
import { MANIFEST, PRISTINE, WORKDIR, cut, exists, kb, now, readText, real, walk } from './common.mjs';
import { BACKUP_DIR, cellsOf, isDesignDoc } from './registries.mjs';
import { loadConfig } from './compare.mjs';
import { COVERAGE } from './apply.mjs';
import { out } from './cli.mjs';

export function contentLines(text) {
  const L = text.split('\n'), out = [];
  let fence = false, i = 0;
  if (L[0] === '---') { const e = L.indexOf('---', 1); if (e > 0) i = e + 1; }
  for (; i < L.length; i++) {
    const ln = L[i], t = ln.trim();
    if (/^(```|~~~)/.test(t)) { fence = !fence; continue; }
    if (!t) continue;
    if (!fence) {
      if (/^#{1,6}\s/.test(t) || /^([-*_])(\s*\1){2,}$/.test(t) || /^<!--.*-->$/.test(t)) continue;
      if (t.startsWith('|') && /^\|?[\s:|-]+\|?$/.test(t) && t.includes('-')) continue; // table separator
      if (t.startsWith('|') && /^\|?[\s:|-]+\|?$/.test((L[i + 1] || '').trim()) && (L[i + 1] || '').includes('-')) continue; // table header
    }
    out.push({ n: i + 1, text: ln });
  }
  return out;
}
export function designCoverage(stagingArg) {
  const root = real(path.resolve(stagingArg));
  const reg = loadConfig(root).cfg?.registryDir || '.claude';
  const pr = path.join(root, PRISTINE);
  const res = { required: false, why: '', cannotRun: null, coverageFiles: [], oldFiles: [], unmapped: [], problems: [], mapped: 0, keptInPlace: 0 };
  if (!exists(pr)) { res.cannotRun = res.why = `no before-copy (${PRISTINE}) in this staging folder, so the old design lines cannot be checked (staged by an older onboard.mjs?): re-stage`; return res; }
  const txt = (abs) => { try { return fs.statSync(abs).isFile() && offloadState(abs) !== 'offloaded' ? readText(abs) : null; } catch { return null; } };
  const DS = '.claude/rules/design-system.md';
  const dsNow = txt(path.join(root, DS)), dsBefore = txt(path.join(pr, DS));
  const skipOld = (rel) => (rel !== DS && /(^|\/)\.claude\/rules\//.test(rel)) || /-ARCHIVE\.(md|mdx|markdown)$/i.test(rel) || BACKUP_DIR.test(rel) || /(^|\/)reports\//.test(rel) || rel.startsWith(`${WORKDIR}/`);
  const olds = new Set(walk(pr, 'census').files.map((f) => f.rel).filter((r) => isDesignDoc(r) && !skipOld(r)));
  const kitDs = txt(KIT_TEMPLATES[DS]);
  if (dsBefore === null || dsBefore === dsNow || dsBefore === kitDs) olds.delete(DS); // no project rules to lose there
  // An old design file iCloud had offloaded at stage time was never copied, so none of its lines can be checked.
  let man = null; try { man = JSON.parse(readText(path.join(root, MANIFEST))); } catch { /* no manifest: nothing known */ }
  const notStaged = (man?.excluded?.offloaded || []).map((x) => x.path).filter((r) => isDesignDoc(r) && !skipOld(r) && r !== DS);
  for (const r of notStaged) res.problems.push(`${r}: ${offloadedWords()} when staged, so it is not in the before-copy and none of its lines can be checked. Download it in the project (${offloadNote(path.join(man.project || '', r)).replace(/^not checked: /, '')}) and re-stage`);
  // the coverage file(s) written by the condense job
  const rows = [];
  for (const d of reportsDirs(root, reg)) {
    const f = path.posix.join(d, COVERAGE), t = txt(path.join(root, f));
    if (t === null) continue;
    res.coverageFiles.push(f);
    t.split('\n').forEach((ln, i) => {
      if (!ln.startsWith('|')) return;
      const c = cellsOf(ln).cells.map((x) => x.text.trim().replace(/^`|`$/g, ''));
      const m = /^(.+?):(\d+)(?:[-–](\d+))?$/.exec(c[0] || '');
      if (!m) return; // header, separator, or not a line reference
      const at = `${f}:${i + 1}`;
      rows.push({ at, file: m[1].replace(/^\.\//, ''), from: Number(m[2]), to: Number(m[3] || m[2]), dest: c[1] || '', proof: c[2] || '' });
    });
  }
  for (const r of rows) if (!skipOld(r.file) && exists(path.join(pr, r.file)) && (r.file !== DS || olds.has(DS))) olds.add(r.file);
  const anyOld = olds.size > 0 || notStaged.length > 0;
  res.required = anyOld && dsNow !== null && dsNow !== dsBefore;
  res.why = !anyOld ? 'no old design file in the before-copy' : dsNow === null ? `${DS} is missing in staging` : dsNow === dsBefore ? `${DS} was not rewritten by onboarding` : `onboarding rewrote ${DS} from ${[...olds, ...notStaged].join(', ')}`;
  if (!olds.size || dsNow === null) return res;
  const dsLines = dsNow.split('\n');
  const rowOf = (text, id) => text.split('\n').find((l) => l.startsWith(`| ${id} `) || l.startsWith(`|${id}|`) || l.startsWith(`| ${id}|`));
  // Solo mode (D17): decisions are D rows in DECISIONS.md, and a retired design line may cite one.
  const client = (txt(path.join(root, reg, 'CLIENT.md')) || '') + '\n' + (txt(path.join(root, reg, 'DECISIONS.md')) || '');
  const lineAt = (rel, n) => { for (const base of [root, pr]) { const t = txt(path.join(base, rel)); if (t !== null) { const L = t.split('\n'); return n >= 1 && n <= L.length ? L[n - 1] : null; } } return null; };
  const covered = new Map(); // "file:n" → true
  for (const r of rows) {
    const oldText = txt(path.join(pr, r.file));
    if (oldText === null) { res.problems.push(`${r.at}: ${r.file} is not in the before-copy`); continue; }
    const OL = oldText.split('\n');
    if (r.from < 1 || r.to < r.from || r.to > OL.length) { res.problems.push(`${r.at}: ${r.file}:${r.from}${r.to !== r.from ? `-${r.to}` : ''} is outside the file (${OL.length} lines)`); continue; }
    const d = r.dest, base = path.posix.basename(r.file);
    let ok = true;
    if (/^[A-Z]+-\d+(\s*,\s*[A-Z]+-\d+)*$/.test(d)) {
      for (const id of d.split(/\s*,\s*/)) {
        const row = rowOf(dsNow, id);
        if (!row) { res.problems.push(`${r.at}: row ${id} is not in ${DS}`); ok = false; continue; }
        const cites = [...row.matchAll(CITE_RE)].filter((m) => path.posix.basename(m[1]) === base).map((m) => [Number(m[2]), Number(m[3] || m[2])]);
        if (!cites.some(([a, b]) => a <= r.from && r.to <= b)) { res.problems.push(`${r.at}: row ${id}'s Source does not cite ${base}:${r.from}${r.to !== r.from ? `-${r.to}` : ''}`); ok = false; }
      }
    } else if (/^retired$/i.test(d)) {
      const p = r.proof, id = /^([A-Z]+-\d+)\b/.exec(p)?.[1], cite = [...p.matchAll(CITE_RE)][0];
      if (id ? (/^(CD|D)-/.test(id) ? !rowOf(client, id) : !/reversed/i.test(rowOf(dsNow, id) || '')) : cite ? !(lineAt(cite[1].replace(/^\.\//, ''), Number(cite[2])) || '').trim() : true) {
        res.problems.push(`${r.at}: retired needs a proof that exists: a CD row in ${reg}/CLIENT.md (solo: a D row in ${reg}/DECISIONS.md), a ${DS} row whose Source says "reversed", or file:line of the later decision (got "${cut(p, 60) || 'nothing'}")`); ok = false;
      }
    } else if (/^kept\s+/i.test(d)) {
      const m = /^kept\s+`?(.+?):(\d+)`?$/i.exec(d);
      if (!m) { res.problems.push(`${r.at}: "kept" needs <file>:<line> of the verbatim copy`); ok = false; }
      else {
        const k = m[1].replace(/^\.\//, ''), kt = txt(path.join(root, k));
        if (kt === null) { res.problems.push(`${r.at}: ${k} is not in staging`); ok = false; }
        else {
          const KL = kt.split('\n');
          for (let n = r.from; n <= r.to; n++) if ((KL[Number(m[2]) + n - r.from - 1] ?? null) === null || KL[Number(m[2]) + n - r.from - 1].trimEnd() !== OL[n - 1].trimEnd()) { res.problems.push(`${r.at}: ${k}:${Number(m[2]) + n - r.from} is not the verbatim text of ${r.file}:${n}`); ok = false; break; }
          const kb = path.posix.basename(k);
          if (!dsLines.some((l) => l.includes(kb) && /binding/i.test(l))) { res.problems.push(`${r.at}: ${DS} has no line pointing at ${kb} as still binding, so no agent would read the kept rules`); ok = false; }
        }
      }
    } else if (/^not a rule$/i.test(d)) {
      if (!r.proof) { res.problems.push(`${r.at}: "not a rule" needs its reason in the Proof cell`); ok = false; }
    } else { res.problems.push(`${r.at}: unknown destination "${cut(d, 40)}" (a row ID, retired, kept <file>:<line>, or not a rule)`); ok = false; }
    if (ok) for (let n = r.from; n <= r.to; n++) covered.set(`${r.file}:${n}`, true);
  }
  // The project's own design-system.md, rewritten in place: a line still there word for word has not gone anywhere.
  if (olds.has(DS)) {
    const now = new Set(dsLines.map((l) => l.trimEnd()));
    for (const x of contentLines(dsBefore)) if (!covered.has(`${DS}:${x.n}`) && now.has(x.text.trimEnd())) { covered.set(`${DS}:${x.n}`, true); res.keptInPlace++; }
  }
  for (const f of [...olds].sort()) {
    const t = txt(path.join(pr, f));
    if (t === null) { res.problems.push(`${f}: not readable in the before-copy (offloaded?)`); continue; }
    const cl = contentLines(t), miss = cl.filter((x) => !covered.has(`${f}:${x.n}`));
    res.oldFiles.push({ path: f, contentLines: cl.length, mapped: cl.length - miss.length });
    res.mapped += cl.length - miss.length;
    for (const x of miss) res.unmapped.push(`${f}:${x.n}: ${cut(x.text, 100)}`);
  }
  if (res.required && !res.coverageFiles.length) res.problems.unshift(`no ${COVERAGE} under ${reg}/reports/onboarding-*/: the design condense must write one`);
  return res;
}

// ── sources ──────────────────────────────────────────────────────────────────
// Every Source citation onboarding wrote must point at a line that exists in the "before" copy, so a reviewer can
// check a row against its source instead of hunting for it. Mechanical: it proves the line exists, not that it
// says the same thing — sources-pairs.md puts each row next to its cited line for the verifier and the user.
export const CITE_RE = /([^\s|`'"()[\]<>,;]+\.[A-Za-z0-9]{1,8}):(\d+)(?:[-–](\d+))?/g;
// The kit's own copy of each file onboarding fills (this file sits in <kit>/onboard/).
const KIT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const KIT_TEMPLATES = { 'AGENTS.md': path.join(KIT_DIR, 'templates', 'AGENTS.md'), 'CLAUDE.md': path.join(KIT_DIR, 'templates', 'CLAUDE.md'), '.claude/rules/design-system.md': path.join(KIT_DIR, 'templates', 'claude', 'rules', 'design-system.md') };
export const CODE_EXT = /\.(m?[jt]sx?|php|py|css|scss|vue|svelte|twig|html|rb|go|json|ya?ml|toml)$/i;
export const reportsDirs = (root, reg) => {
  const out = [];
  for (const base of [...new Set([reg, '.claude'])]) {
    const d = path.join(root, base, 'reports');
    try { for (const n of fs.readdirSync(d)) if (/^onboarding-/.test(n)) out.push(path.posix.join(base, 'reports', n)); } catch { /* none */ }
  }
  return out;
};
