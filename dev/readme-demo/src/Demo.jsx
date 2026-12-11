// The README demo: an illustration of the flow, drawn here, not a recording. The project and its content are made
// up. The list names, ID prefixes (T, C, Q, A) and status markers are the kit's own: plugin/templates/registries/
// and plugin/templates/claude/rules/registries.md.
import React from 'react';
import { AbsoluteFill, Easing, interpolate, useCurrentFrame } from 'remotion';
import { C, Dial } from './Dial.jsx';

export const FPS = 15, WIDTH = 840, HEIGHT = 520;
export const totalFrames = 14 * FPS;
const SANS = '-apple-system, "SF Pro Text", "Helvetica Neue", Arial, sans-serif';
const OPEN = '⬜ OPEN', BUILT = '🔧 BUILT', VERIFYING = '🔎 VERIFYING', VERIFIED = '✅ VERIFIED', PARKED = '⏸️ PARKED';

// 0 → 1 between two moments (seconds), eased
const useT = () => useCurrentFrame() / FPS;
const ease = (t, from, to) => interpolate(t, [from, to], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.inOut(Easing.cubic) });
const mix = (a, b, p) => a + (b - a) * p;
const latest = (t, steps) => [...steps].reverse().find(([at]) => t >= at)?.[1];

// ---- where things are (px)
const A = { x: 20, w: 250 }, B = { x: 286, w: 534 }, TOP = 44, HALF = 261, ROW = 38, HEAD = 36;
const P = {
  tasks: { x: B.x, y: TOP, w: B.w, h: HEAD + 3 * ROW + 8, name: 'TASKS', sub: 'what gets built' },
  facts: { x: B.x, y: 214, w: HALF, h: HEAD + ROW + 8, name: 'FACTS', sub: 'dates and scope' },
  client: { x: B.x + HALF + 12, y: 214, w: HALF, h: HEAD + ROW + 8, name: 'CLIENT', sub: 'asks and decisions' },
  queue: { x: B.x, y: 308, w: HALF, h: HEAD + ROW + 8, name: 'APPROVAL-QUEUE', sub: 'for sign-off' },
  asks: { x: B.x + HALF + 12, y: 308, w: HALF, h: HEAD + ROW + 8, name: 'OPEN-ASKS', sub: 'waits for you' },
};
const rowAt = (p, i = 0) => ({ x: p.x + 14, y: p.y + HEAD + i * ROW, w: p.w - 28 });
const KICK = { x: A.x, y: TOP, w: A.w, h: 264, first: 96, step: 31 };
const lineAt = (i) => ({ x: KICK.x + 16, y: KICK.y + KICK.first + i * KICK.step, w: KICK.w - 32 });

// ---- the story: what lands, and the row each line becomes. `at` = when its card starts to fly (s).
const ITEMS = [
  { line: 'New pricing page', at: 3.0, to: rowAt(P.tasks, 0), id: 'T-1', text: 'Pricing page', note: 'closes when prices match the brief',
    status: [[0, OPEN], [6.9, BUILT], [7.9, VERIFYING], [8.4, VERIFIED]] },
  { line: 'Migrate 240 blog posts', at: 3.3, to: rowAt(P.tasks, 1), id: 'T-2', text: 'Blog migration', note: 'closes when 240 posts open',
    status: [[0, OPEN], [10.3, PARKED]] },
  { line: 'Cookie banner, legal signs off', at: 3.6, to: rowAt(P.tasks, 2), id: 'T-3', text: 'Cookie banner', note: 'closes when the banner shows',
    status: [[0, OPEN], [6.5, BUILT], [7.2, VERIFYING], [7.9, VERIFIED]] },
  { line: 'Live by 1 March', at: 3.9, to: rowAt(P.facts), id: '', text: 'Launch date', right: '1 March' },
  { line: 'Hosting budget?', at: 4.2, to: rowAt(P.client), id: 'C-1', text: 'Hosting budget?', status: [[0, OPEN]] },
];
// rows that come later, from a task's row or a session's lane
const LATER = [
  { at: 8.1, from: rowAt(P.tasks, 2), to: rowAt(P.queue), id: 'Q-1', text: 'Legal: banner text', status: [[0, OPEN]] },
  { at: 9.1, from: { x: A.x + 14, y: TOP + HEAD + 4, w: A.w - 28 }, to: rowAt(P.asks), id: 'A-1', text: 'Production deploy', status: [[0, OPEN]] },
];
const FLY = 0.7;
const CAPTIONS = [[0, 'A kickoff lands: a brief and a meeting transcript.'], [2.2, 'Every item goes to its own list.'],
  [5.2, 'Each session works in its own worktree. A separate verifier checks.'], [8.7, 'A production deploy waits for you.'], [11.0, 'Next morning: one summary.']];
const BADGE_AT = 9.1 + FLY, MORNING = 11.0;

