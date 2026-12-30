import './home.mjs';
// Fix 10a (cross-check A-4, A-6, A-10, N7, N10; deploy-guard-design.md section 7): production detection that does not
// assume one platform. Three sources: the built-in tool table (by day: ask; overnight: deny), effect words on an
// unknown tool (overnight only) and the project's own productionPatterns / productionBranches / deployRemotes (additive),
// with notProduction and the exact commands.previewDeploy as exceptions. Offline; fixtures under os.tmpdir().
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin');
const GUARD = path.join(KIT, 'templates', 'claude', 'hooks', 'guard-bash.mjs');
const { evaluate, psNormalize, configShapeError } = await import(pathToFileURL(GUARD).href);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'clockwork-prod-guard-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const g = (cwd, ...args) => execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
let n = 0;
const mk = (name) => { const d = path.join(TMP, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return fs.realpathSync(d); };
function repo(branch = 'main') {
  const d = mk('repo');
  g(d, 'init', '-q', '-b', branch);
  fs.writeFileSync(path.join(d, 'a.txt'), 'a'); g(d, 'add', 'a.txt'); g(d, 'commit', '-qm', 'init');
  return d;
}
const PLAIN = repo('feat/work'); // not on a production branch, so a bare `git push` is not production

// ctx as main() builds it, from a clockwork.json object
function ctx(cfg = {}, { overnight = false, powershell = false, cwd = PLAIN } = {}) {
  const arr = (k) => (Array.isArray(cfg[k]) ? cfg[k] : []);
  const cmds = cfg.commands || {};
  return {
    cwd, projectDir: cwd, overnight, powershell,
    productionPatterns: () => [...arr('productionPatterns')],
    productionCommands: () => (typeof cmds.productionDeploy === 'string' ? [cmds.productionDeploy] : []),
    previewCommands: () => (typeof cmds.previewDeploy === 'string' ? [cmds.previewDeploy] : []),
    notProduction: () => arr('notProduction'),
    productionBranches: () => arr('productionBranches'),
    deployRemotes: () => arr('deployRemotes'),
    productionByDay: cfg.productionByDay !== false,
  };
}
const verdict = (command, c) => {
  const cmd = c.powershell ? psNormalize(command) : command;
  const { findings } = evaluate(cmd, c);
  const d = findings.find((f) => f.deny); if (d) return 'deny';
  return findings.some((f) => f.ask) ? 'ask' : 'allow';
};
const night = (cfg, o = {}) => ctx(cfg, { ...o, overnight: true });

// ---------------------------------------------------------------- the design's lists
const TABLE_PROD = [
  // 1-2 Vercel
  'vercel --prod', 'vercel deploy --prod', 'vercel deploy --environment=production', 'vercel deploy --environment production', 'vercel --target production', 'vercel --prod --skip-domain',
  'vercel promote dpl_1', 'vercel rollback', 'vercel redeploy https://x.vercel.app', 'vercel alias set dpl_1 example.com', 'vercel remove my-project --yes',
  // 3 wrappers, versions, case, paths
  'npx vercel@latest --prod', 'pnpm dlx vercel@latest deploy --prod', 'Vercel --prod', './node_modules/.bin/vercel --prod',
  // 4-8
  'netlify deploy --prod', 'netlify deploy --prod-if-unlocked', 'yarn netlify deploy --prod',
  'wrangler deploy', 'pnpm wrangler deploy', 'wrangler versions deploy', 'wrangler rollback', 'wrangler secret put KEY', 'wrangler d1 migrations apply db --remote', 'wrangler pages deploy dist',
  'fly deploy', 'flyctl deploy', 'firebase deploy', 'firebase deploy --only hosting', 'firebase hosting:clone a:pr-1 a:live',
  'heroku container:release web', 'heroku pipelines:promote', 'heroku releases:rollback',
  'render deploys create srv-1', 'railway up', 'railway redeploy',
  // 9-11
  'cdk deploy', 'sam deploy', 'ampx pipeline-deploy --branch main --app-id x', 'amplify publish', 'aws s3 sync dist s3://bucket --delete', 'aws cloudformation deploy --stack-name s --template-file t.yml',
  'gcloud app deploy', 'gcloud run deploy svc', 'az webapp deploy -g g -n n --src-path a.zip', 'az webapp deployment slot swap -g g -n n --slot staging', 'azd up', 'azd deploy', 'func azure functionapp publish app', 'swa deploy --env production',
  'kubectl apply -f prod.yaml', 'helm upgrade --install app ./chart', 'helm rollback app 3', 'terraform apply', 'terraform apply -auto-approve', 'terraform apply plan.out', 'terraform destroy', 'pulumi up --yes',
  // 12-16
  'npm publish', 'npm publish --workspaces', 'pnpm publish', 'pnpm -r publish', 'yarn npm publish', 'yarn publish', 'twine upload dist/*', 'uv publish', 'cargo publish', 'docker push org/app:latest', 'docker buildx build -t t --push .',
  'gh pr merge 3 --squash', 'gh -R o/r pr merge 3', 'gh pr merge 3 --auto', 'gh release create v1', 'gh workflow run deploy.yml', 'gh api -X PUT repos/o/r/pulls/3/merge', 'gh api repos/o/r/merges -f base=main -f head=x',
  'supabase db push', 'supabase db push --remote', 'supabase db push --linked', 'supabase db reset --remote', 'supabase migration up --remote', 'supabase functions deploy fn',
  'npx prisma migrate deploy',
  'wp plugin update --all --ssh=user@host', 'wp @production cache flush',
];
// Overnight-only rows: the command changes something but the text cannot prove it is production (or the row is not
// verified), so by day nothing happens and overnight it is denied.
const NIGHT_ONLY = ['aws lambda update-function-code --function-name f --zip-file fileb://f.zip', 'prisma db push --accept-data-loss', 'prisma migrate reset',
  'gcloud app deploy --no-promote', 'twine upload -r testpypi dist/*'];
const GIT_PROD = ['git push origin main', 'git push origin HEAD:main', 'git push origin master', 'git push origin feat:production', 'git push origin gh-pages',
  'git push origin v1.0.0', 'git push --tags', 'git push --follow-tags'];
const EFFECT = ['sst deploy --stage prod', 'kamal deploy', 'eb deploy', 'gem push x.gem', 'mvn deploy', 'dotnet nuget push x.nupkg'];
const ALLOWED_NIGHT = [
  // 27 previews
  'vercel', 'vercel deploy', 'vercel deploy --prebuilt', 'netlify deploy', 'wrangler preview', 'wrangler versions upload', 'firebase hosting:channel:deploy pr-12', 'ampx sandbox --once',
  // 28 dry runs
  'wrangler deploy --dry-run', 'npm publish --dry-run', 'cargo publish --dry-run', 'uv publish --dry-run', 'kubectl apply --dry-run=client -f x.yaml', 'helm upgrade app ./chart --dry-run=client',
  'supabase db push --dry-run', 'aws s3 sync dist s3://b --dryrun', 'sam deploy --no-execute-changeset', 'cdk deploy --method=prepare-change-set',
  // 29 plans and reads
  'terraform plan', 'pulumi preview', 'cdk diff', 'vercel ls --prod', 'vercel logs --prod', 'vercel env pull', 'vercel promote status', 'gh pr view 3', 'gh release view v1',
  'gh release create v1 --draft', 'gh api repos/o/r/pulls', 'aws s3 ls', 'aws ec2 describe-instances', 'kubectl get pods',
  // 30 local work
  'git apply fix.patch', 'git push -u origin feat/login', 'git push origin HEAD:feat/x', 'cargo build --release', 'npm run build', 'npm run deploy:preview', 'prisma migrate dev',
  'rails db:migrate', 'alembic upgrade head', 'docker build -t t .', 'docker compose up -d', 'supabase db push --local', 'wp cache flush', 'wp --ssh=docker:wordpress cache flush',
  // 31 text, not commands
  'echo "vercel --prod"', 'git commit -m "netlify deploy --prod"', "cat <<'EOF'\nterraform apply\nEOF", 'gh pr create --body "run npm publish later"',
];

describe('Fix 10a: overnight, built-in table rows are denied', () => {
  for (const c of TABLE_PROD) test(c, () => assert.equal(verdict(c, night({})), 'deny', c));
  for (const c of NIGHT_ONLY) test(`night-only row: ${c}`, () => assert.equal(verdict(c, night({})), 'deny', c));
});

describe('Fix 10a: by day a table row asks once; productionByDay false switches it off', () => {
  for (const c of TABLE_PROD) {
    test(c, () => {
      assert.equal(verdict(c, ctx({})), 'ask', `by day: ${c}`);
      assert.equal(verdict(c, ctx({ productionByDay: false })), 'allow', `productionByDay false: ${c}`);
    });
  }
  test('night-only rows and effect words do nothing by day', () => {
    for (const c of [...NIGHT_ONLY, ...EFFECT]) assert.equal(verdict(c, ctx({})), 'allow', c);
  });
  test('the ask reason names the command, why and the off switch', () => {
    const { findings } = evaluate('netlify deploy --prod', ctx({}));
    const a = findings.find((f) => f.ask).ask;
    assert.match(a, /netlify deploy --prod/); assert.match(a, /Netlify/); assert.match(a, /"productionByDay": false/);
  });
});

describe('Fix 10a: overnight, unknown tools with an effect word are denied', () => {
  for (const c of EFFECT) test(c, () => assert.equal(verdict(c, night({})), 'deny', c));
});

describe('Fix 10a: overnight, previews, dry runs, reads, local work and text are allowed', () => {
  for (const c of ALLOWED_NIGHT) test(JSON.stringify(c), () => {
    assert.equal(verdict(c, night({ commands: { previewDeploy: '' } })), 'allow', c);
    assert.equal(verdict(c, ctx({})), 'allow', `by day too: ${c}`);
  });
});

describe('Fix 10a: git production branches (A-10), tags, deploy remotes', () => {
  for (const c of GIT_PROD) test(`night deny, day ask: ${c}`, () => {
    assert.equal(verdict(c, night({})), 'deny', c);
    if (!/tags|v1\.0\.0|production|gh-pages/.test(c)) assert.equal(verdict(c, ctx({})), 'ask', `by day: ${c}`);
  });
  test('the default branch from origin/HEAD counts (trunk)', () => {
    const origin = repo('trunk'); const clone = mk('clone');
    execFileSync('git', ['clone', '-q', origin, clone], { env: GIT_ENV });
    g(clone, 'checkout', '-q', '-b', 'feat/x');
    assert.equal(verdict('git push origin trunk', night({}, { cwd: clone })), 'deny');
    assert.equal(verdict('git push origin trunk', ctx({}, { cwd: clone })), 'ask');
    assert.equal(verdict('git push origin feat/x', night({}, { cwd: clone })), 'allow');
  });
  test('a bare git push while on the production branch', () => {
    const r = repo('main');
    assert.equal(verdict('git push', night({}, { cwd: r })), 'deny');
    assert.equal(verdict('git push', ctx({}, { cwd: r })), 'ask');
    assert.equal(verdict('git push', night({}, { cwd: PLAIN })), 'allow');
  });
  test('deployRemotes and productionBranches add to the list', () => {
    assert.equal(verdict('git push dokku feature', night({ deployRemotes: ['dokku'] })), 'deny');
    assert.equal(verdict('git push dokku feature', night({})), 'allow');
    assert.equal(verdict('git push origin develop', night({ productionBranches: ['develop'] })), 'deny');
    assert.equal(verdict('git push origin develop', night({})), 'allow');
  });
  test('a remote on git.heroku.com is a deploy remote for main and master', () => {
    const r = repo('feat/h');
    g(r, 'remote', 'add', 'heroku', 'https://git.heroku.com/app.git');
    g(r, 'remote', 'add', 'herokuish', 'https://example.com/app.git');
    assert.equal(verdict('git push heroku main', night({}, { cwd: r })), 'deny');
    assert.equal(verdict('git push heroku feat/h:main', night({}, { cwd: r })), 'deny');
    assert.equal(verdict('git push herokuish feat/h', night({}, { cwd: r })), 'allow');
  });
  test('overnight a remote named production or live counts as a deploy remote; a tool\'s entry file run by node is that tool', () => {
    assert.equal(verdict('git push production feature', night({})), 'deny');
    assert.equal(verdict('git push production feature', ctx({})), 'allow', 'by day only a listed deployRemote asks');
    assert.equal(verdict('node node_modules/vercel/dist/index.js --prod', night({})), 'deny');
    assert.equal(verdict('node node_modules/vercel/dist/index.js --prod', ctx({})), 'ask');
    assert.equal(verdict('node node_modules/vercel/dist/index.js ls', night({})), 'allow');
  });
  test('branch names keep their case: Main is not main', () => {
    assert.equal(verdict('git push origin Main', night({})), 'allow');
  });
});

describe('Fix 10a: project exceptions and additions', () => {
  test('notProduction clears a table row; previewDeploy text is the preview even with "deploy" in it', () => {
    assert.equal(verdict('wrangler deploy --env staging', night({})), 'deny');
    assert.equal(verdict('wrangler deploy --env staging', night({ notProduction: ['wrangler deploy --env staging\\b'] })), 'allow');
    assert.equal(verdict('node scripts/deploy-preview.mjs', night({ commands: { previewDeploy: 'node scripts/deploy-preview.mjs' } })), 'allow');
  });
  test('productionPatterns and commands.productionDeploy add; an empty list cannot switch the table off (39)', () => {
    assert.equal(verdict('mytool ship-it', night({ productionPatterns: ['mytool ship-it'] })), 'deny');
    assert.equal(verdict('mytool ship-it', ctx({ productionPatterns: ['mytool ship-it'] })), 'ask');
    assert.equal(verdict('cd site && python3 up.py', night({ commands: { productionDeploy: 'cd site && python3 up.py' } })), 'deny');
    assert.equal(verdict('vercel --prod', night({ productionPatterns: [] })), 'deny');
  });
  test('the old 2.5 default list still works next to the table (38)', () => {
    const old = { productionPatterns: ['vercel --prod', 'vercel deploy --prod', 'gh pr merge', 'git push [^ ]+ [^ ]*:main'] };
    assert.equal(verdict('vercel --prod', night(old)), 'deny');
    assert.equal(verdict('netlify deploy --prod', night(old)), 'deny');
  });
  test('wp-cli.yml with ssh: makes every wp command remote', () => {
    const d = mk('wp');
    assert.equal(verdict('wp cache flush', night({}, { cwd: d })), 'allow');
    fs.writeFileSync(path.join(d, 'wp-cli.yml'), 'ssh: user@host\npath: /var/www\n');
    assert.equal(verdict('wp cache flush', night({}, { cwd: d })), 'deny');
  });
});

describe('Fix 10a: chain rule, unreadable programs, nesting', () => {
  test('a production step after ";" is denied; after && it asks (37)', () => {
    assert.equal(verdict('pnpm build; netlify deploy --prod', ctx({})), 'deny');
    assert.equal(verdict('pnpm build && netlify deploy --prod', ctx({})), 'ask');
  });
  test('overnight a program held in a variable, or text nested too deep, cannot be cleared (25)', () => {
    assert.equal(verdict('$TOOL deploy', night({})), 'deny');
    assert.equal(verdict('eval eval eval eval eval eval eval eval vercel --prod', night({})), 'deny');
    assert.equal(verdict('$TOOL deploy', ctx({})), 'allow', 'by day: as before');
  });
});

describe('Fix 10a: Windows program names and PowerShell (N10, 42-44)', () => {
  const ps = (cfg = {}) => night(cfg, { powershell: true });
  for (const c of ['vercel.cmd --prod', 'Vercel.EXE --prod', 'npx.cmd vercel --prod', '& vercel --prod', '& "C:\\Program Files\\nodejs\\vercel.cmd" --prod',
    '.\\node_modules\\.bin\\netlify.cmd deploy --prod', 'npm.cmd publish', 'wsl vercel --prod', 'cmd /c "netlify deploy --prod"', 'Start-Process vercel -ArgumentList "--prod"',
    'pnpm.ps1 publish', '& $v --prod']) {
    test(`PowerShell night deny: ${c}`, () => assert.equal(verdict(c, ps()), 'deny', c));
  }
  test('PowerShell night allow: a case-different branch, a read', () => {
    assert.equal(verdict('git push origin Main', ps()), 'allow');
    assert.equal(verdict('vercel.cmd ls --prod', ps()), 'allow');
  });
  test('the PowerShell chain refusal uses if ($?), not &&', () => {
    const { findings } = evaluate(psNormalize('npm run build; netlify deploy --prod'), ctx({}, { powershell: true }));
    const d = findings.find((f) => f.deny).deny;
    assert.match(d, /if \(\$\?\)/); assert.doesNotMatch(d, /&&/);
  });
  test('Bash: case and .exe/.cmd spellings are the same program on every platform', () => {
    assert.equal(verdict('VERCEL --prod', night({})), 'deny');
    assert.equal(verdict('/usr/local/bin/netlify.cmd deploy --prod', night({})), 'deny');
  });
});

// ---------------------------------------------------------------- the hook process: config shape (N7), --explain
const runGuard = (args, input, env = {}) => spawnSync(process.execPath, [GUARD, ...args], { input: input ? JSON.stringify(input) : '', encoding: 'utf8', env: { ...process.env, OVERNIGHT: undefined, CLOCKWORK_ROOT: undefined, ...env } });
function project(cfg) {
  const d = mk('proj'); fs.mkdirSync(path.join(d, '.claude'));
  fs.writeFileSync(path.join(d, '.claude', 'clockwork.json'), typeof cfg === 'string' ? cfg : JSON.stringify(cfg));
  return d;
}
const call = (root, command, overnight) => {
  const env = { CLAUDE_PROJECT_DIR: root }; if (overnight) env.OVERNIGHT = '1'; else env.OVERNIGHT = '';
  const r = runGuard([], { session_id: 's', cwd: root, tool_name: 'Bash', tool_input: { command } }, env);
  let json = null; try { json = JSON.parse(r.stdout); } catch { /* none */ }
  return { code: r.status, json, stderr: r.stderr };
};

describe('Fix 10a: a clockwork.json with the wrong shape is a broken file (N7, test 40)', () => {
  for (const bad of [{ productionPatterns: 'wrangler deploy' }, { productionPatterns: [1, 'wrangler deploy'] }, { commands: { productionDeploy: ['wrangler deploy'] } },
    { notProduction: 'x' }, { productionBranches: 'main' }, { deployRemotes: [{}] }, { productionByDay: 'no' }]) {
    test(JSON.stringify(bad), () => {
      assert.ok(configShapeError(bad), 'named as an error');
      const root = project(bad);
      const day = call(root, 'ls', false);
      assert.equal(day.code, 0); assert.match(day.json.systemMessage, /clockwork\.json/);
      assert.equal(call(root, 'ls', true).code, 2, 'overnight every command is denied');
    });
  }
  test('the right shapes are not an error', () => {
    assert.equal(configShapeError({ productionPatterns: [], notProduction: ['x'], productionBranches: ['main'], deployRemotes: ['dokku'], productionByDay: false, commands: { productionDeploy: 'x' } }), null);
    assert.equal(configShapeError({}), null);
  });
});

describe('Fix 10a: --explain prints both verdicts and the rule (41)', () => {
  test('netlify deploy --prod', () => {
    const r = runGuard(['--explain', 'netlify deploy --prod'], null, { CLAUDE_PROJECT_DIR: project({}) });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /by day: deny/); assert.match(r.stdout, /overnight: deny/); assert.match(r.stdout, /Netlify/);
    assert.match(r.stdout, /https:\/\/cli\.netlify\.com/);
  });
  test('a harmless command', () => {
    const r = runGuard(['--explain', 'npm test'], null, { CLAUDE_PROJECT_DIR: project({}) });
    assert.match(r.stdout, /by day: allow/); assert.match(r.stdout, /overnight: allow/);
  });
});

