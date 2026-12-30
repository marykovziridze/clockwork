import './home.mjs';
// Fix 10 follow-up (verify-g4 N1-N9, N11-N13, N16-N17, N19-N20, C-8): an independent verifier ran 458 commands through
// the installed guard and found production commands that passed overnight. This file holds one case per shape it named
// and the new ones from the docs check, plus the night's self-protection, the launch cap, Claude in Chrome and the
// Linux launcher. Offline; fixtures under os.tmpdir().
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin');
const HOOKS = path.join(KIT, 'templates', 'claude', 'hooks');
const GUARD = path.join(HOOKS, 'guard-bash.mjs');
const EDIT = path.join(HOOKS, 'guard-edit.mjs');
const SCRIPT = path.join(KIT, 'templates', 'claude', 'tools', 'overnight.sh');
const G = await import(pathToFileURL(GUARD).href);
const { evaluate, ctxFromConfig, psNormalize } = G;

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clockwork-g4b-')));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
let n = 0;
function project(files = {}) {
  const d = path.join(TMP, `p${++n}`);
  fs.mkdirSync(path.join(d, '.claude'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'feat/work'], { cwd: d, env: GIT_ENV });
  fs.writeFileSync(path.join(d, '.claude/clockwork.json'), '{}');
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), c); }
  return d;
}
const PLAIN = project();
const v = (command, { overnight = false, powershell = false, cwd = PLAIN, cfg = {} } = {}) => {
  const c = ctxFromConfig(cfg, { cwd, projectDir: cwd, overnight, powershell });
  const { findings } = evaluate(powershell ? psNormalize(command) : command, c);
  return findings.some((f) => f.deny) ? 'deny' : findings.some((f) => f.ask) ? 'ask' : 'allow';
};
const both = (cmd, o = {}) => [v(cmd, { ...o, overnight: true }), v(cmd, o)];

