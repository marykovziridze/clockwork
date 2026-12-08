// Removes // and /* */ comments from JavaScript source and blanks the text of strings (keeping the code inside ${...}),
// so only names used as code are left: a name after "https://" in a string is still seen, a word inside a string is
// not. Regex literals are kept. Used by the build checks; not a full parser.
export function stripComments(src) {
  let out = '', i = 0, prev = '';
  const regexCanStart = () => /[(,=:[!&|?{};+\-*%<>~^]$|^$|\b(return|typeof|case|in|of|void|delete|new)$/.test(prev.trimEnd());
  while (i < src.length) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 2; out += ' '; continue; }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1, depth = 0;
      while (j < src.length) {
        if (src[j] === '\\') { j += 2; continue; }
        if (c === '`' && src[j] === '$' && src[j + 1] === '{') { depth++; j += 2; continue; }
        if (c === '`' && depth && src[j] === '}') { depth--; j++; continue; }
        if (!depth && src[j] === c) break;
        j++;
      }
      out += c === '`' ? '`' + keepExpressions(src.slice(i + 1, j)) + '`' : c + c;
      prev = 'x'; i = j + 1; continue;
    }
    if (c === '/' && regexCanStart()) {
      let j = i + 1, cls = false;
      while (j < src.length && src[j] !== '\n') {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '[') cls = true; else if (src[j] === ']') cls = false; else if (src[j] === '/' && !cls) break;
        j++;
      }
      out += src.slice(i, j + 1); prev = 'x'; i = j + 1; continue;
    }
    out += c; prev = (prev + c).slice(-12); i++;
  }
  return out;
}

// The code inside ${...} of a template literal's text, itself stripped; the literal text between is dropped.
function keepExpressions(t) {
  let out = '', i = 0;
  while (i < t.length) {
    if (t[i] === '\\') { i += 2; continue; }
    if (t[i] === '$' && t[i + 1] === '{') {
      let j = i + 2, depth = 1;
      while (j < t.length && depth) { if (t[j] === '{') depth++; else if (t[j] === '}') depth--; j++; }
      out += ' ' + stripComments(t.slice(i + 2, j - 1)) + ' '; i = j; continue;
    }
    i++;
  }
  return out;
}
