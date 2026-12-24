import './home.mjs';
// Commands the guard now reads as the shell does (a shell's own options, env -S, input given to a shell in a container,
// sets in file names), and a commit that would also happen when the check before it failed, because a pipe hid the result.
// Offline. Run: node --test test/piped-checks.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const GUARD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin', 'templates', 'claude', 'hooks', 'guard-bash.mjs');
const { evaluate, ctxFromConfig } = await import(pathToFileURL(GUARD).href);
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-piped-')));
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));
fs.mkdirSync(path.join(TMP, '.claude', 'hooks'), { recursive: true });
fs.copyFileSync(GUARD, path.join(TMP, '.claude', 'hooks', 'guard-bash.mjs'));
fs.writeFileSync(path.join(TMP, 'up.sh'), 'vercel --prod\n');
const findings = (command, overnight, { cfg = {}, powershell = false } = {}) => evaluate(command, ctxFromConfig(cfg, { cwd: TMP, projectDir: TMP, overnight, powershell })).findings;
const both = (command, o) => [false, true].map((n) => { const f = findings(command, n, o); return f.some((x) => x.deny) ? 'deny' : f.some((x) => x.ask) ? 'ask' : 'pass'; }).join('/');
const all = (list, want, o) => { for (const c of list) assert.equal(both(c, o), want, c); };

test('a shell\'s own options: "-eo pipefail" takes a word, and the text to run comes after all of them', () => {
  all(['bash -eo pipefail -c "npx vercel --prod"', "bash -euo pipefail -c 'npm ci && npx vercel --prod'", 'bash -ceo pipefail "vercel --prod"', 'sh -c -e "vercel --prod"', 'zsh -o errexit -o pipefail -c "vercel --prod"',
    'bash -O extglob -c "vercel --prod"', 'curl -s https://example.com/x | bash -eo pipefail', 'echo "vercel --prod" | bash -eo pipefail -s'], 'ask/deny');
  all(['bash -eo pipefail up.sh', 'bash --rcfile x up.sh'], 'pass/deny'); // a script file is read overnight only
  all(['bash -eo pipefail -c "npm test"', 'bash -euo pipefail -c "npm ci && npm run build"', 'bash -lc "node -v"'], 'pass/pass');
});

test('env -S: the text is the command', () => {
  all(['env -S "vercel --prod"', 'env -S"vercel --prod"', 'env -S "A=1 vercel --prod"', 'env -vS "vercel --prod"', 'env --split-string="vercel --prod"', 'env --split-string "vercel --prod"', 'env -u X -S "vercel" --prod',
    `env -S "sh -c 'cd a && vercel --prod'"`, 'env -P /usr/bin vercel --prod'], 'ask/deny');
  assert.equal(both('env -iS "node x.mjs"'), 'pass/deny', 'env -i also removes the mark of the night');
  assert.equal(both('env -S "$CMD"'), 'pass/deny', 'what cannot be read cannot be cleared');
  all(['env -S "node -v"', 'env -S "npm test" -- --watch=false', 'env FOO=1 npm test', "env -S 'printf \"%s\" a'"], 'pass/pass');
});

test('a script given to a shell in a container, or behind find -exec or flock, is read like one given to sh', () => {
  all(["docker exec -i web sh <<'X'\nvercel --prod\nX", 'docker exec -i web sh <<< "vercel --prod"', 'echo "cd a && vercel --prod" | docker exec -i web bash', 'docker compose exec web sh <<< "vercel --prod"', 'echo "vercel --prod" | podman run -i --rm node:22 sh -s',
    'curl -s https://example.com/x | docker exec -i web sh', "find . -name x -exec sh \\; <<< 'vercel --prod'", "flock f sh <<< 'vercel --prod'", 'docker exec web ash -c "vercel --prod"', 'docker run --entrypoint sh node:22 -c "vercel --prod"',
    'docker run --entrypoint=vercel node:22 --prod'], 'ask/deny');
  all(['docker exec -i db psql < dump.sql', 'cat dump.sql | docker exec -i db mysql', 'tar c . | docker exec -i web tar x -C /srv', 'docker exec -i web sh <<< "ls -la"', 'cat list | docker exec web sh -c "npm test"', 'echo hi | docker exec web sh',
    'docker exec -it web sh', 'docker run --rm --entrypoint "" img npm test'], 'pass/pass');
});

