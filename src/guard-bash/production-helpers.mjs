// guard-bash source: Production commands: shared helpers and per-tool safe-subcommand lists. Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build-guard.mjs.
import path from 'node:path';
import { flatten } from './flatten.mjs';
import { git } from './git.mjs';
import { readSmall } from './guard-paths.mjs';
import { explain } from './main.mjs';

// ---------------------------------------------------------------- production commands (Fix 10a)
// Three sources, from deploy-guard-design.md section 2 (cross-check A-4, A-6):
//  1. This table: a known tool in a known production shape. By day: ask once (clockwork.json "productionByDay": false
//     turns the prompt off); overnight: deny. Rows a source page did not confirm are marked `unverified` and act only
//     overnight, like source 3. A row may also mark one shape nightOnly: it changes something, but the text cannot show
//     it is production (a test index, a slot, --no-promote).
//  2. The project: clockwork.json productionPatterns (regexes from the start of the parsed command) and
//     commands.productionDeploy, productionBranches and deployRemotes (git). Additive: no project list switches the
//     table off. notProduction (regexes) and the exact commands.previewDeploy are checked first and clear a command.
//  3. Effect words on a tool the table does not know (sst deploy, gem push, mvn deploy): overnight only.
// Each row: the tool, the programs (after progName), the official CLI page and the date it was read; check(args, env)
// returns null (no opinion), SAFE (preview, dry run or read) or a production verdict. Kit-managed: an upgrade
// refreshes the rows; between upgrades a tool can change a command's meaning (Vercel added --environment=production).
// Not caught (stated in WHY.md): a script run by name (./up.sh), a tool with no verb and no row (surge), and which
// environment a command hits when the text does not say (prisma migrate deploy, kubectl apply, railway up): the
// night denies those whatever they point at.
const READ = '2026-11-17';
export const SAFE = { cls: 'safe' };
export const prod = (why, more = {}) => ({ cls: 'prod', why, ...more });
export const night = (why) => prod(why, { nightOnly: true });
export const unv = (why) => prod(`${why}; this shape is not confirmed by the tool's docs, so it is checked overnight only`, { nightOnly: true, unverified: true });
// args helpers: flag present (--x or --x=v; a short flag also glued: -Xv), a flag's value, positional words
export const hasF = (a, ...names) => a.some((x) => names.some((nm) => x === nm || x.startsWith(`${nm}=`) || (/^-[A-Za-z]$/.test(nm) && x.startsWith(nm) && x.length > 2 && !x.startsWith('--'))));
export function valF(a, ...names) {
  for (let k = 0; k < a.length; k++) {
    for (const nm of names) {
      if (a[k] === nm) return a[k + 1] === undefined ? '' : a[k + 1];
      if (a[k].startsWith(`${nm}=`)) return a[k].slice(nm.length + 1);
      if (/^-[A-Za-z]$/.test(nm) && a[k].startsWith(nm) && a[k].length > 2 && !a[k].startsWith('--')) return a[k].slice(2);
    }
  }
  return undefined;
}
export function posOf(a, valueFlags = []) {
  const vf = new Set(valueFlags), out = [];
  for (let k = 0; k < a.length; k++) {
    const x = a[k];
    if (x === '--') { out.push(...a.slice(k + 1)); break; }
    if (x.startsWith('-') && x.length > 1) { if (vf.has(x)) k++; continue; }
    out.push(x);
  }
  return out;
}
export const lead = (a) => { const out = []; for (const x of a) { if (x.startsWith('-')) break; out.push(x); } return out; };
// Fix 10 follow-up (verify-g4 N1): a row answers SAFE only for a sub-command it positively knows as a read, a preview
// or a dry run. Anything else it returns null for, "not known": overnight that is refused like a production change,
// by day it asks only when the words hold an effect word (deploy, publish, …). A tool's own global options are skipped
// before its sub-command is read (N2: gcloud --project=x app deploy, npm --prefix a publish, kubectl --as x apply).
export const READ2 = '2026-11-18';
export const known = (s, set) => s !== undefined && set.has(s);
export const S = (...xs) => new Set(xs);
export const VERCEL_VF = ['--scope', '-S', '--token', '-t', '--cwd', '-A', '--local-config', '-Q', '--global-config', '--team', '-T', '--environment', '--target', '-e', '--env', '-b', '--build-env', '-m', '--meta', '--regions', '--archive', '-X', '--method', '-F', '-f', '--field', '--raw-field', '-H', '--header', '--input', '--deployment', '--dpl'];
export const VERCEL_SAFE = S('list', 'ls', 'inspect', 'logs', 'pull', 'link', 'login', 'logout', 'whoami', 'bisect', 'build', 'dev', 'teams', 'switch', 'help', 'curl', 'open', 'init', 'git', 'telemetry', 'mcp', 'httpstat', 'target', 'guidance', 'upgrade',
  'activity', 'changelog', 'docs', 'doctor', 'health', 'kb', 'metrics', 'pricing', 'traces');
