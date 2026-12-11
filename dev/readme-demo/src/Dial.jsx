// Clockwork's dial, as in docs/assets/cycle-light.svg: 60 ticks, five step marks, two of them red (the guard and the
// stop check, the steps that can refuse), and a hand that moves in ticks.
import React from 'react';

export const C = { k: '#111214', m: '#5d636b', l: '#b4b8bd', r: '#d92d20', paper: '#ffffff', desk: '#e6e8ec', line: '#e3e5e9', ok: '#1f8a4c' };
const STEPS = [0, 72, 144, 216, 288];
const RED = [72, 288];

export function Dial({ size, angle = 0, ticks = true }) {
  const small = [];
  if (ticks) for (let a = 0; a < 360; a += 12) if (!STEPS.includes(a)) small.push(a);
  return (
    <svg viewBox="16 30 360 360" width={size} height={size} style={{ flex: 'none' }}>
      {small.map((a) => <rect key={a} x="192" y="38" width="8" height="16" fill={C.l} transform={`rotate(${a} 196 210)`} />)}
      {STEPS.map((a) => <rect key={a} x="186" y="34" width="20" height="52" fill={RED.includes(a) ? C.r : C.k} transform={`rotate(${a} 196 210)`} />)}
      <g transform={`rotate(${angle} 196 210)`} fill={C.k}>
        <rect x="187" y="70" width="18" height="170" />
        <circle cx="196" cy="210" r="20" />
      </g>
    </svg>
  );
}