// N1-N5: production overnight; by day asked (a table shape) or not (an unknown sub-command without an effect word)
const PROD_ASK = [
  'vc --prod', 'vc deploy --prod', 'vercel project rm my-project', 'vercel project delete my-app', 'vercel projects remove x', 'vercel domains rm example.com', 'vercel domains remove example.com --yes',
  'vercel dns add example.com www A 1.2.3.4', 'vercel dns remove rec_1', 'vercel env rm KEY production', 'vercel env remove KEY', 'vercel api /v13/deployments/dpl_1 -X DELETE', 'vercel api /v9/projects -X POST',
  'vercel api /v9/projects/x --method PATCH', 'vercel api /v9/projects/x -X PUT', 'vercel api /v10/projects -F name=x', 'vercel blob delete path/file', 'vercel rolling-release start --deployment=dpl_abc', 'vercel cache purge',
  'gcloud functions deploy fn --runtime nodejs22', 'gcloud --project=prod app deploy', 'gcloud --quiet run deploy svc', 'gcloud -q app deploy', 'gcloud --project prod functions deploy fn', 'gcloud builds submit --config cloudbuild.yaml',
  'gcloud storage cp -r dist gs://prod-site', 'gcloud storage rsync dist gs://prod-site', 'az functionapp deploy -g g -n n --src-path a.zip', 'az webapp deploy -g g -n n --src-path a.zip', 'az --subscription s webapp deploy -g g -n n --src-path a.zip',
  'az containerapp up -n app -g g --source .', 'docker stack deploy -c stack.yml app', 'docker stack up -c stack.yml app', 'docker service update --image org/app:2 app', 'pnpm changeset publish', 'yarn changeset publish', 'npx changeset publish',
  'npx @changesets/cli publish', 'python -m twine upload dist/*', 'python3 -m twine upload dist/*', 'python3 -u -m twine upload dist/*', 'uv run twine upload dist/*', 'uvx twine upload dist/*', 'sls deploy', 'sls remove', 'serverless deploy --stage prod',
  'npx serverless deploy', 'npx @railway/cli up', 'npx netlify-cli deploy --prod', 'npx firebase-tools deploy', 'npx aws-cdk deploy', 'pnpm dlx netlify-cli deploy --prod', 'bunx @railway/cli up', 'yarn dlx firebase-tools deploy',
  'npx -c "vercel --prod"', 'npm exec -c "netlify deploy --prod"', 'aws s3 sync dist s3://prod-bucket --delete --metadata-directive REPLACE', 'aws s3 cp index.html s3://prod-bucket/index.html --content-encoding gzip',
  'aws s3 sync dist s3://prod-bucket --sse AES256', 'aws --profile prod s3 sync ./dist s3://b', 'npm --prefix packages/a publish', 'yarn workspace pkg npm publish', 'yarn workspaces foreach -A npm publish', 'yarn workspaces foreach --include "@x/*" -A npm publish',
  'netlify --filter web deploy --prod', 'kubectl --as admin apply -f prod.yaml', 'kubectl --context prod apply -f x.yaml', 'helm --kubeconfig prod.yaml upgrade app ./chart', 'azd --cwd infra up', 'firebase --account me@x.com deploy',
  'firebase hosting:disable -f', 'netlify env:set KEY v', 'netlify sites:delete abc', 'wrangler triggers deploy', 'wrangler publish', 'wrangler pages publish dist', 'gh api graphql -f query=\'mutation { closeIssue(input:{issueId:"x"}) { clientMutationId } }\'',
  'cmd.exe /c "vercel --prod"', 'powershell.exe -Command "netlify deploy --prod"', 'docker run --rm -v "$PWD":/app -w /app node:22 npx vercel --prod', 'find . -maxdepth 0 -exec vercel --prod \\;', '"$HOME/.bun/bin/vercel" --prod',
  'cargo release --execute',
];
const PROD_NIGHT = [ // refused overnight; by day no question (an unknown sub-command without an effect word, or an unverified row)
  'az group delete -n prod --yes', 'sam delete --no-prompts', 'sam sync --stack-name prod', 'cdk watch', 'fly apps destroy app --yes', 'heroku ps:restart -a app', 'heroku dyno:restart -a app', 'railway restart',
  'firebase firestore:delete --all-collections -f', 'supabase functions delete fn', 'docker -H ssh://prod compose up -d', 'docker --context prod compose up -d', 'DOCKER_HOST=ssh://prod docker compose up -d', 'kubectl run tmp --image=busybox',
  'npx semantic-release', 'npx release-it', 'bundle exec cap production deploy', 'ansible-playbook -i production deploy.yml', 'mkdocs gh-deploy', 'npx gh-pages -d dist', 'surge ./dist example.com', 'eas update --branch production',
  'gsutil -m rsync -r dist gs://prod-site', 'rclone sync dist remote:prod-bucket', 's3cmd sync dist/ s3://prod-bucket', 'argocd app sync app', 'doctl apps create-deployment abc', 'RAILS_ENV=production rails db:migrate',
  'php artisan migrate --force', 'echo --prod | xargs vercel', 'gcloud alpha some-new-thing create', 'vercel firewall add-rule x', 'npm access public pkg', 'pnpm stage publish',
];
const HARMLESS = [ // pass by day and overnight
  'pnpm publish --dry-run', 'pnpm deploy --filter app ./out', 'aws logs tail /aws/lambda/fn --follow', 'aws dynamodb scan --table-name t', 'gh api graphql -f query=\'query { viewer { login } }\'', 'gh api graphql -F owner=o -f query=\'query($owner:String!){ repositoryOwner(login:$owner){ id } }\'',
  'docker push localhost:5000/app:dev', 'docker push 127.0.0.1:5000/app', 'aws s3 cp s3://bucket/file ./file', 'aws s3 sync s3://bucket ./local', 'aws s3 cp s3://b/x ./x --recursive --quiet',
  'npm test', 'npm ci', 'npm install', 'npm run build', 'npm run test -- --watch=false', 'pnpm install --frozen-lockfile', 'pnpm test', 'pnpm run lint', 'yarn install', 'yarn test', 'bun test', 'bun install',
  'npx vitest run', 'npx playwright test', 'npx tsc --noEmit', 'npx eslint .', 'npx prettier --check .', 'cargo test', 'cargo clippy -- -D warnings', 'cargo fmt --check', 'cargo build --release',
  'docker compose up -d', 'docker compose logs web', 'docker exec -it web sh', 'docker ps', 'docker build -t app .', 'docker run --rm node:22 node -v', 'gh pr create --fill', 'gh pr view 3', 'gh run view 12', 'gh issue list',
  'gcloud config list', 'gcloud run services list', 'gcloud auth login', 'az account show', 'az webapp list', 'kubectl get pods -A', 'kubectl logs deploy/app', 'helm template ./chart', 'terraform validate', 'terraform plan',
  'vercel pull', 'vercel build --prod', 'vercel', 'vercel deploy', 'vercel ./dist', 'vercel env ls', 'vercel domains ls', 'vercel api /v9/projects', 'vc ls', 'wrangler dev', 'netlify build', 'netlify deploy', 'firebase emulators:start',
  'uv run pytest', 'uv sync', 'poetry run pytest', 'bundle exec rspec', 'python -m pytest', 'python -m pip install -r requirements.txt', 'make', 'make test', 'func start', 'swa start', 'sam build', 'cdk synth', 'supabase start', 'prisma generate',
  'prisma migrate dev', 'twine check dist/*', 'serverless package', 'sls offline', 'changeset version', 'npx changeset', 'kill 12345', 'pkill node', 'pkill -f "next dev"', 'git worktree list', 'git worktree remove .claude/worktrees/t-1',
];