describe('Fix 10a: the new project default names no platform', () => {
  test('templates/clockwork.json: productionPatterns [] and the new keys', () => {
    const j = JSON.parse(fs.readFileSync(path.join(KIT, 'templates', 'clockwork.json'), 'utf8'));
    assert.deepEqual(j.productionPatterns, []);
    for (const k of ['productionBranches', 'deployRemotes', 'notProduction']) assert.deepEqual(j[k], [], k);
    assert.equal(j.productionByDay, true);
    assert.doesNotMatch(JSON.stringify(j), /vercel/i);
    assert.equal(configShapeError(j), null);
  });
});

describe('Fix 10a: a project that still holds the 2.5 default list (38)', () => {
  test('the installer and the doctor print one line; clockwork.json is not rewritten', () => {
    const INSTALL = path.join(KIT, 'install.mjs');
    const ENV = { ...process.env, CLOCKWORK_SYNCED_ROOTS: '', CLAUDE_PROJECT_DIR: '' };
    const p = mk('old-default');
    const first = spawnSync(process.execPath, [INSTALL, p, '--stack', 'other', '--apply'], { encoding: 'utf8', env: ENV });
    assert.equal(first.status, 0, first.stdout + first.stderr);
    const cfgFile = path.join(p, '.claude', 'clockwork.json');
    const old = { ...JSON.parse(fs.readFileSync(cfgFile, 'utf8')), productionPatterns: ['vercel --prod', 'vercel deploy --prod', 'gh pr merge', 'git push [^ ]+ [^ ]*:main'] };
    fs.writeFileSync(cfgFile, JSON.stringify(old, null, 2));
    const before = fs.readFileSync(cfgFile, 'utf8');
    const again = spawnSync(process.execPath, [INSTALL, p, '--apply'], { encoding: 'utf8', env: ENV });
    assert.match(again.stdout + again.stderr, /productionPatterns still holds the 2\.5 default; it is built in now and can be set to \[\]/);
    assert.equal(fs.readFileSync(cfgFile, 'utf8'), before, 'project-owned: never rewritten');
    const d = spawnSync(process.execPath, [path.join(p, '.claude/hooks/clockwork-doctor.mjs'), '--report', '--json', '--root', p], { encoding: 'utf8', env: ENV });
    assert.ok(JSON.parse(d.stdout).warns.some((w) => /productionPatterns still holds the 2\.5 default/.test(w.text)), d.stdout.slice(0, 600));
  });
});