test('a set in a file name reads as in the shell: classes, a "]" first, and a range JavaScript refuses', () => {
  all(['[[:alpha:]]uard', '[[:lower:][:digit:]]uard', '[]g]uard', '[^]x]uard', '[z-ag]uard', '[!x]uard', '[a-h]uard', '[^x]uard'].map((s) => `rm .claude/hooks/${s}-bash.mjs`), 'pass/deny');
  all(['[!g]uard', '[^g]uard', '[a-c]uard', '[]uard', 'x[[:alpha:]]uard'].map((s) => `rm .claude/hooks/${s}-bash.mjs`), 'pass/pass');
});

test('a commit after a check whose failure a pipe hides is asked by day and refused overnight', () => {
  all(['npm test | tail -5; git commit -m x', 'npm test 2>&1 | tail -5 && git add a.js && git commit -m x', 'npm run build |& tee log | tail\ngit commit -m x -- a.js', '(npm test) | tail; git commit -m x', '{ npm test; npm run lint; } | tail; git commit -m x',
    'bash -c "npm test | tail" && git commit -m x', 'OUT=$(npm test | tail -5); git commit -m x', 'node tools/check.mjs | tail; git commit -m x', 'npx vitest run | grep -c fail; git commit -m x', 'cargo test | tail && git commit -m x',
    'python3 -m pytest -q | tail && git commit -m x', 'python manage.py test | tail; git commit -m x', './scripts/test.sh | tail; git commit -m x', 'node .claude/tools/isolate.mjs check | tail; git commit -m x',
    'node .claude/tools/isolate.mjs run -- npm test | tail; git commit -m x', 'docker compose run app npm test | tail; git commit -m x', 'make | tail; git commit -m x', 'set -o pipefail; npm test | tail; git commit -m x',
    'set -o pipefail; set +o pipefail; npm test | tail && git commit -m x', 'npm test | tail || exit 1; git commit -m x', 'set -e; npm test | tail; git commit -m x'], 'ask/deny');
  assert.equal(both('node run.mjs --all | tail; git commit -m x', { cfg: { commands: { test: 'node run.mjs' } } }), 'ask/deny', "the project's own check command");
  const why = findings('npm test | tail; git commit -m x', false)[0].ask;
  assert.match(why, /also runs when "npm test" failed/); assert.match(why, /set -o pipefail; npm test \| tail -20 && git add <file> && git commit/);
  assert.match(findings('npm test | Select-Object -Last 5; git commit -m x', false, { powershell: true })[0].ask, /if \(\$LASTEXITCODE -eq 0\)/);
});

test('the form the message asks for passes, and so does a pipe that hides no check', () => {
  all(['set -o pipefail; npm test | tail -20 && git add a.js && git commit -m x', 'set -euo pipefail; npm test | tail -5; git commit -m x', 'setopt pipefail; npm test | tail && git commit -m x', 'set -o pipefail; npm test | tail || exit 1; git commit -m x',
    'bash -eo pipefail -c "npm test | tail; git commit -m x"', '(set -o pipefail; npm test | tail) && git commit -m x', 'npm test | grep -q passed && git commit -m x', 'npm test | tail; [ ${PIPESTATUS[0]} -eq 0 ] && git commit -m x',
    'npm test && git commit -m x', 'git status | head; git commit -m x', 'git diff | tail; ls test | wc -l; git commit -m x', 'npm install test-lib | tail; git commit -m x', 'npm ci | tail; git commit -m x', 'cat test.log | tail; git commit -m x',
    'npx eslint --version | head; git commit -m x', 'git commit -m x && npm test | tail', 'echo "npm test | tail; git commit"', 'git log | head && git commit -m "npm test | tail; git commit"'], 'pass/pass');
  assert.deepEqual(findings('npm test | Select-Object -Last 5; if ($LASTEXITCODE -eq 0) { git commit -m x }', false, { powershell: true }), []);
});

