#!/usr/bin/env node
// Builds the kit's largest programs from their parts: guard-bash.mjs (src/guard-bash/), registry.mjs (src/registry/)
// and onboard.mjs (src/onboard/).
// Each ships as one file: a hook that loads several files could hang on one that iCloud has moved off the disk, and an
// upgrade would have to add and remove files. So the modules are joined in ORDER into one file: their imports of each
// other are dropped (one file needs none), the TOP imports go once at the top, and only PUBLIC names stay exported.
// The modules' imports of each other are kept exact by this script (--check fails on a missing or unused one), so each
// module states what it uses. They are not loaded one by one: some refer to each other in both directions, which works
// in one file and not as separate modules. Imports of files outside the module set (TOP, or a line kept in a module)
// are written as the built file needs them, relative to its folder, and are not checked: only names the modules declare.
// The built text must pass node --check. A target marked lean leaves the comment lines in its modules (only the entry's
// header ships): the plugin directory takes no file over 256 KiB.
// Usage: node dev/build.mjs [<target>…]                 write the built files (targets: guard-bash, registry, onboard; default all)
//        node dev/build.mjs --check [<target>…]         fail if a built file is out of date or an import list is wrong
//        node dev/build.mjs --fix-imports [<target>…]   rewrite each module's imports and exports to match what it uses
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { stripComments } from './strip-comments.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS = {
  'guard-bash': {
    out: 'plugin/templates/claude/hooks/guard-bash.mjs',
    lean: true,
    order: ['context', 'parse-shell', 'normalize', 'inputs', 'powershell', 'groups', 'flatten', 'git', 'production-helpers', 'production-table',
      'production-verdict', 'guard-paths', 'guard-writes', 'git-checks', 'unsaved', 'piped-checks', 'scripts', 'evaluate', 'config', 'main'],
    // What guard-bash.mjs exports (the tests and other kit tools import these).
    public: ['OLD_DEFAULT_PATTERNS', 'PRODUCTION_TABLE', 'TABLE_PROGS', 'commandTexts', 'configBroken', 'configOffloaded',
      'configShapeError', 'ctxFromConfig', 'deployScriptReport', 'directUpload', 'effectWord', 'evaluate', 'guardFileWrite', 'isDeployScript',
      'launchCost', 'nightStopped', 'offloadedScript', 'parseShell', 'patchPaths', 'previewTextsOf', 'productionPatternsOf', 'progName',
      'psBlocks', 'psNormalize', 'registryWrite', 'scriptBodies', 'tableVerdict', 'uploadingScript', 'verdictCommand'],
    top: ["import fs from 'node:fs';", "import os from 'node:os';", "import path from 'node:path';",
      "import { spawnSync } from 'node:child_process';", "import { fileURLToPath, pathToFileURL } from 'node:url';"],
  },
  registry: {
    out: 'plugin/templates/claude/tools/registry.mjs',
    order: ['defs', 'helpers', 'config', 'parse', 'storage', 'shared', 'mint', 'compact', 'moves', 'status', 'attempts', 'written', 'start', 'verdict', 'dedupe', 'rotate', 'views', 'claims', 'night', 'saved', 'rules', 'cli'],
    // What registry.mjs exports (the hooks, the doctor, onboarding and the tests import these).
    public: ['COUNTER_RE', 'ROW_RE', 'RULE_STEPS', 'VERDICT_LINE_RE', 'VERDICT_PATH_RE', 'cellsOf', 'claimDir', 'claimPath', 'claimsHolding', 'classify',
      'countsAsRow', 'isPointer', 'isVoidDuplicate', 'liveClaims', 'loadConfig', 'nightJournal', 'nightMark', 'nightReport', 'offloadNote', 'offloadState', 'offloadedWords', 'overlaps', 'parse', 'reportWritten',
      'resolveRoot', 'rowIdOf', 'rowIdsOf', 'saveWork', 'staleNote', 'staleSteps', 'statusOf', 'verdictFound', 'worktreeRoots'],
    top: ["import fs from 'node:fs';", "import path from 'node:path';", "import os from 'node:os';", "import crypto from 'node:crypto';",
      "import { execFileSync, spawnSync } from 'node:child_process';", "import { fileURLToPath } from 'node:url';"],
  },
  onboard: {
    out: 'plugin/onboard/onboard.mjs',
    order: ['common', 'registries', 'sessions', 'discover', 'stage', 'census', 'compare', 'migrate', 'apply', 'coverage', 'sources', 'rebase', 'cli'],
    // What onboard.mjs exports (the tests, the onboarding workflow and the skill import these); ROW_RE and COUNTER_RE are
    // re-exported from registry.mjs by a line kept in common.mjs.
    public: ['ONBOARD_HARD_MAX', 'PIN_COST', 'Refusal', 'SECRET', 'allowRules', 'apply', 'census', 'clean', 'cmpVersions', 'compare', 'contentLines', 'designCoverage', 'discover', 'duplicatesOf', 'estimate', 'isDesignDoc', 'liveSessions', 'migrate', 'normLine', 'parseCounterLine', 'parseRegistry', 'quotes', 'rebase', 'registryInfo', 'restoreBackup', 'sources', 'spaceCheck', 'stage', 'transformRegistry'],
    top: ["import fs from 'node:fs';", "import path from 'node:path';", "import os from 'node:os';", "import crypto from 'node:crypto';",
      "import { spawnSync } from 'node:child_process';", "import { fileURLToPath } from 'node:url';",
      "import { syncedRoots, syncedRootOf as syncedRootOfShared, claudeSpawn, shellArgs } from './platform.mjs';"],
  },
};

