// The README demo: three scenes of terminal text. The prompts, the commands and the captions are written here; every
// answer (rows of kind "out" and "refused") is read from ../captured.json, which capture.mjs wrote from real runs.
import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import cap from '../captured.json';
import { C, Dial } from './Dial.jsx';

export const FPS = 10, WIDTH = 840, HEIGHT = 520;
const MONO = 'Menlo, "SF Mono", monospace';
const SANS = '-apple-system, "Helvetica Neue", Arial, sans-serif';

const lines = (text) => text.split('\n');
// Rows for the lines of `text` that start with one of `starts`, in order; every stretch left out becomes a ⋮ row.
function excerpt(at, text, starts) {
  const rows = []; let skipped = false;
  for (const l of lines(text)) {
    if (starts.some((s) => l.startsWith(s))) { if (skipped) rows.push([at, 'skip', '']); rows.push([at, 'out', l]); skipped = false; } else skipped = true;
  }
  if (skipped) rows.push([at, 'skip', '']);
  if (rows.filter((r) => r[1] === 'out').length !== starts.length) throw new Error(`captured.json: not every line of ${JSON.stringify(starts)} was found; run capture.mjs and check the scene`);
  return rows;
}
// a long answer cut at the end of a sentence; the cut is marked
const upTo = (text, end) => { const i = text.indexOf(end); if (i < 0) throw new Error(`captured.json: "${end}" not found`); return text.slice(0, i + end.length) + (i + end.length < text.length ? ' …' : ''); };

const { day, night, morning } = cap;
const MINT = 'node .claude/tools/registry.mjs mint A --title "Deploy to production with vercel --prod: waits for the user, refused overnight"';

// rows: [seconds into the scene, kind, text]. dial: [seconds, angle, stopped].
const SCENES = [
  { secs: 4.8, caption: 'By day', note: `${day.theirs} is another session's unfinished work`,
    rows: [
      [0.0, 'prompt', day.prompt],
      [0.5, 'run', 'git status --short --untracked-files=all'],
      [0.8, 'out', day.status.text],
      [1.2, 'run', 'git add -A'],
      [1.5, 'refused', day.addAll.text],
      [3.4, 'run', `git add -- ${day.mine}`],
      [3.7, 'run', 'git commit -q -m "Contact page" && git status --short --untracked-files=all'],
      [4.0, 'out', day.commit.text],
    ],
    dial: [[0, 0, false], [0.5, 24, false], [0.8, 48, false], [1.2, 60, false], [1.5, 66, true], [3.4, 78, false], [3.7, 108, false], [4.0, 144, false]] },
  { secs: 4.4, caption: 'Overnight', note: 'Nobody is there to approve a production deploy',
    rows: [
      [0.0, 'run', 'vercel --prod'],
      [0.3, 'refused', upTo(night.deploy.text, 'then carry on with other work.')],
      [3.2, 'run', MINT],
      [3.5, 'out', night.queued.text],
    ],
    dial: [[0, 48, false], [0.3, 66, true], [3.2, 78, false], [3.5, 108, false]] },
  { secs: 3.2, caption: 'Next morning', note: 'What the next session is shown when it starts',
    rows: excerpt(0, morning.sessionStart, ['Where: ', 'The last night ', 'Full report: ']),
    dial: [[0, 0, false], [1.6, 6, false]] },
  { secs: 4.4, caption: 'Next morning', note: 'The night\'s report',
    rows: [
      [0.0, 'run', 'node .claude/tools/registry.mjs night'],
      [0.3, 'out', morning.report.text],
    ],
    dial: [[0, 6, false], [0.3, 12, false], [2.4, 18, false]] },
];

const starts = SCENES.reduce((a, s) => [...a, a[a.length - 1] + Math.round(s.secs * FPS)], [0]);
export const totalFrames = starts[starts.length - 1];

const ROW = {
  prompt: { color: C.k, mark: '>', markColor: C.m },
  run: { color: C.k, mark: '$', markColor: C.m },
  out: { color: C.m, mark: '', markColor: C.m },
  refused: { color: C.r, mark: '✕', markColor: C.r },
  skip: { color: C.l, mark: '', markColor: C.l },
};

function Row({ kind, text, size }) {
  const s = ROW[kind];
  return (
    <div style={{ display: 'flex', marginTop: kind === 'run' || kind === 'prompt' ? 10 : 3 }}>
      <div style={{ width: 22, flex: 'none', color: s.markColor }}>{s.mark}</div>
      <div style={{ color: s.color, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', borderLeft: kind === 'refused' ? `3px solid ${C.r}` : 'none', paddingLeft: kind === 'refused' ? 10 : 0, fontSize: size }}>
        {kind === 'skip' ? '⋮' : text}
      </div>
    </div>
  );
}

export function Demo() {
  const frame = useCurrentFrame();
  const i = Math.max(0, starts.findIndex((s, n) => frame >= s && frame < starts[n + 1]));
  const scene = SCENES[i];
  const t = (frame - starts[i]) / FPS;
  const hand = [...scene.dial].reverse().find(([at]) => t >= at) || scene.dial[0];
  return (
    <AbsoluteFill style={{ background: C.bg, fontFamily: MONO, fontSize: 15, lineHeight: '21px' }}>
      <div style={{ height: 76, display: 'flex', alignItems: 'center', padding: '0 24px', borderBottom: `1px solid ${C.l}`, fontFamily: SANS }}>
        <Dial size={56} angle={hand[1]} stopped={hand[2]} />
        <div style={{ marginLeft: 16 }}>
          <div style={{ color: C.k, fontSize: 21, fontWeight: 700 }}>{scene.caption}</div>
          <div style={{ color: C.m, fontSize: 15, marginTop: 2 }}>{scene.note}</div>
        </div>
        <div style={{ marginLeft: 'auto', textAlign: 'right' }}>
          <div style={{ color: C.k, fontSize: 15, fontWeight: 700, letterSpacing: 0.5 }}>Clockwork</div>
          <div style={{ color: C.m, fontFamily: MONO, fontSize: 13, marginTop: 3 }}>{cap.project}</div>
        </div>
      </div>
      <div style={{ padding: '8px 24px 0 20px' }}>
        {scene.rows.filter(([at]) => t >= at).map(([, kind, text], n) => <Row key={n} kind={kind} text={text} size={scene.size || 15} />)}
      </div>
    </AbsoluteFill>
  );
}