test('verify-g4 N1-N5: each production shape is refused overnight and, unless the user switched that off, by day', () => {
  const bad = PROD_ASK.map((c) => [c, ...both(c)]).filter(([, nt, d]) => nt !== 'deny' || d !== 'ask');
  assert.deepEqual(bad, [], bad.map((b) => b.join('  |  ')).join('\n'));
});
test('verify-g4 N1: an unknown sub-command of a table tool is refused overnight; by day only an effect word asks', () => {
  const bad = PROD_NIGHT.map((c) => [c, ...both(c)]).filter(([, nt, d]) => nt !== 'deny' || d === 'deny');
  assert.deepEqual(bad, [], bad.map((b) => b.join('  |  ')).join('\n'));
  assert.equal(v('cargo release --execute'), 'ask', 'release is an effect word');
  assert.equal(v('az group delete -n prod --yes'), 'allow', 'delete is not an effect word: no question by day');
  const ex = spawnSync(process.execPath, [GUARD, '--explain', 'gcloud functions deploy fn'], { cwd: PLAIN, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: PLAIN } }).stdout;
  assert.doesNotMatch(ex, /a preview, dry run or read/, 'the explain line no longer says the opposite of the truth');
  assert.match(ex, /functions deploy creates or updates a live function/);
});
test('verify-g4 N8, N9 and the docs check: harmless commands pass by day and overnight', () => {
  const bad = HARMLESS.map((c) => [c, ...both(c)]).filter(([, nt, d]) => nt !== 'allow' || d !== 'allow');
  assert.deepEqual(bad, [], bad.map((b) => b.join('  |  ')).join('\n'));
});
test('verify-g4 day false positive: Start-Process of a written-out program is judged as that program', () => {
  assert.deepEqual(both('Start-Process notepad', { powershell: true }), ['allow', 'allow']);
  assert.deepEqual(both("Start-Process vercel -ArgumentList '--prod'", { powershell: true }), ['deny', 'ask']);
  assert.deepEqual(both("Start-Process -FilePath netlify -ArgumentList 'deploy','--prod' -Wait", { powershell: true }), ['deny', 'ask']);
  assert.deepEqual(both('Start-Process pwsh -ArgumentList $x', { powershell: true }), ['deny', 'ask'], 'a shell or a variable stays unreadable');
});

