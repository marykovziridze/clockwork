// onboard source: Reading registries: kinds of doc files, counter lines, rows and normalised lines. Built into plugin/onboard/onboard.mjs by dev/build.mjs.
import path from 'node:path';
import { DOC_BIN, DOC_TEXT, ID_RE, REG_BASE, STUB_RE, dupOf, sha } from './common.mjs';
import { q } from './migrate.mjs';

export function registryInfo(base) {
  let b = base, conflict = false;
  const d = dupOf(b); if (d && /\.md$/i.test(d)) { b = d; conflict = true; }
  const m = /^([A-Z][A-Z-]*?)(-ARCHIVE)?\.md$/.exec(b);
  if (!m || !REG_BASE.includes(m[1])) return null;
  return { name: m[1], archive: !!m[2], conflict };
}
export function docKind(rel) {
  const base = path.posix.basename(rel), ext = path.posix.extname(base).toLowerCase(), segs = rel.split('/'), lower = rel.toLowerCase();
  const text = DOC_TEXT.has(ext), bin = DOC_BIN.has(ext);
  if (base === 'CLAUDE.local.md') return 'personal';
  if (['.cursorrules', '.windsurfrules', '.clinerules'].includes(base)) return 'instructions';
  if (lower.startsWith('.cursor/rules/') && (text || ext === '')) return 'instructions';
  if (lower === '.github/copilot-instructions.md' || lower.startsWith('.github/instructions/')) return 'instructions';
  if (!text && !bin) return null;
  if (BACKUP_DIR.test(rel)) return 'backup';
  if (registryInfo(base)) return 'registry';
  if (['CLAUDE.md', 'AGENTS.md', 'GEMINI.md'].includes(base)) return 'instructions';
  if (segs.includes('.claude')) return text ? 'claude-doc' : null;
  if (segs.some((s) => /^(meetings?|transcripts?|minutes|notulen)$/i.test(s))) return 'meeting';
  if (segs[0] === 'PM' || segs.includes('PM')) return 'pm';
  // A .docx/.pdf/… anywhere else is a document too (counted, read through its converted text, and a removal is LOST);
  // site assets (public/, static/, assets/, uploads/) are not project documents.
  if (!text) return /(^|\/)(public|static|assets|uploads|media)\//i.test(rel) ? null : /^docs?$/i.test(segs[0]) ? 'docs' : 'other-doc';
  if (/^docs?$/i.test(segs[0])) return 'docs';
  if (/^readme/i.test(base)) return 'readme';
  if (/todo|notes|tasks|backlog|roadmap|changelog|decisions|handover|findings|design|brief|spec/i.test(base)) return 'notes';
  if (ext === '.txt') return null; // robots.txt, LICENSE.txt, … are not documentation
  return 'other-doc';
}
export const isTextDoc = (rel) => DOC_TEXT.has(path.posix.extname(rel).toLowerCase()) || /(^|\/)\.(cursorrules|windsurfrules|clinerules)$/.test(rel);
export const BACKUP_DIR = /(^|\/)[^/]*backups?\//i; // .clockwork-backups/, registry-backups/, backups/, backup/
// Old design DOCUMENTS that onboarding condenses into .claude/rules/design-system.md: mapping.md case A "Long
// append-only DESIGN-SYSTEM.md" and case B "DESIGN-GUIDE / style guide doc". ONE rule for discover's design inventory
// and the design-coverage gate, so a file discover lists as a design source is never skipped by the gate.
// By name: design.md, brand.md, branding.md (and -v2); DESIGN-SYSTEM / design-guide(lines) / -rules / -standards /
// -tokens / -spec / -language / -principles, style-guide(s), styleguide, style-guidelines, brand-guide(lines) / -book /
// -identity / -system, ui- or visual-guide(lines) / -system / -language, each with any suffix (DESIGN-SYSTEM-v2.md,
// style-guide 2.md). By folder: any of these under design-system/, "Design System"/, brand/, branding/, style-guide/.
// Not a bare design/ folder: "design docs" there are as often technical designs.
const DESIGN_DOC_NAME = new RegExp('^(?:(?:design|brand(?:ing)?)(?:[-_ ]?v\\d+)?'
  + '|(?:design[-_ ]?(?:system|guide|guidelines|rules|standards|tokens?|specs?|language|principles)'
  + '|style[-_ ]?(?:guides?|guidelines)|brand[-_ ]?(?:guide|guidelines|book|identity|system|standards)'
  + '|(?:ui|visual)[-_ ]?(?:guide|guidelines|system|language|identity|standards))(?:[-_ .][^/]*)?)\\.(?:md|mdx|markdown)$', 'i');
