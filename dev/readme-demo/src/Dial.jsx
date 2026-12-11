// Clockwork's dial, as in docs/assets/cycle.svg (dark colours): 60 ticks, five step marks, two of them red (the guard
// and the stop check, the steps that can refuse), and a hand that moves in ticks and turns red where it is stopped.
import React from 'react';

export const C = { bg: '#0d1117', k: '#F1EFE8', m: '#8B9097', l: '#4A4E55', r: '#FF3B2F' };
const STEPS = [0, 72, 144, 216, 288];
const RED = [72, 288];

export function Dial({ size, angle, stopped }) {
  const ticks = [];
  for (let a = 0; a < 360; a += 6) if (!STEPS.includes(a)) ticks.push(a);
  return (
    <svg viewBox="16 30 360 360" width={size} height={size}>
      {ticks.map((a) => <rect key={a} x="194" y="38" width="4" height="14" fill={C.l} transform={`rotate(${a} 196 210)`} />)}
      {STEPS.map((a) => <rect key={a} x="189" y="34" width="14" height="48" fill={RED.includes(a) ? C.r : C.k} transform={`rotate(${a} 196 210)`} />)}
      <g transform={`rotate(${angle} 196 210)`} fill={stopped ? C.r : C.k}>
        <rect x="190" y="64" width="12" height="176" />
        <circle cx="196" cy="210" r="13" />
      </g>
    </svg>
  );
}
