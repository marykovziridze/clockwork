// guard-bash source: Which commands of a line belong together: ( … ), { …; }, if … fi, loops, and what a pipe takes its input from. Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build.mjs.
import { RESERVED } from './normalize.mjs';

const OPENS = new Set(['{', 'if', 'while', 'until', 'for', 'select', 'case']), CLOSES = new Set(['}', 'fi', 'done', 'esac']);
const MOST = 60; // open at once; deeper ones are not told apart
// Marks the entries flatten() adds to `res`, for piped-checks.mjs. piped: their output goes into a pipe, so the shell
// does not report whether they failed. groups: what they stand in, outermost first, each with the operator before it.
// A bash -c gets one too, with its own options in `fresh`: it inherits neither pipefail nor -e, as "( … )" does.
// conds: those of them in whose condition (if …; while …;) they stand. saved: the name in
// "name=$?" or "|| name=1" just before them. Call enter(c) before a command's entries are added, settle() at the end.
export function groupTracker(res) {
  const open = [];
  let from = res.length, last = null, first = true, saved = null;
  const settle = () => {
    if (!last) return;
    const own = res.slice(last.at), one = own.length > 1 ? [{ fresh: own.find((x) => x.fresh)?.fresh, sep: last.sep }] : []; // bash -c "a; b" is one command here
    for (const x of own) { x.fresh = undefined; x.groups = [...last.groups, ...one, ...(x.groups || [])]; x.conds = [...last.conds, ...(x.conds || [])]; }
    if (own.length && saved) { own[0].saved = saved; saved = null; }
    last = null;
  };
  const enter = (c) => {
    settle();
    for (let k = open.length - 1; k >= 0; k--) if (open[k].bracket && !c.brackets?.includes(open[k].bracket)) { from = Math.min(from, open[k].at); open.splice(k, 1); }
    if (c.sep === '|' && !first) for (let k = from; k < res.length; k++) res[k].piped = true;
    first = false; from = res.length;
    const starts = (c.brackets || []).filter((b) => !open.some((g) => g.bracket === b));
    for (let n = 0; ; n++) {
      while (starts.length && (starts[0].after <= n || n >= c.words.length)) open.push({ bracket: starts.shift(), at: res.length, sep: c.sep });
      const w = c.words[n];
      if (!w || w.quoted || !(RESERVED.has(w.s) || OPENS.has(w.s) || CLOSES.has(w.s))) break;
      const at = open.findLastIndex((g) => g.word), top = open[at];
      if (OPENS.has(w.s)) { if (open.length < MOST) open.push({ word: w.s, at: res.length, sep: c.sep, cond: /^(if|while|until)$/.test(w.s) }); } else if (CLOSES.has(w.s)) { if (top) { from = top.at; open.splice(at, 1); } } else if (top && w.s !== '!') top.cond = w.s === 'elif';
    }
    for (const bracket of starts) open.push({ bracket, at: res.length, sep: c.sep });
    const sets = !c.words.length ? c.assigns : /^(export|declare|typeset|local|readonly)$/.test(c.words[0].s) ? c.words.slice(1).map((w) => w.s) : [];
    const status = sets.map((a) => /^(\w+)=\$\?$/.exec(a) || (c.sep === '||' && /^(\w+)=[1-9]\d*$/.exec(a))).find(Boolean);
    if (status) saved = { name: status[1], groups: open.slice() };
    last = { at: res.length, sep: c.sep, groups: open.slice(), conds: open.filter((g) => g.cond) };
  };
  return { enter, settle };
}