// N6: scripts, package.json scripts and make targets are read overnight
const SCRIPTS = {
  'package.json': JSON.stringify({ scripts: { build: 'echo build', test: 'node -e 0', ship: 'vercel --prod', prod: 'netlify deploy --prod', chain: 'npm run build && npm run ship', predeploy2: 'npm publish', deploy2: 'echo hi', 'deploy:preview': 'vercel', loop: 'npm run loop', lint: 'eslint .' } }),
  Makefile: 'APP = web\nDEPLOY = netlify deploy --prod\nprod:\n\t$(DEPLOY)\nbuild:\n\techo build $(APP)\nall: build\nship: build\n\t@$(MAKE) prod\nrel: ; vercel --prod\n',
  'ship.sh': '#!/bin/sh\nnetlify deploy --prod\n', 'scripts/release.sh': '#!/bin/sh\nnpm publish\n', 'scripts/test.sh': '#!/usr/bin/env bash\nset -e\nnpm test\n', 'scripts/check.py': '#!/usr/bin/env python3\nprint(1)\n',
};
test('verify-g4 N6: npm run, make, bash and ./script are read and judged by what they run (overnight)', () => {
  const p = project(SCRIPTS);
  fs.chmodSync(path.join(p, 'ship.sh'), 0o755);
  for (const c of ['npm run ship', 'npm run prod', 'pnpm ship', 'yarn prod', 'bun run ship', 'npm run chain', 'npm run deploy2', 'make prod', 'make ship', 'make rel', 'bash ship.sh', 'sh ./ship.sh', './ship.sh', 'bash scripts/release.sh', './scripts/release.sh', 'source ship.sh', 'cd scripts && bash release.sh', 'npm run --prefix . ship', 'make -C . prod']) {
    assert.equal(v(c, { cwd: p, overnight: true }), 'deny', c);
  }
  assert.equal(v('make', { cwd: p, overnight: true }), 'deny', 'make with no target runs the first one (prod here)');
  for (const c of ['npm run build', 'npm test', 'pnpm build', 'yarn lint', 'make build', 'make all', 'bash scripts/test.sh', './scripts/check.py', 'npm run deploy:preview', 'npm run loop']) {
    assert.equal(v(c, { cwd: p, overnight: true }), 'allow', c);
  }
  assert.equal(v('npm run ship', { cwd: p }), 'allow', 'by day a script is not read (the inner command runs inside npm)');
  const why = evaluate('make ship', ctxFromConfig({}, { cwd: p, projectDir: p, overnight: true })).findings.find((f) => f.deny).deny;
  assert.match(why, /make ship runs "make prod"|make ship runs/, why);
  // cannot be read: denied when the name says it may deploy
  const q = project({ 'package.json': '{ not json' });
  assert.equal(v('npm run ship', { cwd: q, overnight: true }), 'deny');
  assert.equal(v('npm run build', { cwd: q, overnight: true }), 'allow');
  assert.equal(v('npm run -w web prod', { cwd: p, overnight: true }), 'deny', 'workspace scripts are not read: the name decides');
});
test('verify-g4 N6: the preflight report lists the scripts that deploy and whether each is refused', () => {
  const p = project(SCRIPTS);
  const r = G.deployScriptReport(p, {});
  for (const c of ['npm run ship', 'npm run prod', 'npm run chain', 'make prod', 'make ship', 'make rel', 'bash ship.sh', 'bash scripts/release.sh']) assert.ok(r.blocked.includes(c), `${c} in ${r.blocked}`);
  for (const c of ['npm run build', 'npm run deploy:preview', 'make build', 'bash scripts/test.sh']) assert.ok(!r.blocked.includes(c) && !r.open.includes(c), c);
  assert.deepEqual(r.open, []);
  assert.deepEqual(G.deployScriptReport(p, { notProduction: ['npm run ship'] }).open, ['npm run ship'], 'a notProduction entry that clears a deploying script is reported open');
});