test('the operator after a closing bracket counts: a merge after "( … );" runs also when the bracket failed', () => {
  all(['(npm test); git merge feat', '(cd a && npm test) || git merge feat'], 'deny/deny');
  all(['(npm test) && git merge feat', '(git log | head); git merge feat'], 'pass/pass');
});

test('--entrypoint: the words after the image are judged as that program\'s, and as the command an entry script runs', () => {
  all(['docker run --rm --entrypoint docker-entrypoint.sh node:22 npm publish', 'docker run --rm --entrypoint docker-entrypoint.sh node:22 npx vercel --prod', 'docker run --rm --entrypoint /entrypoint.sh img vercel --prod',
    'docker compose run --entrypoint docker-entrypoint.sh web npm publish', 'docker run --rm --entrypoint tini img npm publish', 'docker run --rm --entrypoint tini img -- npx vercel --prod',
    'docker run --rm --entrypoint xvfb-run img npm publish', 'docker run --entrypoint sh node:22 -c "cd a && vercel --prod"', 'docker run --entrypoint=vercel node:22 --prod',
    'docker run --rm --entrypoint tini img -g -- npx vercel --prod'], 'ask/deny');
  all(['docker run --rm --entrypoint docker-entrypoint.sh node:22 git push --force origin main'], 'deny/deny');
  all(['docker run --rm --entrypoint "" img npm test', 'docker run --rm --entrypoint sh img -c "npm test"', `docker run --rm --entrypoint sh alpine -c 'ls -la; cat /etc/os-release'`,
    `docker run --rm --entrypoint psql pg -c 'select 1; select push from t'`], 'pass/pass');
  all([`docker run --rm --entrypoint python img -c 'print(1); a.publish()'`], 'pass/deny');
});

test('bash\'s long options with one dash: the "o" in -login takes no word', () => {
  all(['bash -login -c "vercel --prod"', 'bash -posix -c "vercel --prod"', 'bash -noprofile -c "vercel --prod"', 'bash -norc -login -c "vercel --prod"', 'bash -lc "vercel --prod"', 'bash -eo pipefail -c "vercel --prod"'], 'ask/deny');
  all(['bash -login up.sh', 'bash -posix up.sh'], 'pass/deny');
});

test('with pipefail on, a commit passes when it waits for the pipe, in every form that does', () => {
  all(['set -o pipefail; if npm test | tail; then git commit -m x; fi', 'set -o pipefail; if npm test | tail; then git add a; git commit -m x; else exit 1; fi', 'set -o pipefail; if ! npm test | tail; then exit 1; fi; git commit -m x',
    'set -o pipefail; npm test | tail; [ $? -eq 0 ] && git commit -m x', 'set -o pipefail; npm test | tail; s=$?; [ $s -eq 0 ] && git commit -m x',
    'set -o pipefail; npm test | tail; if [ $? -ne 0 ]; then exit 1; fi; git commit -m x', 'set -o pipefail; npm test | tail; test $? -eq 0 || exit 1; git commit -m x',
    'set -o pipefail; npm test | tail && { git add a; git commit -m x; }', 'set -o pipefail; npm test | tail && (git add a; git commit -m x)', 'set -o pipefail; (npm test | tail) && git commit -m x',
    'set -o pipefail; { npm test | tail; } && git commit -m x', 'set -o pipefail; cd app && npm test | tail && cd .. && git commit -m x', 'set -o pipefail; npm test | tail && npm run lint | tail && git commit -m x',
    'set -o pipefail; npm test | tail || { echo failed; exit 1; }; git commit -m x', 'set -o pipefail; (npm test | tail || exit 1) && git commit -m x', 'set -o pipefail; { npm test | tail || exit 1; }; git commit -m x',
    `bash -c 'set -o pipefail; npm test | tail && git commit -m x'`, `bash -o pipefail -c 'npm test | tail' && git commit -m x`, `bash -o pipefail -c 'npm test | tail && git commit -m x'`,
    'set -Eeuo pipefail; npm test | tail; git commit -m x', 'set -e -o pipefail; npm test | tail; git commit -m x', 'set -o errexit -o pipefail; npm test | tail; git commit -m x'], 'pass/pass');
  all(['set -o pipefail; npm test | tail; echo "exit $?"; git commit -m x', 'set -o pipefail; (npm test | tail; echo done) && git commit -m x', 'set -o pipefail; { npm test | tail; echo done; } && git commit -m x',
    'set -o pipefail; npm test | tail; npm run lint | tail && git commit -m x', 'set -o pipefail; npm test | tail || echo failed; git commit -m x', 'set -o pipefail; (npm test | tail || exit 1); git commit -m x',
    `bash -o pipefail -c 'npm test | tail'; git commit -m x`, 'set -eo pipefail; npm test | tail && echo ok; git commit -m x', '(set -o pipefail; ls | cat); npm test | tail && git commit -m x',
    'if npm test | tail; then git commit -m x; fi'], 'ask/deny');
});

