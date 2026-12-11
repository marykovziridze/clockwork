// The README demo: an illustration of the flow in five chapters, drawn here, not a recording. The project and its
// content are made up. The kit's own: the list names, the ID prefixes (T, C, A), the status words, and the report
// file name <ID>-verify-<sha7>.md (docs/how-it-works.md). A claim is shown as a tag on the file, not as the command.
import React from 'react';
import { AbsoluteFill, Easing, interpolate, useCurrentFrame } from 'remotion';
import { C, Dial } from './Dial.jsx';
import { Mark, MenuBar, Morning } from './Parts.jsx';

export const FPS = 10, WIDTH = 840, HEIGHT = 520;
const SANS = '-apple-system, "SF Pro Text", "Helvetica Neue", Arial, sans-serif';
const MONO = 'Menlo, monospace';

export const ease = (t, from, to) => interpolate(t, [from, to], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.inOut(Easing.cubic) });
const mix = (a, b, p) => a + (b - a) * p;
const latest = (t, steps) => [...steps].reverse().find(([at]) => t >= at)?.[1];
export const card = { background: C.paper, borderRadius: 12, boxShadow: '0 1px 2px rgba(17,18,20,.08), 0 8px 24px rgba(17,18,20,.10)' };

// ---- the chapters (seconds). Each shows one idea: `focus` lists what is fully visible, the rest is dimmed;
// cam = [zoom, the point of the desktop that sits in the middle].
const CH = [
  { at: 0, title: 'Everything goes to its own list', focus: ['kick', 'tasks', 'facts', 'client'], cam: [1, 420, 232] },
  { at: 6.4, title: 'Sessions do not collide', focus: ['s0', 's1', 'mint'], cam: [1.03, 420, 302] },
  { at: 14.6, title: 'A separate verifier checks', focus: ['tasks', 'mint', 's0', 'verifier'], cam: [1.12, 300, 226] },
  { at: 20.2, title: 'You stay in control', focus: ['s0', 'asks'], cam: [1, 420, 232] },
  { at: 24.8, title: 'Overnight, then one summary', focus: ['tasks', 'mint', 'facts', 'client', 'asks', 's0', 's1'], cam: [1, 420, 232] },
  { at: 31.4, title: '', focus: ['tasks', 'mint', 'facts', 'client', 'asks', 's0', 's1'], cam: [1, 420, 232] },
];
const END = 33.6, TURN = 0.6, FLY = 0.9;
export const totalFrames = Math.round(END * FPS);
const [SORT, WORK, CHECK, DEPLOY, NIGHT, REST] = CH.map((c) => c.at);
const MORNING = NIGHT + 3.0;
export const BADGE_AT = DEPLOY + 1.6 + FLY;

// ---- where things are (px)
const TOP = 40, HEAD = 30, ROW = 29;
const TASKS = { key: 'tasks', x: 20, y: TOP, w: 490, h: HEAD + 5 * ROW + 9, name: 'TASKS', sub: 'what gets built' };
const side = (i, key, name, sub) => ({ key, x: 522, y: TOP + i * 64, w: 298, h: 56, name, sub, compact: true });
const FACTS = side(0, 'facts', 'FACTS', 'dates and scope'), CLIENT = side(1, 'client', 'CLIENT', 'asks and decisions'), ASKS = side(2, 'asks', 'OPEN-ASKS', 'waits for you');
const rowAt = (p, i = 0) => (p.compact ? { x: p.x + 12, y: p.y + 24, w: p.w - 24 } : { x: p.x + 12, y: p.y + HEAD + i * ROW, w: p.w - 24 });
const WIN = { y: 236, w: 394, h: 186 }, winX = (i) => 20 + i * 406;
const KICK = { x: 270, y: 244, w: 300, h: 172, first: 60, step: 22 };
const lineAt = (i) => ({ x: KICK.x + 16, y: KICK.y + KICK.first + i * KICK.step - 26, w: KICK.w - 32 });
const report = (id, sha) => `${id}-verify-${sha}.md · PASS`;
const CLAIM_AT = WORK + 1.6, SEND = WORK + 2.8, MOVE = WORK + 4.6, MINT = WORK + 5.8;