const DESIGN_DOC_DIR = /(^|\/)(design[-_ ]?system|brand(ing)?|style[-_ ]?guides?)(\/|$)/i;
export const isDesignDoc = (rel) => /\.(md|mdx|markdown)$/i.test(rel) && (DESIGN_DOC_NAME.test(path.posix.basename(rel)) || DESIGN_DOC_DIR.test(path.posix.dirname(rel)));
export const fileClass = (rel) => (/(^|\/)\.clockwork-backups\/conflict-copies\//.test(rel) ? 'conflict-copy'
  : BACKUP_DIR.test(rel) ? 'backup' : /(^|\/)reports\/onboarding-[^/]+\//.test(rel) ? 'onboarding-report' : 'live');
// Never staged. `.env.example` / `.sample` / `.template` are documentation, not secrets.
export const SECRET = (rel) => {
  const b = path.posix.basename(rel), lower = b.toLowerCase(), segs = rel.split('/');
  if (/^\.env/i.test(b)) return /\.(example|sample|template)$/i.test(b) ? null : 'env file';
  // verify-g2 N6: env files without the dot (env.txt, prod.env.json), Python and Docker settings files that hold keys,
  // and anything in a folder named secrets or credentials (docs about them are still staged).
  const isDoc = /\.(mdx?|markdown|rst|adoc)$/i.test(b) || /[-_.](example|sample|template|dist)(\.|$)/i.test(b);
  if (!isDoc && (/^env$/i.test(b) || /^(?:[\w-]+[-_.])?env(?:[-_.][\w-]+)?\.(?:txt|json|ya?ml|sh|ini|cfg|conf|list|properties)$/i.test(b))) return 'env file';
  if (/^(local_settings|settings_local|secrets?|secret_settings)\.py$/i.test(b) || /^\.secrets\.(toml|ya?ml|json)$/i.test(b) || /^(docker[-_.]?config\.json|\.?dockercfg)$/i.test(b)) return 'may hold credentials';
  if (!isDoc && segs.slice(0, -1).some((s) => /^\.?(secrets?|credentials?)$/i.test(s))) return 'in a secrets or credentials folder';
  if (/\.env$/i.test(b)) return 'env file';
  if (/\.(pem|key|p12|pfx|keystore|jks|ppk|p8)$/i.test(b) || /^id_(rsa|dsa|ecdsa|ed25519)/.test(b)) return 'key file (a Keynote .key deck lands here too: copy it by hand if needed)';
  if (['.npmrc', '.netrc', '_netrc', '.pypirc', 'auth.json', '.dev.vars', 'wp-config.php', '.git-credentials', '.pgpass', '.htpasswd', 'kubeconfig', '.boto', '.s3cfg'].includes(lower)) return 'may hold credentials';
  if (/^credentials(\..+)?$/i.test(b) || /credentials?[^/]*\.(json|ya?ml|toml|ini|xml)$/i.test(b)) return 'may hold credentials';
  if (/^(service[-_]?account|secrets?|client[-_]secret)[^/]*\.(json|ya?ml|toml)$/i.test(b) || /service[-_]?account[^/]*\.json$/i.test(b) || /-adminsdk-[^/]*\.json$/i.test(b)) return 'may hold credentials';
  if (/^deploy[-_]?key/i.test(b)) return 'key file';
  if (/\.tfvars(\.json)?$/i.test(b) || /\.tfstate/i.test(b)) return 'Terraform variables or state (credentials)';
  if (segs.slice(0, -1).some((s) => ['.aws', '.ssh', '.gnupg'].includes(s)) || /(^|\/)\.docker\/config\.json$/.test(rel)) return 'credential folder';
  if (/(^|\/)app\/etc\/env\.php$/.test(rel)) return 'Magento env.php (credentials)';
  if (lower === '.mcp.json' || lower === 'settings.local.json') return 'MCP or local Claude settings (their env blocks often hold keys)';
  if (/^(?:[\w.-]*[-_.])?token(?:[-_.][\w.-]*)?\.(?:json|pickle)$/i.test(b) || /\.pickle$/i.test(b)) return 'saved login token';
  if (/[-_.]key\.json$/i.test(b) || (/api[-_]?keys?/i.test(b) && !/\.mdx?$/i.test(b))) return 'key file';
  if (['rclone.conf', 'parameters.yml', 'parameters.yaml', 'local-config.php'].includes(lower) || /^appsettings(\.[\w-]+)?\.json$/i.test(b)
    || (/^wp-config[-_.].*\.php$/i.test(b) && !/sample/i.test(b)) || /^env\.(local|production|prod|development|dev|staging|test)$/i.test(b)) return 'may hold credentials';
  // Cross-check F-10, reproduced: a database config with its password, a mobile app's API-key file and an SQL dump
  // with customer rows were staged. Documentation about secrets (.md, an example or template) is still staged,
  // and so is code (a password-reset form is not a password).
  const doc = /\.(mdx?|markdown|rst|adoc)$/i.test(b) || /[-_.](example|sample|template|dist)(\.|$)/i.test(b);
  const code = /\.(m?[jt]sx?|vue|svelte|php|py|rb|go|java|kt|swift|cs|css|scss|html?)$/i.test(b);
  if (/^database\.ya?ml$/i.test(b) || /^(google-services\.json|googleservice-info\.plist|master\.key)$/i.test(lower)) return 'may hold credentials';
  if (!doc && !code && /(passw(or)?d|passwd|secret|credential|private[-_]?key)/i.test(b)) return 'name says password, secret, credential or private key';
  if (/\.(sql|sql\.gz|sql\.zip|dump|sqlite3?|db|db3|mdb|accdb|bak|kdbx|keychain|gpg|crt|cer|der)$/i.test(b)) return 'database dump, key store or certificate (may hold personal data or keys)';
  return null;
};

// ── markdown table + registry parsing ───────────────────────────────────────
// Same cell rules as registry.mjs pipesOf()/cellsOf(): split on unescaped pipes, positions in the right-trimmed line.
export function cellsOf(line) {
  const t = line.replace(/\s+$/, ''); const at = [];
  for (let i = 0; i < t.length; i++) if (t[i] === '|' && t[i - 1] !== '\\') at.push(i);
  const cells = [];
  for (let i = 0; i < at.length - 1; i++) cells.push({ s: at[i] + 1, e: at[i + 1], text: t.slice(at[i] + 1, at[i + 1]) });
  if (at.length && at[at.length - 1] < t.length - 1) cells.push({ s: at[at.length - 1] + 1, e: t.length, text: t.slice(at[at.length - 1] + 1) });
  return { t, cells };
}
export const keyOf = (p, n) => `${p}-${Number(n)}`;

// A counter line starts (after "> " and optional bold) with "next free" / "ID counter — next free".
// Formats seen in the live projects (2026-09-30): > **ID counter — next free: `T-210`** · > **ID counter — next free: C-52**
// · > **Next free: T-242** · > **Next free T-##: T-462.** · > **Next free C-##: C-147** · > **Next free IDs:** C-147
// · > **Next free: C-36** · **Next free: D-21** · > Next free: **C-37** · **CD-21**. · > Next free: **T-258**.
const CTR_HEAD = /^(\*\*)?\s*(?:ID counter\s*[—–-]+\s*)?next[ -]?free(?:\s+IDs?)?(?:\s+[A-Z]+-#+)?\s*(?:\*\*)?\s*:?\s*(?:\*\*)?\s*:?\s*/i;
const CTR_SEP = /^\s*(?:·|,|\/|&|\+|\band\b)\s*(?:\*\*)?\s*(?:(?:ID counter\s*[—–-]+\s*)?next[ -]?free(?:\s+IDs?)?(?:\s+[A-Z]+-#+)?\s*:?\s*(?:\*\*)?\s*:?\s*)?/i;
export function parseCounterLine(line) {
  const q = /^\s*(?:>\s*)*/.exec(line)[0];
  const rest = line.slice(q.length);
  const h = CTR_HEAD.exec(rest);
  if (!h) return null;
  let pos = h[0].length; const ids = [];
  const tok = (at) => { const m = /^(?:\*\*)?\s*`?([A-Z]+)-(\d+)`?(?![\d#])\s*(?:\*\*)?/.exec(rest.slice(at)); return m; };
  let m = tok(pos);
  if (!m) return null;
  ids.push({ prefix: m[1], num: Number(m[2]), digits: m[2] }); pos += m[0].length;
  for (;;) {
    const s = CTR_SEP.exec(rest.slice(pos));
    if (!s) break;
    const n = tok(pos + s[0].length);
    if (!n) break;
    ids.push({ prefix: n[1], num: Number(n[2]), digits: n[2] }); pos += s[0].length + n[0].length;
  }
  const tail = /^\.?(?:\*\*)?\.?/.exec(rest.slice(pos)); pos += tail[0].length;
  const span = rest.slice(0, pos);
  const note = rest.slice(pos).replace(/^\s*(?:[·—–:;,.-]\s*)*/, '').trim();
  const v2 = ids.length === 1 && new RegExp(COUNTER_RE.source).test(span);
  const shape = span.replace(/`?([A-Z]+)-(\d+)`?/g, (x) => (x.startsWith('`') ? '`X-n`' : 'X-n')).replace(/[A-Z]+-#+/g, 'X-##').replace(/\s+/g, ' ').trim();
  return { quote: q, span, ids, note: /[\p{L}\p{N}]/u.test(note) ? note : '', v2, shape: `${q.includes('>') ? '> ' : ''}${shape}` };
}

function headerEnd(lines) {
  let fence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fence = !fence;
    else if (!fence && lines[i].startsWith('## ')) return i;
  }
  return lines.length;
}
// One registry file → rows (doctor-compatible: the first cell STARTS with an ID), counters, mentions, sections.
export function parseRegistry(text) {
  const lines = text.split('\n'); const hEnd = headerEnd(lines);
  const rows = [], counters = [], sections = [], mentions = new Map();
  let fence = false;
  const mention = (s) => { for (const m of s.matchAll(ID_RE)) { const k = keyOf(m[1], m[2]); mentions.set(k, (mentions.get(k) || 0) + 1); } };
  lines.forEach((ln, i) => {
    // A counter names an UNUSED id, so it is not a mention (as in the doctor); its note part is.
    const c = !fence && i < hEnd ? parseCounterLine(ln) : null;
    if (c) { counters.push({ ...c, line: i }); mention(c.note); return; }
    mention(ln);
    if (/^\s*(```|~~~)/.test(ln)) { fence = !fence; return; }
    if (fence) return;
    if (ln.startsWith('## ')) { sections.push({ heading: ln.trim(), line: i }); return; }
    if (!ln.startsWith('|')) return;
    const { cells } = cellsOf(ln);
    if (!cells.length) return;
    const first = cells[0].text, bare = first.replace(/[*~]/g, '').trim();
    const all = [...bare.matchAll(ID_RE)];
    if (!all.length || all[0].index !== 0) return;
    const onlyIds = bare.replace(ID_RE, '').replace(/[\s/·,&+]/g, '') === '';
    const ids = (onlyIds ? all : all.slice(0, 1)).map((x) => keyOf(x[1], x[2]));
    const strict = /^\s*(?:~~\s*)?(?:\*\*)?\s*[A-Z]+-\d+\s*(?:\*\*)?(?:\s*~~)?\s*$/.test(first) && ids.length === 1;
    rows.push({
      line: i, ids, strict, first, text: ln, cells: cells.map((c) => c.text),
      kitRow: rowIdOf(ln), // the ID this line is the row of under the kit's row rule, or null (`| T-12a |`, `| T-3 (again) |`)
      full: countsAsRow(ln), // not a pointer row, not a "✖ VOID — duplicate of" row
      bold: /^\s*(?:~~\s*)?\*\*\s*[A-Z]+-\d+\s*\*\*(?:\s*~~)?\s*$/.test(first),
      struck: /^\s*\**~~/.test(first),
      stub: cells.length <= 2 || cells.slice(1).some((c) => STUB_RE.test(c.text)),
      status: cells[cells.length - 1].text.trim(),
    });
  });
  return { lines, hEnd, rows, counters, sections, mentions };
}

// Line normalisation for the census: formatting-only edits (bold, quote, heading level, list marker, spacing, case)
// keep the same hash, so `| **T-1** |` → `| T-1 |` or `## X (note)` → `### X (note)` is not a loss.
export function normLine(s) {
  let t = s.replace(/\r$/, '').trim();
  t = t.replace(/^(?:>\s*)+/, '').replace(/^#{1,6}\s+/, '').replace(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '');
  t = t.replace(/\*\*|__|~~|`/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  return /[\p{L}\p{N}]/u.test(t) ? t : null;
}
export const lineHash = (n) => sha(n).slice(0, 16);