test('what counts as a check: not setting up, listing or formatting, and also inside a loop, an if or a "( … )"', () => {
  all(['ruff format . | tail; git commit -m x', 'npx biome format --write src | tail; git commit -m x', 'npx playwright install chromium | tail; npm test && git commit -m x', 'npx tsc --init | tail; git commit -m x',
    'npx tsc --showConfig | tail; git commit -m x', 'npx vitest list | tail; git commit -m x', 'xcodebuild -list | tail; git commit -m x', 'cargo add test-utils | tail; git commit -m x',
    `node .claude/tools/verify-plan.mjs '{}' | tail; git commit -m x`, 'npm test | tail; git commit --dry-run', `node -p "require('./package.json').scripts.build" | cat; git commit -m x`,
    'python3 -u -c "import x.build" | cat; git commit -m x', 'npx eslint --print-config a.js | head; git commit -m x', 'make -n | head; git commit -m x', 'yarn install | tail; git commit -m x',
    '(npm test && echo done); ls | tail; git commit -m x', 'for f in a b; do ls $f | head; done; npm test && git commit -m x', 'rails generate test_unit:model x | tail; git commit -m x',
    'npx prettier --write . | tail; git commit -m x', 'npx tsc -v | head; git commit -m x', 'npx jest --clearCache | tail; git commit -m x', 'npx cypress open | tail; git commit -m x'], 'pass/pass');
  all(['ruff format --check . | tail; git commit -m x', 'ruff check . | tail; git commit -m x', 'npx playwright test | tail; git commit -m x', 'yarn build | tail; git commit -m x', 'yarn check | tail; git commit -m x',
    'yarn workspace web build | tail; git commit -m x', 'for d in a b; do npm test -w $d; done | tail; git commit -m x', 'while read d; do npm test -w $d; done | tail; git commit -m x',
    'if true; then npm test; fi | tail; git commit -m x', '(npm test; echo done) | tail; git commit -m x', '(cd app; (npm test; npm run lint) | tail; ls); git commit -m x', 'rails test | tail; git commit -m x',
    'bin/rails test | tail; git commit -m x', 'npx prettier --check . | tail; git commit -m x', 'mvn clean verify | tail; git commit -m x', 'make -C app test | tail; git commit -m x', 'gradle app:test | tail; git commit -m x',
    'npx nx run app:test | tail; git commit -m x', 'npx turbo run build | tail; git commit -m x', 'bundle exec rspec | tail; git commit -m x'], 'ask/deny');
});