// Every top-level command on https://vercel.com/docs/cli (read 2026-11-18). A word that is none of these is a path to
// deploy (`vercel ./dist`); one of these without a verdict below is not known (refused overnight).
const VERCEL_CMDS = S('activity', 'agent', 'agent-runs', 'ai-gateway', 'alerts', 'alias', 'api', 'billing', 'bisect', 'blob', 'build', 'buy', 'cache', 'certs', 'changelog', 'ci', 'comments', 'connect', 'crons', 'curl', 'daemons',
  'deploy', 'deploy-hooks', 'dev', 'dns', 'docs', 'doctor', 'domains', 'drains', 'env', 'environments', 'feedback', 'firewall', 'flags', 'git', 'global-config', 'guidance', 'health', 'help', 'httpstat', 'init', 'inspect',
  'install', 'integration', 'kb', 'kms', 'link', 'list', 'ls', 'login', 'logout', 'logs', 'mcp', 'metrics', 'microfrontends', 'monitors', 'open', 'organizations', 'pricing', 'project', 'projects', 'promote', 'pull', 'redeploy',
  'redirects', 'remove', 'rm', 'rollback', 'rolling-release', 'routes', 'sandbox', 'schedules', 'security', 'setup', 'signup', 'skills', 'storage', 'switch', 'teams', 'telemetry', 'token-pass', 'templates', 'tokens', 'traces',
  'upgrade', 'vcr', 'webhooks', 'whoami', 'target', 'certs', 'domain', 'cert', 'rr', 'integration-resource');
export const VERCEL_LIST = S('ls', 'list', 'inspect');
export const vercelPath = (s) => !VERCEL_CMDS.has(s);
export const KUBE_VF = ['-n', '--namespace', '--context', '-f', '--filename', '-l', '--selector', '-o', '--output', '--kubeconfig', '-c', '--container', '--cluster', '--user', '-k', '--kustomize',
  '--as', '--as-group', '--as-uid', '-s', '--server', '--token', '--request-timeout', '--cache-dir', '--certificate-authority', '--client-certificate', '--client-key', '--tls-server-name', '-v', '--v', '--profile', '--profile-output', '--field-selector', '--image', '--type', '-p', '--patch', '--replicas'];
export const remoteFlag = (a) => hasF(a, '--remote', '--linked', '--db-url');
// The package.json scripts in the command's folder (for `pnpm build`, `yarn ship`: a word that is a script, not a
// built-in). null when there is no readable package.json.
export function scriptsAt(dir) {
  const t = readSmall(path.join(dir || process.cwd(), 'package.json'));
  if (!t) return null;
  try { const j = JSON.parse(t); return j && j.scripts && typeof j.scripts === 'object' ? j.scripts : {}; } catch { return null; }
}
export const NPM_SAFE = S('test', 't', 'tst', 'run', 'run-script', 'rum', 'urn', 'install', 'i', 'in', 'ins', 'add', 'ci', 'clean-install', 'ic', 'install-clean', 'isntall', 'uninstall', 'un', 'rm', 'r', 'remove', 'unlink', 'update', 'up', 'upgrade', 'udpate',
  'exec', 'x', 'init', 'create', 'innit', 'start', 'stop', 'restart', 'ls', 'list', 'll', 'la', 'outdated', 'audit', 'link', 'ln', 'pack', 'version', 'verison', 'view', 'info', 'show', 'v', 'config', 'c', 'get', 'set', 'cache',
  'help', 'why', 'explain', 'prefix', 'root', 'bin', 'doctor', 'fund', 'dedupe', 'ddp', 'prune', 'rebuild', 'rb', 'search', 's', 'find', 'se', 'whoami', 'ping', 'query', 'sbom', 'pkg', 'diff', 'repo', 'docs', 'home', 'bugs',
  'completion', 'edit', 'explore', 'shrinkwrap', 'install-test', 'it', 'install-ci-test', 'cit', 'login', 'logout', 'adduser', 'add-user', 'stars', 'help-search', 'issues');