// ---- the rows. at: when the card starts to fly; from: where it starts; status: [seconds, word]; chip: the report
const ROWS = [
  { in: 'tasks', at: SORT + 1.0, from: lineAt(0), to: rowAt(TASKS, 0), id: 'T-1', text: 'Pricing page', note: 'closes when prices match',
    status: [[0, 'OPEN'], [CHECK + 1.0, 'BUILT'], [CHECK + 2.2, 'VERIFYING'], [CHECK + 3.2 + FLY, 'VERIFIED']], chip: [CHECK + 3.2 + FLY, report('T-1', '4f2a9c1')] },
  { in: 'tasks', at: SORT + 1.7, from: lineAt(1), to: rowAt(TASKS, 1), id: 'T-2', text: 'Blog migration', note: 'closes when 240 posts open',
    status: [[0, 'OPEN'], [NIGHT + 1.0, 'VERIFIED']], chip: [NIGHT + 1.0, report('T-2', '9c0e7b2')] },
  { in: 'tasks', at: SORT + 2.4, from: lineAt(2), to: rowAt(TASKS, 2), id: 'T-3', text: 'Cookie banner', note: 'closes when the banner shows',
    status: [[0, 'OPEN'], [NIGHT + 1.6, 'VERIFIED']], chip: [NIGHT + 1.6, report('T-3', 'e81d3a6')] },
  { in: 'facts', at: SORT + 3.1, from: lineAt(3), to: rowAt(FACTS), id: '', text: 'Launch date', right: '1 March' },
  { in: 'client', at: SORT + 3.8, from: lineAt(4), to: rowAt(CLIENT), id: 'C-1', text: 'Hosting budget?', status: [[0, 'OPEN']] },
  // two sessions mint at the same moment
  { in: 'mint', at: MINT, from: { x: winX(0) + 14, y: WIN.y + 104, w: WIN.w - 28 }, to: rowAt(TASKS, 3), id: 'T-4', text: 'Price table on phones', note: 'closes when it fits 390 px', status: [[0, 'OPEN']] },
  { in: 'mint', at: MINT, from: { x: winX(1) + 14, y: WIN.y + 136, w: WIN.w - 28 }, to: rowAt(TASKS, 4), id: 'T-5', text: 'Banner in German', note: 'closes when both languages show',
    status: [[0, 'OPEN'], [NIGHT + 2.2, 'PARKED']], renote: [NIGHT + 2.2, "waits for the client's copy"] },
  { in: 'asks', at: DEPLOY + 1.6, from: { x: winX(0) + 14, y: WIN.y + 108, w: 270 }, to: rowAt(ASKS), id: 'A-1', text: 'Production deploy', status: [[0, 'OPEN']] },
];
// what a session window shows: its task (row), the file it holds, and for the second one the claim it received
const SESSIONS = [
  { name: 'site-pricing', row: 0, files: [[WORK + 0.9, 'pricing.css', CLAIM_AT]] },
  { name: 'site-banner', row: 2, got: SEND + FLY, files: [[MOVE, 'banner.css', MOVE + 0.5]] },
];

// how visible a thing is: full in the chapters that focus on it, dim otherwise
function useFocus(t) {
  const i = CH.findLastIndex((c) => t >= c.at), now = CH[i], before = CH[Math.max(0, i - 1)], p = ease(t, now.at, now.at + TURN);
  const of = (key) => mix(before.focus.includes(key) ? 1 : 0.16, now.focus.includes(key) ? 1 : 0.16, p);
  const cam = now.cam.map((v, n) => mix(before.cam[n], v, p));
  return { i, now, of, cam };
}

