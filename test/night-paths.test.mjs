import './home.mjs';
// Paths in a journal line (src/registry/night.mjs nightJournal): the project's folder and the home folder are shortened
// by one rule, for readability only. The journal and the saved report stay in the git-ignored .claude/.state/, so this
// is not a privacy promise; the table pins what the rule does and what it leaves whole. Offline; fixtures in os.tmpdir().
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TOOL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin', 'templates', 'claude', 'tools', 'registry.mjs');
const { nightJournal } = await import(pathToFileURL(TOOL).href);
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-night-paths-')));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const now = () => Math.floor(Date.now() / 1000);
const state = (root, ...f) => path.join(root, '.claude', '.state', ...f);
// a folder with a launch on record, which is all the journal needs
function project() {
  const root = fs.mkdtempSync(path.join(TMP, 'p-'));
  fs.mkdirSync(state(root), { recursive: true });
  fs.writeFileSync(state(root, 'overnight-limits.json'), JSON.stringify({ launchCap: 1, stopEpoch: now() + 600, startEpoch: now() - 5 }));
  return root;
}
const launch = (root) => JSON.parse(fs.readFileSync(state(root, 'overnight-limits.json'), 'utf8')).startEpoch;
const journalOf = (root, start) => fs.readFileSync(state(root, 'night', `${start}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

test('paths in a journal line: one rule, by table', () => {
  // A stand-in project whose real path differs from the spelling the journal is given (as /private/tmp/p and /tmp/p).
  const made = project();
  const start = launch(made);
  const R = path.join(TMP, 'deep', 'proj'), L = path.join(TMP, 'lnk-proj'), H = os.homedir();
  fs.mkdirSync(path.dirname(R), { recursive: true }); fs.renameSync(made, R); fs.symlinkSync(R, L);
  const table = [
    // shortened: the project
    [`cat ${R}/a.js`, 'cat a.js'], [`cat ${L}/src/a.js ${R}/b/c.js`, 'cat src/a.js b/c.js'], [`ls ${R}/.git`, 'ls .git'],
    [`ls ${R}`, 'ls <project>'], [`ls "${R}/"`, 'ls "<project>/"'], [`cd ${R}/;ls`, 'cd <project>/;ls'], [`cd ${L}/ && ls`, 'cd <project>/ && ls'],
    [`an edit outside ${R}.`, 'an edit outside <project>.'], [`refused: "${R}." is`, 'refused: "<project>." is'], [`(${R})`, '(<project>)'],
    // shortened: after any sign that is not part of a path name
    [`curl -d @${R}/x.json`, 'curl -d @x.json'], [`cc -I${R}/inc -o${R}/out`, 'cc -Iinc -oout'], [`node file://${R}/x.mjs`, 'node file://x.mjs'],
    [`X=${R}/a --out=${R}/b a:${R}/c !${R}/d *${R}/e +${R}/f`, 'X=a --out=b a:c !d *e +f'], [`'${R}/q' \`${R}/r\``, "'q' `r`"],
    // shortened: the home folder, its slash kept
    [`cat ${H}/.npmrc`, 'cat ~/.npmrc'], [`ls ${H}`, 'ls ~'], [`@${H}/x.json -I${H}/inc file://${H}/y`, '@~/x.json -I~/inc file://~/y'], [`See ${H}.`, 'See ~.'], [`cd ${H}/;ls`, 'cd ~/;ls'],
    // left whole: a sibling folder, and the same path inside another path
    [`ls ${R}-backup/a.txt`, null], [`ls ${R}.old`, null], [`ls ${R}.git/config`, null], [`ls ${R}2/x`, null], [`ls ${R}_x`, null], [`ls ${H}-old/x ${H}.bak`, null],
    [`cat /backup${R}/x.js`, null], [`cat /Volumes/Disk${H}/notes.txt`, null], [`cat x${L}/a`, null], [`cat ~${H}/b`, null], [`cat .${R}/c`, null], [`cat -${R}/d`, null], [`cat --I${R}/d`, null],
  ];
  for (const [what, want] of table) {
    assert.equal(nightJournal(L, { k: 'guard', tool: 'Bash', what, why: `${what} is refused` }), true, what);
    const l = journalOf(R, start).at(-1);
    assert.equal(l.what, want ?? what, what); assert.equal(l.why, `${want ?? what} is refused`, what);
  }
  // every example of the review's message, with stand-in folders
  const P = fs.realpathSync(fs.mkdtempSync(path.join(TMP, 'm-')));
  const fake = path.join(P, 'proj'); fs.mkdirSync(path.join(fake, '.claude', '.state'), { recursive: true });
  fs.writeFileSync(path.join(fake, '.claude', '.state', 'overnight-limits.json'), JSON.stringify({ launchCap: 1, stopEpoch: now() + 600, startEpoch: now() - 5 }));
  const say = (what) => { nightJournal(fake, { k: 'guard', tool: 'Bash', what }); return fs.readFileSync(path.join(fake, '.claude', '.state', 'night', fs.readdirSync(path.join(fake, '.claude', '.state', 'night'))[0]), 'utf8').trim().split('\n').map((x) => JSON.parse(x)).at(-1).what; };
  assert.equal(say(`@${fake}/x.json -I${fake}/inc -o${fake}/out file://${fake}/x.mjs !${fake}/a *${fake}/b +${fake}/c`), '@x.json -Iinc -oout file://x.mjs !a *b +c');
  assert.equal(say(`cd ${fake}/;ls`), 'cd <project>/;ls'); assert.equal(say(`outside ${fake}.`), 'outside <project>.');
  assert.equal(say(`cat ${fake}/b/a.js /backup${fake}/b/x.js`), `cat b/a.js /backup${fake}/b/x.js`);
  assert.equal(say(`ls ${fake}-backup`), `ls ${fake}-backup`);
});

test('key-shaped strings are masked whatever the path rule does', () => {
  const root = project();
  const start = launch(root);
  nightJournal(root, { k: 'denied', tool: 'Bash', what: `curl -H "Authorization: Bearer abcdef0123456789" ${root}/x -d token=s3cretvalue`, why: 'r' });
  assert.equal(journalOf(root, start).at(-1).what, 'curl -H "Authorization: Bearer <hidden>" x -d token=<hidden>');
});