const card = { background: C.paper, borderRadius: 12, boxShadow: '0 1px 2px rgba(17,18,20,.08), 0 8px 24px rgba(17,18,20,.10)' };
const Status = ({ value }) => <div style={{ marginLeft: 'auto', paddingLeft: 8, fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap', color: value === VERIFIED ? C.ok : C.m }}>{value}</div>;

function RowBody({ r, t }) {
  const status = r.status && latest(t, r.status);
  return (
    <div style={{ height: ROW, display: 'flex', alignItems: 'center', fontSize: 14.5, color: C.k, whiteSpace: 'nowrap' }}>
      {r.id && <div style={{ width: 36, flex: 'none', fontWeight: 700, color: C.m, fontSize: 13 }}>{r.id}</div>}
      <div style={{ fontWeight: 500 }}>{r.text}</div>
      {r.note && <div style={{ marginLeft: 12, fontSize: 12.5, color: C.m }}>{r.note}</div>}
      {r.right && <div style={{ marginLeft: 'auto', fontWeight: 600 }}>{r.right}</div>}
      {status && <Status value={status} />}
    </div>
  );
}

// A row in its list once its card has landed; before that, the card on its way.
function Row({ r, t, from }) {
  const p = ease(t, r.at, r.at + FLY);
  if (t < r.at) return null;
  const landed = p >= 1;
  const x = mix(from.x, r.to.x, p), y = mix(from.y - 4, r.to.y, p), w = mix(from.w, r.to.w, p);
  return (
    <div style={{ position: 'absolute', left: x, top: y, width: w, boxSizing: 'border-box', borderRadius: 8, padding: landed ? 0 : '0 10px', margin: landed ? 0 : '0 -10px',
      background: landed ? 'transparent' : C.paper, boxShadow: landed ? 'none' : '0 6px 18px rgba(17,18,20,.18)', overflow: 'hidden' }}>
      <RowBody r={r} t={t} />
    </div>
  );
}

function Panel({ p, show, children, style }) {
  return (
    <div style={{ position: 'absolute', left: p.x, top: p.y + (1 - show) * 10, width: p.w, height: p.h, opacity: show, ...card, ...style }}>
      <div style={{ height: HEAD, display: 'flex', alignItems: 'center', padding: '0 14px', gap: 8 }}>
        <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: 0.8, color: C.k }}>{p.name}</div>
        <div style={{ fontSize: 12, color: C.m }}>{p.sub}</div>
      </div>
      {children}
    </div>
  );
}

function Kickoff({ t }) {
  const p = ease(t, 2.2, 2.9), scale = mix(1.35, 1, p);
  const x = mix((WIDTH - KICK.w * 1.35) / 2, KICK.x, p), y = mix(42, KICK.y, p);
  return (
    <div style={{ position: 'absolute', left: x, top: y, width: KICK.w, height: KICK.h, transform: `scale(${scale})`, transformOrigin: '0 0', opacity: 1 - ease(t, 4.9, 5.3), ...card }}>
      <div style={{ height: 30, display: 'flex', alignItems: 'center', padding: '0 12px', gap: 6, borderBottom: `1px solid ${C.line}` }}>
        {[0, 1, 2].map((i) => <div key={i} style={{ width: 9, height: 9, borderRadius: 5, background: C.l }} />)}
        <div style={{ marginLeft: 8, fontSize: 12, fontWeight: 600, color: C.m }}>Website relaunch</div>
      </div>
      <div style={{ padding: '12px 16px 0' }}>
        <div style={{ fontSize: 17, fontWeight: 700, color: C.k }}>Kickoff</div>
        <div style={{ fontSize: 12, color: C.m, marginTop: 2 }}>brief + meeting transcript</div>
      </div>
      {ITEMS.map((it, i) => (
        <div key={i} style={{ position: 'absolute', left: 16, top: KICK.first + i * KICK.step, height: KICK.step, display: 'flex', alignItems: 'center', fontSize: 13.5, color: C.k,
          opacity: ease(t, 0.3 + i * 0.18, 0.6 + i * 0.18) * (t >= it.at ? 0.22 : 1) }}>{it.line}</div>
      ))}
    </div>
  );
}

