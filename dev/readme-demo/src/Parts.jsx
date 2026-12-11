// Parts of the demo's desktop: the status marks (drawn, so they look the same everywhere), the menu bar with its
// clock, and the morning summary.
import React from 'react';
import { C, Dial } from './Dial.jsx';
import { WIDTH, HEIGHT, card, ease } from './Demo.jsx';

const ICON = {
  OPEN: <rect x="2.5" y="2.5" width="9" height="9" rx="2" fill="none" stroke={C.l} strokeWidth="1.6" />,
  BUILT: <rect x="2.5" y="2.5" width="9" height="9" rx="2" fill={C.l} />,
  VERIFYING: <><circle cx="6" cy="6" r="3.6" fill="none" stroke={C.m} strokeWidth="1.6" /><path d="M8.8 8.8L12 12" stroke={C.m} strokeWidth="1.6" strokeLinecap="round" /></>,
  VERIFIED: <><rect x="1.5" y="1.5" width="11" height="11" rx="2.5" fill={C.ok} /><path d="M4.2 7.2l2 2 3.6-4.2" fill="none" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></>,
  PARKED: <><rect x="3.2" y="2.5" width="2.6" height="9" rx="1" fill={C.m} /><rect x="8.2" y="2.5" width="2.6" height="9" rx="1" fill={C.m} /></>,
};
export const Mark = ({ status, size = 12 }) => (
  <div style={{ marginLeft: 'auto', paddingLeft: 8, display: 'flex', alignItems: 'center', gap: 4, fontSize: size, fontWeight: 600, whiteSpace: 'nowrap', color: status === 'VERIFIED' ? C.ok : C.m }}>
    <svg width="14" height="14" viewBox="0 0 14 14">{ICON[status]}</svg>{status}
  </div>
);

const two = (n) => String(n).padStart(2, '0');
export function MenuBar({ t, badgeAt, night, morning }) {
  const badge = t >= badgeAt, pop = badge ? 1 + 0.35 * (1 - ease(t, badgeAt, badgeAt + 0.4)) : 1;
  // the clock: 18:10 by day, runs through the night to the stop time, then the next morning
  let clock = 'Tue 12 Jan  18:10';
  if (t >= morning) clock = 'Wed 13 Jan  08:05';
  else if (t >= night) {
    const mins = 18 * 60 + 10 + Math.round(Math.min(1, (t - night) / (morning - night - 0.5)) * (11 * 60 + 50) / 10) * 10;
    clock = `${mins >= 24 * 60 ? 'Wed 13' : 'Tue 12'} Jan  ${two(Math.floor(mins / 60) % 24)}:${two(mins % 60)}`;
  }
  const running = t >= night && t < morning;
  return (
    <div style={{ position: 'absolute', left: 0, top: 0, width: WIDTH, height: 28, background: '#f6f7f8', borderBottom: '1px solid rgba(17,18,20,.08)', display: 'flex', alignItems: 'center', padding: '0 16px', boxSizing: 'border-box', fontSize: 13, color: C.k, gap: 18 }}>
      <div style={{ fontWeight: 700 }}>Website relaunch</div>
      {['File', 'Edit', 'View', 'Window'].map((m) => <div key={m}>{m}</div>)}
      {running && <div style={{ marginLeft: 'auto', fontSize: 12, fontWeight: 600, color: C.m }}>overnight · stop time 06:00</div>}
      <div style={{ marginLeft: running ? 0 : 'auto', display: 'flex', alignItems: 'center', gap: 5, padding: '2px 8px', borderRadius: 6, background: badge ? 'rgba(17,18,20,.10)' : 'transparent', transform: `scale(${pop})` }}>
        <svg width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.3" fill="none" stroke={C.k} strokeWidth="1.5" /><path d="M8 4.4V8l2.6 1.6" fill="none" stroke={C.k} strokeWidth="1.5" strokeLinecap="round" /></svg>
        {badge && <div style={{ fontWeight: 700 }}>1</div>}
      </div>
      <div style={{ width: 118, textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'pre' }}>{clock}</div>
    </div>
  );
}

export function Morning({ t, at, until }) {
  const p = ease(t, at, at + 0.25) * (1 - ease(t, until, until + 0.25));
  if (p <= 0) return null;
  const line = (label, color, items) => (
    <div style={{ display: 'flex', alignItems: 'baseline', padding: '8px 0', borderTop: `1px solid ${C.line}` }}>
      <div style={{ width: 140, flex: 'none', fontSize: 15, fontWeight: 700, color }}>{label}</div>
      <div style={{ fontSize: 15, color: C.k, lineHeight: '23px' }}>{items.map((x) => <div key={x}>{x}</div>)}</div>
    </div>
  );
  return (
    <>
      <div style={{ position: 'absolute', left: 0, top: 28, width: WIDTH, height: HEIGHT - 28, background: C.desk, opacity: 0.82 * p }} />
      <div style={{ position: 'absolute', left: 150, top: 52 + (1 - p) * 12, width: 540, opacity: p, padding: '16px 24px 8px', boxSizing: 'border-box', ...card }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, paddingBottom: 10 }}>
          <Dial size={32} />
          <div style={{ fontSize: 20, fontWeight: 700, color: C.k }}>Next morning</div>
        </div>
        {line('Verified', C.ok, ['T-1 Pricing page', 'T-2 Blog migration', 'T-3 Cookie banner'])}
        {line('Waits for you', C.r, ['A-1 Production deploy'])}
        {line('Parked', C.m, ["T-5 Banner in German: waits for the client's copy"])}
        {line('Open', C.m, ['T-4 Price table on phones'])}
      </div>
    </>
  );
}