// Release blocker 5 (final check 6): overnight a script whose name says release, publish, ship or prod, or inline code
// whose string literals hold a production command or an effect word, is refused. By day neither asks.
describe('Release blocker 5: interpreter scripts and inline code overnight', () => {
  const NIGHT_DENY = [
    'node scripts/release.js', 'node scripts/publish.js', 'python3 scripts/ship.py', 'bun scripts/prod-sync.ts', 'deno run -A scripts/release.ts', 'ruby scripts/publish.rb',
    `node -e "require('child_process').execSync('vercel --prod')"`,
    `python3 -c "import subprocess; subprocess.run('vercel --prod', shell=True)"`,
    `node -e "require('child_process').execSync('npm run release')"`,
    `node -e "run('deploy')"`,
  ];
  test('each is denied overnight and not asked by day', () => {
    for (const c of NIGHT_DENY) {
      assert.equal(verdict(c, night({})), 'deny', c);
      assert.equal(verdict(c, ctx({})), 'allow', c);
    }
  });
  test('names and code that only look alike stay allowed overnight', () => {
    for (const c of ['node scripts/relationship.js', 'node scripts/product-list.js', 'python3 scripts/shipping_rates.py', 'node scripts/release-preview.js', 'lsb_release -a',
      `node -e "const a = []; a.push(1); console.log('hello world')"`, `node -e "require('child_process').execSync('git push origin feat/x')"`]) {
      assert.equal(verdict(c, night({})), 'allow', c);
    }
  });
});