export const PNPM_SAFE = S('install', 'i', 'add', 'remove', 'rm', 'uninstall', 'un', 'update', 'up', 'upgrade', 'run', 'run-script', 'test', 't', 'tst', 'exec', 'dlx', 'create', 'init', 'list', 'ls', 'll', 'why', 'outdated', 'audit',
  'store', 'prune', 'rebuild', 'rb', 'import', 'link', 'ln', 'unlink', 'fetch', 'patch', 'patch-commit', 'patch-remove', 'start', 'licenses', 'env', 'setup', 'config', 'c', 'get', 'set', 'root', 'bin', 'pack', 'install-test',
  'it', 'dedupe', 'deploy', 'help', 'doctor', 'self-update', 'approve-builds', 'ignored-builds', 'cat-file', 'cat-index', 'find-hash', 'server', 'catalog', 'view', 'info', 'whoami', 'login', 'logout', 'version', 'cache', 'sbom');
export const YARN_SAFE = S('install', 'add', 'remove', 'up', 'upgrade', 'upgrade-interactive', 'run', 'test', 'exec', 'dlx', 'info', 'why', 'init', 'config', 'cache', 'constraints', 'dedupe', 'explain', 'node', 'pack', 'patch',
  'patch-commit', 'rebuild', 'set', 'plugin', 'version', 'bin', 'link', 'unlink', 'unplug', 'search', 'start', 'build', 'help', 'list', 'outdated', 'audit', 'check', 'licenses', 'global', 'create', 'import', 'autoclean', 'login', 'logout');
export const CARGO_SAFE = S('build', 'b', 'check', 'c', 'test', 't', 'run', 'r', 'fmt', 'clippy', 'doc', 'd', 'bench', 'new', 'init', 'add', 'remove', 'rm', 'update', 'tree', 'metadata', 'clean', 'fetch', 'install', 'uninstall',
  'package', 'search', 'vendor', 'generate-lockfile', 'locate-project', 'pkgid', 'verify-project', 'version', 'help', 'fix', 'rustc', 'rustdoc', 'report', 'info', 'login', 'logout', 'config', 'nextest', 'watch', 'expand',
  'llvm-cov', 'audit', 'deny', 'machete', 'outdated', 'udeps', 'hack', 'miri', 'bloat', 'insta', 'tarpaulin', 'mutants', 'zigbuild', 'binstall');
export const DOCKER_SAFE = S('build', 'run', 'exec', 'ps', 'images', 'pull', 'tag', 'inspect', 'logs', 'rm', 'rmi', 'stop', 'start', 'restart', 'kill', 'cp', 'network', 'volume', 'system', 'version', 'info', 'login', 'logout',
  'container', 'top', 'stats', 'port', 'diff', 'events', 'history', 'save', 'load', 'export', 'import', 'attach', 'wait', 'pause', 'unpause', 'rename', 'create', 'init', 'scout', 'sbom', 'search', 'builder', 'debug', 'help');