const DECL = /^(export )?(?:async )?(?:function\*? |const |let |class )([A-Za-z_$][\w$]*)/;
const INTERNAL = /^(import|export) \{ ([^}]*) \} from '\.\/([\w-]+)\.mjs';$/;

function build(name, t, mode) {
  const SRC = path.join(ROOT, 'src', name);
  const ORDER = t.order, PUBLIC = new Set(t.public), TOP = t.top, ENTRY = ORDER.at(-1);
  const MARK = `// ${name} source:`;
  const GENERATED = `// GENERATED by dev/build.mjs from src/${name}/ (one module per part): edit those, then run node dev/build.mjs.`;
  const problems = [];
  for (const f of fs.readdirSync(SRC).filter((f) => f.endsWith('.mjs'))) if (!ORDER.includes(f.slice(0, -4))) problems.push(`src/${name}/${f} is not in its ORDER in dev/build.mjs, so it would be left out of the built file`);
  const mods = ORDER.map((m) => ({ name: m, lines: fs.readFileSync(path.join(SRC, `${m}.mjs`), 'utf8').replace(/\n$/, '').split('\n') }));
  const owner = new Map();
  for (const m of mods) for (const l of m.lines) { const d = DECL.exec(l); if (d) { if (owner.has(d[2])) problems.push(`${d[2]} is declared in ${owner.get(d[2])} and ${m.name}`); owner.set(d[2], m.name); } }
  for (const n of PUBLIC) if (!owner.has(n)) problems.push(`public name ${n} is declared in no module`);

  const parts = [];
  let preamble = [];
  for (const m of mods) {
    const imported = new Map();
    const body = [];
    let headerDone = false;
    m.lines.forEach((l, k) => {
      if (!headerDone && l.startsWith(MARK)) { headerDone = true; if (m.name === ENTRY) preamble = m.lines.slice(0, k); return; }
      if (TOP.includes(l)) return;
      const i = INTERNAL.exec(l);
      if (i && ORDER.includes(i[3])) { if (i[1] === 'import') for (const n of i[2].split(',').map((s) => s.trim())) imported.set(n, i[3]); return; }
      if (m.name === ENTRY && !headerDone) return;
      const d = DECL.exec(l);
      body.push(d && d[1] && !PUBLIC.has(d[2]) ? l.slice('export '.length) : l);
    });
    if (!headerDone) problems.push(`${m.name}.mjs has no "${MARK}" line`);
    // exact imports: every name declared in another module and used here, and nothing else
    const text = stripComments(body.join('\n'));
    // A use: the name as code (after a spread's "..." too), not a property (.name), not an object key ("name:" outside a
    // ?: choice) and not a name the module declares itself.
    const own = new Set([...text.matchAll(/\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)].map((x) => x[1]));
    m.uses = [...owner].filter(([n, o]) => o !== m.name && !own.has(n) && [...text.matchAll(new RegExp(`(?<![\\w$]|(?<!\\.\\.)\\.)${n.replace('$', '\\$')}(?![\\w$])(\\s*:)?`, 'g'))].some((x) => !x[1] || /\?[^:]*$/.test(text.slice(Math.max(0, x.index - 80), x.index))));
    for (const [n, o] of m.uses) if (imported.get(n) !== o) problems.push(`${m.name}.mjs uses ${n} but does not import it from './${o}.mjs'`);
    for (const [n, o] of imported) {
      if (owner.get(n) !== o) problems.push(`${m.name}.mjs imports ${n} from './${o}.mjs', which does not declare it`);
      else if (!m.uses.some(([u]) => u === n)) problems.push(`${m.name}.mjs imports ${n} but does not use it`);
    }
    while (body.length && body[0] === '') body.shift();
    while (body.length && body.at(-1) === '') body.pop();
    parts.push(t.lean ? body.filter((l) => !/^\s*\/\//.test(l)) : body);
  }
  const built = [...preamble, GENERATED, ...TOP, ...parts.flatMap((p, k) => (k ? ['', ...p] : p)), ''].join('\n');

  // A module exports exactly what other modules use, plus the public names (the entry re-exports those).
  const usedElsewhere = new Set([...mods.flatMap((m) => m.uses.map(([n]) => n)), ...PUBLIC]);
  for (const m of mods) for (const l of m.lines) {
    const d = DECL.exec(l);
    if (d && !d[1] && usedElsewhere.has(d[2])) problems.push(`${m.name}.mjs: ${d[2]} is used by another module but not exported`);
    if (d && d[1] && !usedElsewhere.has(d[2])) problems.push(`${m.name}.mjs: ${d[2]} is exported but no other module uses it`);
  }

  const structural = problems.filter((p) => /not in its ORDER|is declared in .* and /.test(p));
  if (mode === 'fix' && structural.length) return { ok: false, msg: structural.map((p) => `BUILD ${name}: ${p}`).join('\n') };
  if (mode === 'fix') {
    const rank = (o) => ORDER.indexOf(o);
    for (const m of mods) {
      const byMod = new Map();
      for (const [n, o] of m.uses) byMod.set(o, [...(byMod.get(o) || []), n]);
      const imports = [...byMod].sort(([a], [b]) => rank(a) - rank(b)).map(([o, ns]) => `import { ${ns.sort().join(', ')} } from './${o}.mjs';`);
      const kept = m.lines.filter((l) => !/^import \{ [^}]* \} from '\.\/[\w-]+\.mjs';$/.test(l) || !ORDER.includes(INTERNAL.exec(l)?.[3]))
        .map((l) => { const d = DECL.exec(l); if (!d) return l; if (!d[1] && usedElsewhere.has(d[2])) return 'export ' + l; if (d[1] && !usedElsewhere.has(d[2])) return l.slice('export '.length); return l; });
      const at = Math.max(kept.findIndex((l) => l.startsWith(MARK)), ...kept.map((l, k) => (TOP.includes(l) ? k : -1))) + 1;
      kept.splice(at, 0, ...imports);
      fs.writeFileSync(path.join(SRC, `${m.name}.mjs`), kept.join('\n') + '\n');
    }
    return { ok: true, msg: `rewrote the imports and exports of ${mods.length} modules in src/${name}` };
  }
  if (!problems.length) {
    const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-build-')), path.basename(t.out));
    fs.writeFileSync(tmp, built);
    const r = spawnSync(process.execPath, ['--check', tmp], { encoding: 'utf8' });
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
    if (r.status !== 0) problems.push(`the built file is not valid JavaScript: ${(r.stderr || '').trim().split('\n').slice(0, 5).join(' | ')}`);
  }
  if (problems.length) return { ok: false, msg: problems.map((p) => `BUILD ${name}: ${p}`).join('\n') };
  const OUT = path.join(ROOT, t.out);
  if (mode === 'check') {
    const cur = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
    if (cur !== built) return { ok: false, msg: `BUILD ${t.out} is out of date: run node dev/build.mjs` };
    return { ok: true, msg: `OK ${t.out} matches its ${ORDER.length} source modules` };
  }
  fs.writeFileSync(OUT, built);
  return { ok: true, msg: `wrote ${t.out} from ${ORDER.length} modules (${built.split('\n').length - 1} lines)` };
}

const FLAGS = ['--check', '--fix-imports'];
const bad = process.argv.slice(2).filter((a) => a.startsWith('--') && !FLAGS.includes(a));
if (bad.length || FLAGS.every((f) => process.argv.includes(f))) { console.log(`BUILD unknown or conflicting option ${bad.join(' ') || '--check with --fix-imports'}: use --check or --fix-imports, or neither`); process.exit(1); }
const mode = process.argv.includes('--check') ? 'check' : process.argv.includes('--fix-imports') ? 'fix' : 'write';
const names = process.argv.slice(2).filter((a) => !a.startsWith('--'));
for (const n of names) if (!TARGETS[n]) { console.log(`BUILD unknown target ${n}: ${Object.keys(TARGETS).join(', ')}`); process.exit(1); }
let failed = false;
for (const n of names.length ? names : Object.keys(TARGETS)) {
  if (!fs.existsSync(path.join(ROOT, 'src', n))) { console.log(`BUILD src/${n}/ is missing: ${TARGETS[n].out} would no longer be built or checked`); failed = true; continue; }
  const r = build(n, TARGETS[n], mode);
  console.log(r.msg);
  if (!r.ok) failed = true;
}
process.exit(failed ? 1 : 0);
