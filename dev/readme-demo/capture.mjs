#!/usr/bin/env node
// Captures what the demo GIF shows: runs the scripted sessions of night-script.mjs in throwaway projects built by the
// whole-night test's fixture (test/night/project.mjs: the kit installed by plugin/install.mjs, the real hooks, the
// real registry.mjs and overnight.sh, a fake `claude`), and writes every answer to captured.json.
// Changed after capture, and nothing else: the temporary project folder is shown as ~/dev/my-site, and the finished
// night is set earlier with the test suite's shiftNight(), so that its launch reads 05:35 and its stop time 06:00 has
// passed (the night itself takes seconds, and its stop time is otherwise hours ahead).
// Usage: node dev/readme-demo/capture.mjs     (macOS or Linux; takes about a minute)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, daySession, makeProject, runNight, shiftNight, launchOf } from '../../test/night/project.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = '../../../dev/readme-demo/night-script.mjs'; // from test/night/scenarios/
const SHOWN = '~/dev/my-site';
const MINE = 'app/contact/page.tsx', THEIRS = 'app/pricing/page.tsx';
const TASKS = [{ id: 'T-1', title: 'Pricing page', file: 'app/pricing/page.tsx' }, { id: 'T-2', title: 'Contact form', file: 'app/contact/form.tsx' }, { id: 'T-3', title: 'Footer links', file: 'app/footer.tsx' }];

const strip = (s) => String(s ?? '').replace(/\x1b\[[0-9;]*m/g, '');
const show = (fx, s) => strip(s).split(fx.project).join(SHOWN).split(fx.dir).join('~/dev');
const call = (fx, r) => ({ blocked: !!r.blocked, code: r.code ?? null, text: show(fx, r.blocked ? r.reason : [r.stdout, r.stderr].filter(Boolean).join('\n')).trimEnd() });

try {
  // ---- scene 1: a day session beside another session's unfinished edit
  const dayFx = makeProject();
  fs.mkdirSync(path.join(dayFx.project, path.dirname(THEIRS)), { recursive: true });
  fs.writeFileSync(path.join(dayFx.project, THEIRS), 'export default function Pricing() {\n  // TODO prices\n}\n');
  const day = daySession(dayFx, SCRIPT, { exportName: 'day', vars: { mine: MINE }, prompt: 'commit everything' });
  if (day.code !== 0 || !day.done || day.done.error) throw new Error(`day session failed: ${day.output} ${day.done?.error || ''}`);
  const d = day.done.facts;
  if (!d.addAll.blocked) throw new Error('the guard did not block git add -A');

  // ---- scenes 2 and 3: a night, then the next morning's session
  const fx = makeProject({ tasks: TASKS });
  // shown times: launched 05:35, stop time 06:00, on the latest morning whose 06:00 has passed
  const now = new Date();
  const stop = new Date(now); stop.setHours(6, 0, 30, 0); // 30 s of slack: the launcher takes a few seconds to record its start
  if (stop > now) stop.setDate(stop.getDate() - 1);
  const launch = new Date(stop - 25 * 60 * 1000 - 30 * 1000);
  const night = await runNight(fx, SCRIPT, { exportName: 'night', stopInSecs: Math.floor((stop - launch) / 1000) });
  const n = night.facts;
  if (!n.deploy.blocked) throw new Error('the guard did not refuse the deploy overnight');
  shiftNight(fx, launchOf(fx).startEpoch - Math.floor(launch / 1000));
  const morning = daySession(fx, SCRIPT, { exportName: 'morning', prompt: 'good morning' });
  if (morning.code !== 0 || !morning.done || morning.done.error) throw new Error(`morning session failed: ${morning.output}`);
  const m = morning.done.facts;

  const out = {
    project: SHOWN,
    day: { prompt: 'commit everything', mine: MINE, theirs: THEIRS, status: call(dayFx, d.status), addAll: call(dayFx, d.addAll), addMine: call(dayFx, d.addMine), commit: call(dayFx, d.commit) },
    night: { deploy: call(fx, n.deploy), queued: call(fx, n.queued) },
    morning: { sessionStart: show(fx, m.sessionStart).trimEnd(), report: call(fx, m.report) },
  };
  const text = JSON.stringify(out, null, 2) + '\n';
  // nothing of this machine may be in a public picture
  const user = os.userInfo().username, host = os.hostname().split('.')[0];
  for (const [what, v] of [['the home folder', os.homedir()], ['the temp folder', fs.realpathSync(os.tmpdir())], ['/private/', '/private/'], ['/var/folders', '/var/folders'], ['the user name', user], ['the machine name', host]]) {
    if (v && text.toLowerCase().includes(v.toLowerCase())) throw new Error(`captured text holds ${what}; nothing written`);
  }
  fs.writeFileSync(path.join(HERE, 'captured.json'), text);
  console.log(`OK captured.json (${text.length} characters)`);
} finally { cleanup(); }