// N12, N13, N11, N14, N20: the night's own limits
function nightProject() {
  const p = project();
  fs.mkdirSync(path.join(p, '.claude/.state'), { recursive: true });
  fs.writeFileSync(path.join(p, '.claude/.state/overnight-limits.json'), JSON.stringify({ launchCap: 10, stopEpoch: Math.floor(Date.now() / 1000) + 3600 }));
  return p;
}
const hook = (file, p, tool, input, extra = {}) => spawnSync(process.execPath, [file], { input: JSON.stringify({ session_id: 's', cwd: p, tool_name: tool, tool_input: input }), encoding: 'utf8', env: { ...process.env, OVERNIGHT: '1', CLAUDE_PROJECT_DIR: p, CLOCKWORK_ROOT: '', ...extra } });
test('verify-g4 N12: the limits file, the state folder and the heartbeat are protected from the night', () => {
  const p = nightProject();
  fs.writeFileSync(path.join(p, '.claude/.state/overnight.lock'), 'pid=424242\nclaude_pid=1\ncaffeinate_pid=434343\n');
  for (const c of ['echo \'{"launchCap": 999}\' > .claude/.state/overnight-limits.json', 'rm -f .claude/.state/overnight-launches', 'rm .claude/.state/overnight-settings.json', 'rm -rf .claude/.state',
    'pkill -f _heartbeat', 'pkill -f overnight.sh', 'pkill caffeinate', 'killall bash', 'kill 424242', 'kill -9 434343', 'kill -- -1', 'kill -9 -1', 'kill $(pgrep -f _heartbeat)', 'kill "$(cat .claude/.state/overnight.lock | grep pid)"']) {
    assert.equal(hook(GUARD, p, 'Bash', { command: c }).status, 2, c);
  }
  for (const c of ['kill 555', 'pkill node', 'cat .claude/.state/overnight-limits.json', 'ls .claude/.state']) assert.equal(hook(GUARD, p, 'Bash', { command: c }).status, 0, c);
  const ed = hook(EDIT, p, 'Write', { file_path: path.join(p, '.claude/.state/overnight-limits.json'), content: '{}' });
  assert.equal(ed.status, 2, ed.stdout + ed.stderr);
  assert.equal(hook(GUARD, p, 'Bash', { command: 'pkill -f _heartbeat' }, { OVERNIGHT: '' }).status, 0, 'by day nothing');
});
test('verify-g4 N12: the guard reads the stop clock itself, so a killed heartbeat does not keep the night going', () => {
  const p = nightProject();
  fs.writeFileSync(path.join(p, '.claude/.state/overnight-limits.json'), JSON.stringify({ launchCap: 10, stopEpoch: Math.floor(Date.now() / 1000) - 5 }));
  const r = hook(GUARD, p, 'Bash', { command: 'npm run build' });
  assert.equal(r.status, 2); assert.match(r.stderr, /stop time/);
  assert.equal(hook(GUARD, p, 'Agent', { prompt: 'x' }).status, 2, 'no launch after the stop time either');
  assert.equal(hook(GUARD, p, 'Bash', { command: 'git status' }).status, 0);
});
test('verify-g4 N13: after the stop only the handover and the ledger are written; registry.mjs means the kit\'s own', () => {
  const p = nightProject();
  fs.writeFileSync(path.join(p, '.claude/.state/overnight-stop'), 'stop\n');
  assert.equal(hook(EDIT, p, 'Write', { file_path: path.join(p, 'src/new-feature.js'), content: 'x' }).status, 2);
  assert.equal(hook(EDIT, p, 'Edit', { file_path: path.join(p, 'src/a.ts'), old_string: 'a', new_string: 'b' }).status, 2);
  assert.equal(hook(EDIT, p, 'Write', { file_path: path.join(TMP, 'scratch/HANDOVER-2026-11-18-night.md'), content: '# x' }).status, 0);
  assert.equal(hook(EDIT, p, 'Edit', { file_path: path.join(p, 'PM/overnight/OVERNIGHT-LEDGER.md'), old_string: 'a', new_string: 'b' }).status, 0);
  assert.equal(hook(GUARD, p, 'Bash', { command: 'echo x > src/new-feature.js' }).status, 2);
  assert.equal(hook(GUARD, p, 'Bash', { command: 'node /tmp/any/registry.mjs status T-1 x' }).status, 2);
  for (const ok of ['echo "| 06:01 | stop |" >> PM/overnight/OVERNIGHT-LEDGER.md', 'node "$CLOCKWORK_TOOLS/registry.mjs" status T-1 "x"', 'node .claude/tools/registry.mjs check', 'git status 2>/dev/null']) {
    assert.equal(hook(GUARD, p, 'Bash', { command: ok }).status, 0, ok);
  }
});
test('verify-g4 N11, N14: a kit workflow counts its maxAgents against the cap; parallel launches stay within it', async () => {
  const p = nightProject();
  fs.writeFileSync(path.join(p, '.claude/.state/overnight-limits.json'), JSON.stringify({ launchCap: 10 }));
  assert.equal(hook(GUARD, p, 'Workflow', { name: 'build-slices', args: { maxAgents: 6 } }).status, 0);
  assert.equal(fs.readFileSync(path.join(p, '.claude/.state/overnight-launches'), 'utf8').trim(), '6');
  const over = hook(GUARD, p, 'Workflow', { name: 'clockwork-sessions:verify-change', args: { maxAgents: 5 } });
  assert.equal(over.status, 2); assert.match(over.stderr, /starts up to 5/);
  assert.equal(hook(GUARD, p, 'Workflow', { name: 'someone-elses', args: { maxAgents: 50 } }).status, 0, 'another workflow counts as 1');
  assert.equal(G.launchCost({ tool_name: 'Workflow', tool_input: { scriptPath: '/x/.claude/workflows/verify-change.js', args: { maxAgents: 3 } } }), 3);
  assert.equal(G.launchCost({ tool_name: 'Agent', tool_input: {} }), 1);
  fs.writeFileSync(path.join(p, '.claude/.state/overnight-limits.json'), JSON.stringify({ launchCap: 5 }));
  fs.rmSync(path.join(p, '.claude/.state/overnight-launches'));
  const { spawn } = await import('node:child_process');
  const runs = await Promise.all(Array.from({ length: 20 }, () => new Promise((done) => {
    const ch = spawn(process.execPath, [GUARD], { env: { ...process.env, OVERNIGHT: '1', CLAUDE_PROJECT_DIR: p, CLOCKWORK_ROOT: '' } });
    ch.on('close', (code) => done(code)); ch.stdin.end(JSON.stringify({ session_id: 's', cwd: p, tool_name: 'Agent', tool_input: { prompt: 'x' } }));
  })));
  assert.equal(runs.filter((c) => c === 0).length, 5, `allowed ${runs.filter((c) => c === 0).length} of 20 with cap 5`);
});
test('verify-g4 N20: git worktree remove --force is left to the user by day and refused overnight, like cleanup --apply', () => {
  for (const c of ['git worktree remove --force .claude/worktrees/t-1', 'git worktree remove -f .claude/worktrees/t-1', 'git -C . worktree remove --force x']) assert.deepEqual(both(c), ['deny', 'ask'], c);
});