const Chip = ({ children, color = C.m, bg = '#f1f2f4' }) => <span style={{ fontFamily: MONO, fontSize: 11, color, background: bg, borderRadius: 5, padding: '2px 6px', whiteSpace: 'nowrap' }}>{children}</span>;
const FileIcon = ({ color = C.m }) => <svg width="15" height="18" viewBox="0 0 15 18" style={{ flex: 'none' }}><path d="M2 1h7l4 4v12H2z" fill="#fff" stroke={color} strokeWidth="1.4" strokeLinejoin="round" /><path d="M9 1v4h4" fill="none" stroke={color} strokeWidth="1.4" strokeLinejoin="round" /></svg>;
const Tag = ({ children, style }) => <div style={{ fontSize: 12.5, fontWeight: 600, color: '#a3271c', background: '#fdf0ee', border: '1px solid #f3c9c4', borderRadius: 13, padding: '3px 11px', whiteSpace: 'nowrap', ...style }}>{children}</div>;
const File = ({ name, tag, off }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 8, height: 28, opacity: off ? 0.45 : 1 }}>
    <FileIcon />
    <div style={{ fontSize: 14, fontWeight: 600, color: C.k, textDecoration: off ? 'line-through' : 'none' }}>{name}</div>
    {tag && <Tag>{tag}</Tag>}
  </div>
);

function RowBody({ r, t }) {
  const status = r.status && latest(t, r.status);
  const chip = r.chip && t >= r.chip[0] ? r.chip[1] : null, renoted = r.renote && t >= r.renote[0];
  return (
    <div style={{ height: ROW, display: 'flex', alignItems: 'center', fontSize: 13.5, color: C.k, whiteSpace: 'nowrap' }}>
      {r.id && <div style={{ width: 34, flex: 'none', fontWeight: 700, color: C.m, fontSize: 12.5 }}>{r.id}</div>}
      <div style={{ fontWeight: 500 }}>{r.text}</div>
      {chip ? <div style={{ marginLeft: 10 }}><Chip color={C.ok} bg="#e7f4ec">{chip}</Chip></div>
        : <div style={{ marginLeft: 10, fontSize: 12, color: renoted ? C.k : C.m }}>{renoted ? r.renote[1] : r.note}</div>}
      {r.right && <div style={{ marginLeft: 'auto', fontWeight: 600 }}>{r.right}</div>}
      {status && <Mark status={status} />}
    </div>
  );
}

// A row in its list once its card has landed; before that, the card on its way.
function Row({ r, t, dim }) {
  if (t < r.at) return null;
  const p = r.from ? ease(t, r.at, r.at + FLY) : 1, landed = p >= 1, from = r.from || r.to;
  return (
    <div style={{ position: 'absolute', left: mix(from.x, r.to.x, p), top: mix(from.y, r.to.y, p), width: mix(from.w, r.to.w, p), boxSizing: 'border-box', borderRadius: 8, opacity: landed ? dim : 1,
      padding: landed ? 0 : '0 10px', margin: landed ? 0 : '0 -10px', background: landed ? 'transparent' : C.paper, boxShadow: landed ? 'none' : '0 6px 18px rgba(17,18,20,.18)', overflow: 'hidden' }}>
      <RowBody r={r} t={t} />
    </div>
  );
}

// The panel's paper keeps its place when dimmed; only what is written on it fades.
function Panel({ p, dim }) {
  return (
    <div style={{ position: 'absolute', left: p.x, top: p.y, width: p.w, height: p.h, ...card, background: mix(0xee, 0xff, (dim - 0.16) / 0.84) > 254 ? C.paper : '#eff0f3', boxShadow: dim > 0.9 ? card.boxShadow : 'none' }}>
      <div style={{ height: p.compact ? 26 : HEAD, display: 'flex', alignItems: 'center', padding: '0 12px', gap: 8, opacity: dim }}>
        <div style={{ fontSize: 11.5, fontWeight: 700, letterSpacing: 0.8, color: C.k }}>{p.name}</div>
        <div style={{ fontSize: 11.5, color: C.m }}>{p.sub}</div>
      </div>
    </div>
  );
}