export const COMPOSE_SAFE = S('up', 'down', 'build', 'logs', 'ps', 'exec', 'run', 'start', 'stop', 'restart', 'pull', 'config', 'convert', 'ls', 'images', 'top', 'kill', 'rm', 'create', 'cp', 'port', 'version', 'events', 'pause', 'unpause', 'wait', 'watch', 'attach', 'stats', 'scale', 'alpha', 'help');
// docker -H / --host / --context, DOCKER_HOST / DOCKER_CONTEXT: the command runs on that daemon. A local socket is this machine.
export const LOCAL_DOCKER = /^(unix:\/\/|npipe:\/\/|tcp:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|$)|fd:\/\/|default$|desktop-linux$|colima$|orbstack$|rancher-desktop$)/i;
export const GH_SAFE = { pr: S('view', 'list', 'checks', 'diff', 'create', 'comment', 'status', 'checkout', 'edit', 'ready', 'review', 'close', 'reopen', 'lock', 'unlock', 'update-branch'), issue: S('view', 'list', 'create', 'comment', 'status', 'edit', 'close', 'reopen', 'develop', 'pin', 'unpin', 'lock', 'unlock', 'transfer'),
  run: S('view', 'list', 'watch', 'download', 'rerun', 'cancel'), release: S('view', 'list', 'download'), repo: S('view', 'clone', 'list', 'fork', 'sync', 'set-default', 'gitignore', 'license'), workflow: S('view', 'list'),
  cache: S('list'), label: S('list', 'create', 'edit', 'clone'), search: null, browse: null, status: null, auth: null, help: null, config: null, alias: null, extension: null, gist: S('view', 'list', 'clone'),
  ruleset: S('view', 'list', 'check'), attestation: S('verify', 'download'), codespace: S('list', 'view', 'logs', 'ssh', 'code', 'jupyter', 'ports'), project: S('view', 'list', 'field-list', 'item-list'), completion: null, copilot: null, agent: null };
export const AWS_READ = /^(describe|list|get|help|wait|tail|scan|query|batch-get|lookup|filter|search|select|head|estimate|validate|simulate|test-|preview|detect|start-query|ls$|presign$)/;
// AWS s3 high-level options that take no value (https://docs.aws.amazon.com/cli/latest/reference/s3/cp.html and
// /sync.html, read 2026-11-18); every other --option takes one, so the two paths are the words left over.
const S3_BOOL = S('--dryrun', '--quiet', '--recursive', '--delete', '--follow-symlinks', '--no-follow-symlinks', '--no-guess-mime-type', '--only-show-errors', '--no-progress', '--exact-timestamps', '--size-only',
  '--ignore-glacier-warnings', '--force-glacier-transfer', '--no-paginate', '--debug', '--no-verify-ssl', '--no-sign-request', '--no-overwrite', '--progress-multiline', '--no-cli-pager', '--cli-auto-prompt', '--no-cli-auto-prompt');
export function s3Paths(a) {
  const out = [];
  for (let k = 0; k < a.length; k++) {
    const x = a[k];
    if (x.startsWith('--')) { if (!x.includes('=') && !S3_BOOL.has(x)) k++; continue; }
    out.push(x);
  }
  return out;
}
// gcloud wide flags that take a value (https://cloud.google.com/sdk/gcloud/reference, "GCLOUD WIDE FLAGS", read
// 2026-11-18), plus the common per-command ones; the rest are true/false.
export const GCLOUD_VF = ['--account', '--billing-project', '--configuration', '--flags-file', '--flatten', '--format', '--project', '--verbosity', '--impersonate-service-account', '--access-token-file', '--trace-token',
  '--region', '--zone', '--source', '--runtime', '--entry-point', '--trigger-http', '--config', '--image', '--service-account', '--memory', '--timeout', '--tag', '--platform', '--gen2', '--env-vars-file', '--set-env-vars'];
export const GCLOUD_READ = S('list', 'describe', 'get-iam-policy', 'read', 'ls', 'cat', 'help', 'info', 'version', 'get-value', 'print-access-token', 'print-identity-token', 'logs', 'tail', 'browse', 'docs');
export const AZ_VF = ['--subscription', '--output', '-o', '--query', '-g', '--resource-group', '-n', '--name', '--slot', '-s', '--src-path', '--src-url', '--type', '--location', '-l', '--plan', '--runtime', '--sku', '--source', '--image', '--environment', '--target-path'];
export const AZ_READ = S('list', 'show', 'login', 'logout', 'version', 'find', 'help', 'account', 'list-locations', 'get', 'browse', 'tail', 'log', 'list-runtimes', 'wait', 'interactive', 'upgrade', 'extension', 'config', 'configure', 'feedback', 'bicep');