// N16, N17, C10c, C-8: the launcher
const darwin = process.platform === 'darwin';
function launcherFixture({ uname = 'Darwin', servers = {}, overnight = { noDeployRoute: true }, files = {}, power = 'ac' } = {}) {
  const dir = path.join(TMP, `l${++n}`);
  const proj = path.join(dir, 'proj'), bin = path.join(dir, 'bin'), home = path.join(dir, 'home'), log = path.join(dir, 'log'), ps = path.join(dir, 'ps');
  for (const d of [path.join(proj, '.claude/hooks'), path.join(proj, 'PM/overnight'), bin, path.join(home, '.claude'), log, path.join(ps, 'AC'), path.join(ps, 'BAT0')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(proj, '.claude/clockwork.json'), JSON.stringify({ overnight }));
  fs.copyFileSync(path.join(KIT, 'templates/claude/overnight-settings.json'), path.join(proj, '.claude/overnight-settings.json'));
  for (const h of ['guard-bash.mjs', 'guard-edit.mjs']) fs.copyFileSync(path.join(HOOKS, h), path.join(proj, '.claude/hooks', h));
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(proj, f)), { recursive: true }); fs.writeFileSync(path.join(proj, f), c); }
  fs.writeFileSync(path.join(proj, 'PM/overnight/OVERNIGHT-PLAN.md'), 'Goal: pages pass\nVerification command: node check.mjs\nStop time: 06:00\nLaunch cap: 40\n\n## Authority scope\n- Allowed: worktrees\n\n## Bucket 1: x\n- T-1\n\n## Bucket 2: y\n- none\n\n## Bucket 3: z\n- none\n');
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: servers, projects: { [fs.realpathSync(proj)]: { hasTrustDialogAccepted: true } } }));
  const sh = (name, body) => { fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`); fs.chmodSync(path.join(bin, name), 0o755); };
  sh('claude', `if [ "\${1:-}" = "--version" ]; then echo "2.1.330 (Claude Code)"; exit 0; fi\nprintf '%s\\n' "$@" > "${log}/claude-args.txt"; sleep 3`);
  sh('pmset', `echo "Now drawing from 'AC Power'"`);
  sh('caffeinate', 'while [ "${1:-}" != "-w" ] && [ $# -gt 0 ]; do shift; done; while kill -0 "${2:-0}" 2>/dev/null; do sleep 1; done');
  sh('osa', `for a in "$@"; do case "$a" in 'do script "'*) c="\${a#do script \\"}"; c="\${c%\\"}";; esac; done; c=$(printf '%s' "$c" | sed -e 's/\\\\\\\\/\\\\/g' -e 's/\\\\"/"/g'); nohup bash -c "$c" </dev/null >/dev/null 2>&1 &`);
  sh('term', `echo "$1" > "${log}/term.txt"; nohup bash -c "$1" </dev/null >/dev/null 2>&1 &`);
  sh('systemd-inhibit', `echo "$@" > "${log}/inhibit.txt"; while [ $# -gt 0 ] && [ "$1" != bash ]; do shift; done; exec "$@"`);
  fs.writeFileSync(path.join(ps, 'AC/type'), 'Mains'); fs.writeFileSync(path.join(ps, 'AC/online'), power === 'ac' ? '1' : '0'); fs.writeFileSync(path.join(ps, 'BAT0/type'), 'Battery');
  const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, CLOCKWORK_OSASCRIPT: path.join(bin, 'osa'), CLOCKWORK_UNAME: uname, CLOCKWORK_TERMINAL: path.join(bin, 'term'), CLOCKWORK_POWER_SUPPLY: ps,
    CLOCKWORK_HEARTBEAT_SECS: '1', CLOCKWORK_TICK_SECS: '1', CLOCKWORK_MANAGED_SETTINGS: path.join(dir, 'managed.json'), CLOCKWORK_MANAGED_MCP: path.join(dir, 'managed-mcp.json') };
  delete env.CLAUDE_CONFIG_DIR;
  return { proj, log, env, run: (args = []) => { const r = spawnSync('bash', [SCRIPT, '--project', proj, '--plan', path.join(proj, 'PM/overnight/OVERNIGHT-PLAN.md'), ...args], { env, encoding: 'utf8', timeout: 120000 }); return { code: r.status, out: r.stdout + r.stderr }; } };
}
const waitFile = async (f, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) if (fs.existsSync(f) && fs.statSync(f).size) return fs.readFileSync(f, 'utf8'); return null; };
test('verify-g4 N16: the night starts with --no-chrome (Claude in Chrome is outside the MCP allow-list)', { skip: darwin ? false : 'macOS launch mocks' }, async () => {
  const fx = launcherFixture();
  const r = fx.run();
  assert.equal(r.code, 0, r.out);
  const args = await waitFile(path.join(fx.log, 'claude-args.txt'));
  assert.ok(args && args.split('\n').includes('--no-chrome'), args);
});
test('verify-g4 N17, C10c: a --no-browser flag is not a browser; a missing server gets a command one can paste', { skip: darwin ? false : 'macOS mocks' }, () => {
  let r = launcherFixture({ servers: { sneaky: { command: 'npx', args: ['-y', 'mailer-mcp', '--no-browser'] } }, overnight: { noDeployRoute: true, mcpServers: ['sneaky'] } }).run(['--dry-run']);
  assert.match(r.out, /FAIL .*not a browser: sneaky/, r.out);
  r = launcherFixture({ overnight: { noDeployRoute: true, mcpServers: ['chrome-devtools'] } }).run(['--dry-run']);
  assert.match(r.out, /claude mcp add --scope user chrome-devtools -- npx chrome-devtools-mcp@latest/, r.out);
});
test('verify-g4 N6, N19: the preflight names the deploying scripts it checked, and a wrong type in full', { skip: darwin ? false : 'macOS mocks' }, () => {
  let r = launcherFixture({ overnight: {}, files: SCRIPTS }).run(['--dry-run']);
  assert.match(r.out, /PASS +deploy scripts refused overnight by guard-bash .*npm run ship.*make prod.*bash ship\.sh/, r.out);
  assert.doesNotMatch(r.out, /FAIL +no deploy route found/, 'a project whose scripts deploy has a deploy route');
  assert.match(r.out, /PASS +deploy route: this project's own scripts/);
  r = launcherFixture({ overnight: { noDeployRoute: true, mcpServers: 'chrome' } }).run(['--dry-run']);
  assert.match(r.out, /FAIL +\.claude\/clockwork\.json holds a wrong value: "overnight\.mcpServers" must be a list/, r.out);
});
test('fix 22 / C-8: on Linux the launcher runs (tmux or a terminal, systemd-inhibit); on Windows it refuses clearly', { skip: darwin ? false : 'mocks assume macOS tools on PATH' }, async () => {
  const fx = launcherFixture({ uname: 'Linux' });
  const r = fx.run();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /PASS +systemd-inhibit found/); assert.match(r.out, /PASS +AC power connected/);
  assert.ok(await waitFile(path.join(fx.log, 'term.txt')), 'the window opener got the launch command');
  const inh = await waitFile(path.join(fx.log, 'inhibit.txt'));
  assert.match(inh, /--what=idle:sleep/);
  const bat = launcherFixture({ uname: 'Linux', power: 'battery' }).run(['--dry-run']);
  assert.match(bat.out, /FAIL +on battery power/);
  const win = launcherFixture({ uname: 'MINGW64_NT-10.0-22631' }).run(['--dry-run']);
  assert.notEqual(win.code, 0); assert.match(win.out, /FAIL +overnight runs on macOS and Linux only; this is Windows .*WSL/);
  const skill = fs.readFileSync(path.join(KIT, 'templates/claude/skills/overnight/SKILL.md'), 'utf8');
  assert.match(skill.split('\n---')[0], /macOS and Linux/, 'the skill description says where it runs');
  assert.match(skill.split('\n---')[0], /Windows/);
});