const TitleBar = ({ title, sub }) => (
  <div style={{ height: 26, display: 'flex', alignItems: 'center', padding: '0 10px', gap: 5, borderBottom: `1px solid ${C.line}` }}>
    {[0, 1, 2].map((i) => <div key={i} style={{ width: 8, height: 8, borderRadius: 4, background: C.l }} />)}
    <div style={{ marginLeft: 6, fontSize: 12, fontWeight: 700, color: C.k }}>{title}</div>
    {sub && <div style={{ marginLeft: 'auto', fontSize: 11.5, color: C.m }}>{sub}</div>}
  </div>
);

function Kickoff({ t }) {
  const show = 1 - ease(t, WORK - 0.7, WORK - 0.2);
  if (show <= 0) return null;
  return (
    <div style={{ position: 'absolute', left: KICK.x, top: KICK.y, width: KICK.w, height: KICK.h, opacity: show, ...card }}>
      <TitleBar title="Kickoff" sub="brief + meeting transcript" />
      {['New pricing page', 'Migrate 240 blog posts', 'Cookie banner', 'Live by 1 March', 'Hosting budget?'].map((line, i) => (
        <div key={i} style={{ position: 'absolute', left: 16, top: KICK.first + i * KICK.step - 22, height: KICK.step, display: 'flex', alignItems: 'center', fontSize: 14, color: C.k, opacity: t >= ROWS[i].at ? 0.2 : 1 }}>{line}</div>
      ))}
    </div>
  );
}

function Session({ s, i, t, dim }) {
  const show = ease(t, WORK + 0.2, WORK + 0.8);
  if (show <= 0) return null;
  const r = ROWS[s.row], status = latest(t, r.status);
  return (
    <div style={{ position: 'absolute', left: winX(i), top: WIN.y + (1 - show) * 10, width: WIN.w, height: WIN.h, opacity: show, ...card, background: dim > 0.9 ? C.paper : '#eff0f3', boxShadow: dim > 0.9 ? card.boxShadow : 'none' }}>
      <div style={{ opacity: dim }}>
        <TitleBar title={s.name} sub="own worktree" />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px 6px' }}>
          <Dial size={24} angle={status === 'OPEN' ? Math.floor(t * 2 + i * 7) * 12 : 0} />
          <div style={{ fontSize: 12.5, fontWeight: 700, color: C.m }}>{r.id}</div>
          <div style={{ fontSize: 13.5, fontWeight: 500, color: C.k }}>{r.text}</div>
          {status !== 'OPEN' && <Mark status={status} />}
        </div>
        <div style={{ padding: '0 14px', display: 'flex', flexDirection: 'column', gap: 4 }}>
          {s.got && t >= s.got && <File name="pricing.css" tag="claimed by site-pricing" off={t >= MOVE} />}
          {s.files.filter(([at]) => t >= at).map(([, name, tagAt]) => <File key={name} name={name} tag={t >= tagAt ? `claimed by ${s.name}` : null} />)}
        </div>
      </div>
    </div>
  );
}

// the claim on its way from the first session to the second
function ClaimFlight({ t }) {
  const p = ease(t, SEND, SEND + FLY);
  if (t < SEND || p >= 1) return null;
  return <Tag style={{ position: 'absolute', left: mix(winX(0) + 130, winX(1) + 40, p), top: WIN.y + 66, boxShadow: '0 6px 18px rgba(17,18,20,.18)' }}>pricing.css · claimed by site-pricing</Tag>;
}

// the production deploy a session wants, before it becomes a row that waits for the user
function DeployAsk({ t }) {
  const at = DEPLOY + 0.8, show = ease(t, at, at + 0.3);
  if (t < at || t >= DEPLOY + 1.6) return null;
  return <div style={{ position: 'absolute', left: winX(0) + 14, top: WIN.y + 108, opacity: show, height: ROW, display: 'flex', alignItems: 'center', padding: '0 12px', fontSize: 13.5, fontWeight: 500, color: C.k, background: C.paper, borderRadius: 8, boxShadow: '0 6px 18px rgba(17,18,20,.18)' }}>Production deploy</div>;
}