test('a loop reports only its last round, a flag kept after "||" counts, and a very long line is asked at once', () => {
  all(['set -o pipefail; for p in a b; do npm test -w $p | tail -5; done && git commit -m x', 'set -o pipefail; for p in a b; do npm test -w $p | tail -5; done; [ $? -eq 0 ] && git commit -m x', 'set -eo pipefail; for p in a b; do npm test -w $p | tail; done && git commit -m x',
    'set -o pipefail; ls | while read p; do npm test -w $p | tail; done && git commit -m x', 'set -o pipefail; until npm test | tail; do n=$((n+1)); [ $n -gt 3 ] && break; done; git commit -m x', 'set -o pipefail; npm test | tail || fail=1; git commit -m x'], 'ask/deny');
  all(['set -o pipefail; for p in a b; do npm test -w $p | tail -5 || exit 1; done && git commit -m x', 'set -eo pipefail; for p in a b; do npm test -w $p | tail; done; git commit -m x', 'set -o pipefail; for p in a b; do npm test -w $p | tail && git commit -m $p; done',
    'set -o pipefail; fail=0; npm run lint | tail -5 || fail=1; npm test | tail -5 || fail=1; [ $fail -eq 0 ] && git commit -m x', 'set -o pipefail; npm test | tail; rc=$?; (( rc == 0 )) && git commit -m x', 'set -o pipefail; npm test | tail; export s=$?; [ $s -eq 0 ] && git commit -m x',
    'set -o pipefail; npm test | tail; s=$?; case $s in 0) git commit -m x;; esac'], 'pass/pass');
  const from = Date.now(); assert.equal(both('set -o pipefail; ' + '{ '.repeat(50) + 'npm test | tail && git commit -m x; '.repeat(450) + '}; '.repeat(50)), 'ask/deny'); assert.ok(Date.now() - from < 5000);
});

test('a file name of thousands of "[" is read at once', () => {
  for (const s of ['[:', '[a', '[!']) { const from = Date.now(); both(`rm ${s.repeat(5000)}`); assert.ok(Date.now() - from < 2000, s); }
});

test('whose shell a setting, an exit and "$?" belong to; "clean test" is a test', () => {
  all(['set -o pipefail; npm test | tail || (echo fail; exit 1); git commit -m x', `bash -euo pipefail -c 'npm test | tail' ; git commit -m x`, '(set -eo pipefail; npm test | tail); git commit -m x',
    `set -o pipefail; bash -c 'npm test | tail' && git commit -m x`, 'set -Eo pipefail; npm test | tail; git commit -m x', 'set -eo pipefail; set +e; npm test | tail; git commit -m x',
    'set -eo pipefail; set +e; npm test | tail; set -e; [ $? -eq 0 ] && git commit -m x', './gradlew clean test | tail; git commit -m x', 'gradle clean build | tail; git commit -m x', 'make clean test | tail; git commit -m x',
    'xcodebuild clean test | tail; git commit -m x', 'mvn -q clean install | tail; git commit -m x', 's=$?; set -o pipefail; npm test | tail; git commit -m x', 'set -o pipefail; npm test | tail; s=$?; echo $s; git commit -m x',
    'set -o pipefail; npm test | tail; git commit -m "exit code s=$?"', 'npx eslint config | tail; git commit -m x', 'npx tsc -p config | tail; git commit -m x'], 'ask/deny');
  all(['set -o pipefail; npm test | tail || (echo fail; exit 1) && git commit -m x', `bash -euo pipefail -c 'npm test | tail' && git commit -m x`, '(set -eo pipefail; npm test | tail) && git commit -m x',
    'set -e; (set -o pipefail; npm test | tail); git commit -m x', 'set -eo pipefail; (npm test | tail); git commit -m x', `set -o pipefail; eval 'npm test | tail' && git commit -m x`, 'make clean | tail; git commit -m x',
    'gradle clean | tail; git commit -m x', 'set -o pipefail; npm test | tail; s=$?; if [ $s -ne 0 ]; then exit $s; fi; git commit -m x', 'set -o pipefail; until npm test | tail; do sleep 1; done; git commit -m x'], 'pass/pass');
  all(['set -o pipefail; npm test | tail; (( $? == 0 )) && git commit -m x'], 'pass/deny');
});