function Sessions({ t }) {
  const show = ease(t, 5.3, 5.8);
  const p = { x: A.x, y: TOP, w: A.w, h: HEAD + 3 * 46 + 60, name: 'SESSIONS', sub: 'one worktree each' };
  const checking = t >= 7.2 && t < 8.6;
  return (
    <Panel p={p} show={show}>
      {ITEMS.slice(0, 3).map((it, i) => {
        const working = !/VERIFIED|PARKED/.test(latest(t, it.status));
        return (
          <div key={i} style={{ height: 46, display: 'flex', alignItems: 'center', padding: '0 14px', gap: 10, opacity: ease(t, 5.5 + i * 0.15, 5.9 + i * 0.15) }}>
            <Dial size={28} angle={working ? Math.floor(t * 3 + i * 7) * 12 : 0} />
            <div style={{ fontSize: 13, fontWeight: 700, color: C.m, width: 26 }}>{it.id}</div>
            <div style={{ fontSize: 14.5, fontWeight: 500, color: C.k }}>{it.text}</div>
          </div>
        );
      })}
      <div style={{ margin: '6px 14px 0', paddingTop: 10, borderTop: `1px solid ${C.line}`, display: 'flex', alignItems: 'center', gap: 10, opacity: ease(t, 7.0, 7.3) }}>
        <div style={{ width: 28, height: 28, borderRadius: 14, boxSizing: 'border-box', border: `2px solid ${checking ? C.ok : C.l}`, color: checking ? C.ok : C.l, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 15, fontWeight: 700 }}>✓</div>
        <div style={{ fontSize: 14.5, fontWeight: 500, color: C.k }}>Verifier</div>
        <div style={{ fontSize: 12.5, color: C.m }}>{checking ? (t < 7.9 ? 'checks T-3' : 'checks T-1') : 'a separate agent'}</div>
      </div>
    </Panel>
  );
}

function MenuBar({ t }) {
  const badge = t >= BADGE_AT, pop = 1 + 0.35 * (1 - ease(t, BADGE_AT, BADGE_AT + 0.4)) * (badge ? 1 : 0);
  return (
    <div style={{ position: 'absolute', left: 0, top: 0, width: WIDTH, height: 28, background: 'rgba(255,255,255,.72)', borderBottom: '1px solid rgba(17,18,20,.08)', display: 'flex', alignItems: 'center', padding: '0 16px', boxSizing: 'border-box', fontSize: 13, color: C.k, gap: 18 }}>
      <div style={{ fontWeight: 700 }}>Website relaunch</div>
      {['File', 'Edit', 'View', 'Window'].map((m) => <div key={m}>{m}</div>)}
      <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 5, padding: '2px 8px', borderRadius: 6, background: badge ? 'rgba(17,18,20,.10)' : 'transparent', transform: `scale(${pop})` }}>
        <svg width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.3" fill="none" stroke={C.k} strokeWidth="1.5" /><path d="M8 4.4V8l2.6 1.6" fill="none" stroke={C.k} strokeWidth="1.5" strokeLinecap="round" /></svg>
        {badge && <div style={{ fontWeight: 700 }}>1</div>}
      </div>
      <div>{t < MORNING ? 'Tue 12 Jan  17:40' : 'Wed 13 Jan  08:05'}</div>
    </div>
  );
}

function Morning({ t }) {
  const p = ease(t, MORNING, MORNING + 0.6);
  if (p <= 0) return null;
  const line = (label, color, items) => (
    <div style={{ display: 'flex', alignItems: 'baseline', padding: '9px 0', borderTop: `1px solid ${C.line}` }}>
      <div style={{ width: 150, flex: 'none', fontSize: 15, fontWeight: 700, color }}>{label}</div>
      <div style={{ fontSize: 15, color: C.k, lineHeight: '24px' }}>{items.map((x) => <div key={x}>{x}</div>)}</div>
    </div>
  );
  return (
    <>
      <div style={{ position: 'absolute', left: 0, top: 28, width: WIDTH, height: HEIGHT - 28, background: C.desk, opacity: 0.8 * p }} />
      <div style={{ position: 'absolute', left: 190, top: 64 + (1 - p) * 14, width: 460, opacity: p, padding: '18px 24px 10px', boxSizing: 'border-box', ...card }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, paddingBottom: 12 }}>
          <Dial size={34} />
          <div style={{ fontSize: 20, fontWeight: 700, color: C.k }}>Next morning</div>
        </div>
        {line('✅ Verified', C.ok, ['T-1 Pricing page', 'T-3 Cookie banner'])}
        {line('Waits for you', C.r, ['A-1 Production deploy', 'Q-1 Legal: banner text'])}
        {line('⏸️ Parked', C.m, ['T-2 Blog migration'])}
      </div>
    </>
  );
}

export function Demo() {
  const t = useT();
  const panels = ease(t, 2.4, 3.0);
  const caption = latest(t, CAPTIONS), since = t - [...CAPTIONS].reverse().find(([at]) => t >= at)[0];
  return (
    <AbsoluteFill style={{ background: C.desk, fontFamily: SANS }}>
      {Object.values(P).map((p) => <Panel key={p.name} p={p} show={panels} />)}
      <Sessions t={t} />
      <Kickoff t={t} />
      {ITEMS.map((it, i) => <Row key={it.line} r={it} t={t} from={lineAt(i)} />)}
      {LATER.map((r) => <Row key={r.id} r={r} t={t} from={r.from} />)}
      <Morning t={t} />
      <div style={{ position: 'absolute', left: 0, top: 428, width: WIDTH, textAlign: 'center', fontSize: 23, fontWeight: 700, color: C.k, letterSpacing: -0.2, opacity: Math.min(1, since / 0.3) }}>{caption}</div>
      <MenuBar t={t} />
    </AbsoluteFill>
  );
}
