// guard-bash source: Shell parser: quotes, heredocs, $(...), backticks, operators; text inside data is never judged. Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build.mjs.
import { MAX_DEPTH } from './context.mjs';

// ---------------------------------------------------------------- shell parser
// parseShell(src) -> flat list of simple commands in execution order:
//   { words:[{s,dyn,quoted,br}], assigns:[string], redirs:[{op,target,body,quoted}], sep }
// br: what stood inside each "${…}" of the word, in order (the word's text keeps the marker only).
// brackets: the "( … )" it stands in, outermost first (an object each; the first 40);
// after: how many words of its first command stand before it ("if ( … )").
// sep = the operator that came before the command (null | '&&' | '||' | ';' | '\n' | '|' | '&').
export function parseShell(src, initSep = null, depth = 0) {
  const out = [];
  if (depth > MAX_DEPTH) return out;
  brackets = [];
  parseInto(src, 0, null, out, initSep, depth);
  return out;
}
let brackets = []; // open at this point of the text; a "$( … )" inside a bracket stands in it too

function parseInto(src, start, closer, out, initSep, depth) {
  const n = src.length;
  let i = start;
  let cmd = { words: [], assigns: [], redirs: [], sep: null };
  let sepForCmd = initSep;
  let w = null;
  let pendingRedir = null;
  const pendingHeredocs = [], outer = brackets.length;
  const closed = () => { if (brackets.length > outer) brackets.pop(); };

  const ensureWord = () => { if (!w) w = { s: '', dyn: false, quoted: false, assign: false }; };
  // a quote or escape after "NAME=" keeps the word an env assignment (FOO="x y" git ...)
  const markQuoted = () => { if (!w.quoted && /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(w.s)) w.assign = true; w.quoted = true; };
  const endWord = () => {
    if (!w) return;
    const word = w; w = null;
    if (pendingRedir) {
      pendingRedir.target = word.s;
      pendingRedir.quoted = word.quoted;
      cmd.redirs.push(pendingRedir);
      if (pendingRedir.op === '<<' || pendingRedir.op === '<<-') pendingHeredocs.push(pendingRedir);
      pendingRedir = null;
      return;
    }
    if (cmd.words.length === 0 && (!word.quoted || word.assign) && /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(word.s)) cmd.assigns.push(word.s);
    else cmd.words.push(word);
  };
  const finishCmd = (term) => {
    endWord();
    pendingRedir = null;
    if (cmd.words.length || cmd.assigns.length || cmd.redirs.length) {
      cmd.sep = sepForCmd; cmd.brackets = brackets.slice(0, 40);
      out.push(cmd);
      sepForCmd = term;
      cmd = { words: [], assigns: [], redirs: [], sep: null };
    } else if (sepForCmd === null && out.length) sepForCmd = term; // "(npm test); x": the operator after the bracket
  };
  const readHeredocs = () => {
    while (pendingHeredocs.length) {
      const h = pendingHeredocs.shift();
      const lines = [];
      let pos = i;
      while (pos < n) {
        let e = src.indexOf('\n', pos);
        const line = src.slice(pos, e < 0 ? n : e);
        pos = e < 0 ? n : e + 1;
        const cmp = h.op === '<<-' ? line.replace(/^\t+/, '') : line;
        if (cmp === h.target) break;
        lines.push(line);
      }
      i = pos;
      h.body = lines.join('\n');
      // An unquoted delimiter means the body is expanded: $(...) and backticks inside it DO run.
      if (!h.quoted) scanExpansions(h.body, out, sepForCmd, depth + 1);
    }
  };

  while (i < n) {
    const c = src[i];
    if (c === '\\') {
      if (src[i + 1] === '\n') { i += 2; continue; }
      if (i + 1 < n) { ensureWord(); markQuoted(); w.s += src[i + 1]; i += 2; continue; }
      i++; continue;
    }
    if (c === "'") {
      ensureWord(); markQuoted();
      const j = src.indexOf("'", i + 1);
      const end = j < 0 ? n : j;
      w.s += src.slice(i + 1, end);
      i = end + 1; continue;
    }
    if (c === '"') {
      ensureWord(); markQuoted();
      i = readDouble(src, i + 1, w, out, sepForCmd, depth);
      continue;
    }
    if (c === '$') {
      const d = src[i + 1];
      if (d === "'") { // ANSI-C quoting $'...'
        ensureWord(); markQuoted();
        i += 2;
        while (i < n && src[i] !== "'") {
          if (src[i] === '\\' && i + 1 < n) {
            const e = src[i + 1];
            w.s += e === 'n' ? '\n' : e === 't' ? '\t' : e;
            i += 2;
          } else { w.s += src[i]; i++; }
        }
        i++; continue;
      }
      if (d === '"') { i++; continue; }
      if (d === '(') {
        ensureWord(); w.dyn = true;
        if (src[i + 2] === '(') { w.s += '$((…))'; i = skipArith(src, i + 3); continue; }
        w.s += '$(…)';
        i = parseInto(src, i + 2, ')', out, sepForCmd, depth + 1);
        continue;
      }
      if (d === '{') {
        ensureWord(); w.dyn = true; w.s += '${…}';
        const j = skipBraces(src, i + 2); (w.br ||= []).push(src.slice(i + 2, j - 1)); i = j; continue;
      }
      if (d !== undefined && /[A-Za-z_0-9@*#?!$-]/.test(d)) {
        ensureWord(); w.dyn = true;
        let j = i + 1;
        if (/[A-Za-z_]/.test(d)) { while (j < n && /[A-Za-z0-9_]/.test(src[j])) j++; } else j++;
        w.s += src.slice(i, j); i = j; continue;
      }
      ensureWord(); w.s += '$'; i++; continue;
    }
    if (c === '`') {
      const { text, end } = readBacktick(src, i + 1);
      ensureWord(); w.dyn = true; w.s += '`…`';
      parseInto(text, 0, null, out, sepForCmd, depth + 1);
      i = end + 1; continue;
    }
    if ((c === '<' || c === '>') && src[i + 1] === '(') {
      ensureWord(); w.dyn = true; w.s += c + '(…)';
      i = parseInto(src, i + 2, ')', out, sepForCmd, depth + 1);
      continue;
    }
    if (c === '<' || c === '>' || (c === '&' && src[i + 1] === '>')) {
      if (w && /^\d+$/.test(w.s) && !w.quoted) w = null; else endWord();
      let op = c; i++;
      if (c === '&') { op = '&>'; i++; if (src[i] === '>') { op += '>'; i++; } }
      else if (c === '>') {
        if (src[i] === '>') { op += '>'; i++; } else if (src[i] === '|') { op += '|'; i++; } else if (src[i] === '&') { op += '&'; i++; }
      } else if (src[i] === '<') {
        op += '<'; i++;
        if (src[i] === '<') { op += '<'; i++; } else if (src[i] === '-') { op += '-'; i++; }
      } else if (src[i] === '&') { op += '&'; i++; } else if (src[i] === '>') { op += '>'; i++; }
      pendingRedir = { op, target: '', body: null, quoted: false };
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') { endWord(); i++; continue; }
    if (c === '\n') {
      endWord(); finishCmd('\n'); i++;
      readHeredocs();
      continue;
    }
    if (c === ';') {
      endWord(); finishCmd(';'); i++;
      while (src[i] === ';' || src[i] === '&') i++;
      continue;
    }
    if (c === '&') {
      endWord();
      if (src[i + 1] === '&') { finishCmd('&&'); i += 2; } else { finishCmd('&'); i++; }
      continue;
    }
    if (c === '|') {
      endWord();
      if (src[i + 1] === '|') { finishCmd('||'); i += 2; } else if (src[i + 1] === '&') { finishCmd('|'); i += 2; } else { finishCmd('|'); i++; }
      continue;
    }
    if (c === '(') { // a "(" that starts a word is a subshell opener ("time (cmd)", "! (cmd)", "(cmd)"); inside a word it is literal ("f(", "a=(1 2)")
      if (!w) { brackets.push({ after: cmd.words.length }); i++; continue; }
      w.s += c; i++; continue;
    }
    if (c === ')') {
      endWord();
      if (closer === ')') { finishCmd(null); brackets.length = outer; return i + 1; }
      if (w || cmd.words.length) finishCmd(null);
      closed(); i++; continue;
    }
    if (c === '#' && !w) {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    ensureWord(); w.s += c; i++;
  }
  finishCmd(null); brackets.length = outer;
  return n;
}

function readDouble(src, i, w, out, sep, depth) {
  const n = src.length;
  while (i < n && src[i] !== '"') {
    const c = src[i];
    if (c === '\\') {
      const d = src[i + 1];
      if (d === '\n') { i += 2; continue; }
      if (d === '$' || d === '`' || d === '"' || d === '\\') { w.s += d; i += 2; continue; }
      w.s += c; i++; continue;
    }
    if (c === '$') {
      const d = src[i + 1];
      if (d === '(') {
        w.dyn = true;
        if (src[i + 2] === '(') { w.s += '$((…))'; i = skipArith(src, i + 3); continue; }
        w.s += '$(…)';
        i = parseInto(src, i + 2, ')', out, sep, depth + 1);
        continue;
      }
      if (d === '{') { w.dyn = true; w.s += '${…}'; const j = skipBraces(src, i + 2); (w.br ||= []).push(src.slice(i + 2, j - 1)); i = j; continue; }
      if (d !== undefined && /[A-Za-z_]/.test(d)) {
        w.dyn = true;
        let j = i + 1;
        while (j < n && /[A-Za-z0-9_]/.test(src[j])) j++;
        w.s += src.slice(i, j); i = j; continue;
      }
      w.s += c; i++; continue;
    }
    if (c === '`') {
      const { text, end } = readBacktick(src, i + 1);
      w.dyn = true; w.s += '`…`';
      parseInto(text, 0, null, out, sep, depth + 1);
      i = end + 1; continue;
    }
    w.s += c; i++;
  }
  return i + 1;
}

function readBacktick(src, i) {
  let j = i; let text = '';
  while (j < src.length && src[j] !== '`') {
    if (src[j] === '\\' && (src[j + 1] === '`' || src[j + 1] === '\\' || src[j + 1] === '$')) { text += src[j + 1]; j += 2; continue; }
    text += src[j]; j++;
  }
  return { text, end: j };
}

function skipArith(src, i) { // after "$((" ; returns index after the closing "))"
  let depth = 2;
  while (i < src.length && depth > 0) {
    if (src[i] === '(') depth++; else if (src[i] === ')') depth--;
    i++;
  }
  return i;
}

function skipBraces(src, i) { // after "${" ; returns index after the matching "}"
  let depth = 1;
  while (i < src.length && depth > 0) {
    if (src[i] === '{') depth++; else if (src[i] === '}') depth--;
    i++;
  }
  return i;
}

function scanExpansions(body, out, sep, depth) {
  for (let k = 0; k < body.length; k++) {
    const c = body[k];
    if (c === '\\') { k++; continue; }
    if (c === '$' && body[k + 1] === '(' && body[k + 2] !== '(') { k = parseInto(body, k + 2, ')', out, sep, depth) - 1; continue; }
    if (c === '`') { const { text, end } = readBacktick(body, k + 1); parseInto(text, 0, null, out, sep, depth); k = end; }
  }
}