// Random small scripts are run by bash with a stand-in npm (told to, it fails the first time it runs) and git: the guard must ask exactly
// when the commit also happens after a failed check. The seed is fixed; a longer run: PIPED_SCRIPTS=3000 PIPED_SEED=5.
test('the guard asks about a piped check exactly when, as real bash runs it, the commit survives a failure', { skip: process.platform === 'win32' }, () => {
  const bin = path.join(TMP, 'bin'), stub = (name, text) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  fs.mkdirSync(bin); stub('npm', 'echo test; [ -e once ] || { : > once; exit ${NPM_FAIL:-0}; }'); stub('git', 'case "$1" in commit) echo COMMITTED >&2;; esac');
  let s = Number(process.env.PIPED_SEED || 11);
  const rnd = (n) => { s = (s + 0x6D2B79F5) | 0; let x = Math.imul(s ^ (s >>> 15), 1 | s); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) % n; };
  const of = (...list) => () => list[rnd(list.length)];
  const pipe = of('npm test | tail', '(npm test | tail)', '{ npm test | tail; }', '{ npm test; } | tail', '(cd . && npm test) | tail', "bash -c 'npm test | tail'", "bash -o pipefail -c 'npm test | tail'", "bash -eo pipefail -c 'npm test | tail; echo ok'",
    '(set -o pipefail; npm test | tail)', '(npm test | tail; echo done)', '(npm test | tail || exit 1)', '{ npm test | tail || exit 1; }', 'if npm test | tail; then echo ok; else exit 1; fi', 'for i in 1 2; do npm test | tail; done', 'for i in 1 2; do npm test | tail || exit 1; done', "eval 'npm test | tail'");
  const pre = of('', 'set -o pipefail; ', 'set -o pipefail; ', 'set -eo pipefail; ', 'set -e; ', 'set -Eo pipefail; ', 'set -eo pipefail; set +e; ', '(set -o pipefail); ', 's=$?; ');
  const mid = of('; ', ' && ', ' || exit 1; ', ' || (echo no; exit 1); ', ' || (exit 1) && ', ' || { echo no; exit 1; }; ', ' || echo no; ', ' && echo ok; ', '; echo ok; ', '; [ $? -eq 0 ] && ', '; s=$?; [ $s -eq 0 ] && ', '; s=$?; echo $s; ', '; s=$?; if [ $s -ne 0 ]; then exit 1; fi; ', '; if [ $? -ne 0 ]; then exit 1; fi; ', ' || bad=1; [ $bad -eq 0 ] && ', '; rc=$?; (( rc == 0 )) && ');
  const commit = of('git commit -m x', 'git add a && git commit -m x', '{ git add a; git commit -m x; }', '(git add a; git commit -m x)', "bash -c 'git commit -m x'");
  const forms = [() => `${pre()}if ${pipe()}; then ${commit()}; fi`, () => `${pre()}if ! ${pipe()}; then exit 1; fi; ${commit()}`, () => `(${pre()}${pipe()}${mid()}${commit()})`, () => `${pre()}(${pipe()}${of('; ', ' && ', ' || ')()}echo x)${mid()}${commit()}`];
  const commits = (c, fail) => fs.rmSync(path.join(TMP, 'once'), { force: true }) ?? spawnSync('bash', ['-c', c], { cwd: TMP, env: { PATH: `${bin}:/usr/bin:/bin`, NPM_FAIL: fail }, encoding: 'utf8' }).stderr.includes('COMMITTED');
  let judged = 0;
  for (let n = Number(process.env.PIPED_SCRIPTS || 250); n > 0; n--) {
    const c = rnd(2) ? forms[rnd(4)]() : pre() + pipe() + mid() + commit();
    if (!commits(c, '0')) continue; // a script that never commits says nothing
    judged++; assert.equal(findings(c, false).length > 0, commits(c, '1'), c);
  }
  assert.ok(judged > 50, `only ${judged} scripts commit`);
});