// the verifier, and its report on the way to the task's row
function Verifier({ t }) {
  const show = ease(t, CHECK + 1.6, CHECK + 2.0) * (1 - ease(t, DEPLOY - 0.2, DEPLOY + 0.3));
  if (show <= 0) return null;
  const go = CHECK + 3.2, p = ease(t, go, go + FLY), to = rowAt(TASKS, 0);
  return (
    <>
      <div style={{ position: 'absolute', left: winX(0) + 14, top: WIN.y + 100 + (1 - show) * 8, opacity: show, display: 'flex', alignItems: 'center', gap: 9, padding: '8px 14px 8px 10px', ...card, boxShadow: '0 8px 26px rgba(17,18,20,.22)' }}>
        <div style={{ width: 24, height: 24, borderRadius: 12, boxSizing: 'border-box', border: `2px solid ${C.ok}`, color: C.ok, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 700 }}>✓</div>
        <div style={{ fontSize: 13.5, fontWeight: 700, color: C.k }}>Verifier</div>
        <div style={{ fontSize: 12, color: C.m }}>a fresh agent, never the builder</div>
      </div>
      {t >= go && p < 1 && (
        <div style={{ position: 'absolute', left: mix(winX(0) + 50, to.x + 126, p), top: mix(WIN.y + 76, to.y + 6, p), boxShadow: '0 6px 18px rgba(17,18,20,.18)', borderRadius: 5 }}><Chip color={C.ok} bg="#e7f4ec">{report('T-1', '4f2a9c1')}</Chip></div>
      )}
    </>
  );
}

export function Demo() {
  const frame = useCurrentFrame();
  const t = frame / FPS;
  const { i, now, of, cam } = useFocus(t);
  const night = t >= NIGHT + 0.8 && t < MORNING ? 1 : 0; // no fade: a fade repaints every pixel in every frame of the GIF
  const [zoom, cx, cy] = cam;
  return (
    <AbsoluteFill style={{ background: C.desk, fontFamily: SANS }}>
      <div style={{ position: 'absolute', left: 0, top: 0, width: WIDTH, height: HEIGHT, transformOrigin: '0 0', transform: `translate(${420 - cx * zoom}px, ${232 - cy * zoom}px) scale(${zoom})` }}>
        {[TASKS, FACTS, CLIENT, ASKS].map((p) => <Panel key={p.key} p={p} dim={of(p.key)} />)}
        {SESSIONS.map((s, n) => <Session key={s.name} s={s} i={n} t={t} dim={of(`s${n}`)} />)}
        <Kickoff t={t} />
        {ROWS.map((r) => <Row key={r.id || r.text} r={r} t={t} dim={of(r.in)} />)}
        <ClaimFlight t={t} />
        <DeployAsk t={t} />
        <Verifier t={t} />
      </div>
      <div style={{ position: 'absolute', left: 0, top: 28, width: WIDTH, height: HEIGHT - 28, background: '#1b2233', opacity: 0.22 * night }} />
      <Morning t={t} at={MORNING + 0.2} until={REST} />
      <div style={{ position: 'absolute', left: 0, top: 436, width: WIDTH, height: HEIGHT - 436, background: night ? '#b9bcc4' : C.desk }} />
      {now.title && (
        <div style={{ position: 'absolute', left: 0, top: 450, width: WIDTH, display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 12, opacity: i === 0 ? 1 : ease(t, now.at, now.at + 0.4) }}>
          <div style={{ width: 30, height: 30, borderRadius: 15, background: C.k, color: C.paper, fontSize: 16, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{i + 1}</div>
          <div style={{ fontSize: 23, fontWeight: 700, color: C.k, letterSpacing: -0.2 }}>{now.title}</div>
        </div>
      )}
      <MenuBar t={t} badgeAt={BADGE_AT} night={NIGHT + 0.8} morning={MORNING} />
    </AbsoluteFill>
  );
}
