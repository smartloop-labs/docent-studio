// A reply's markdown as plain text to read aloud: code and tables are left
// out (they don't read well), links and emphasis keep only their words, and a
// heading or list item without closing punctuation gets a full stop so the
// voice pauses after it. Blank lines stay: Kokoro pauses longer there.

function toSpeakable(markdown) {
  const lines = String(markdown ?? '')
    .replace(/\r\n?/g, '\n')
    // Fenced code blocks, whole.
    .replace(/^\s*(```|~~~)[^\n]*\n[\s\S]*?(^\s*\1\s*$|$(?![\s\S]))/gm, '\n')
    .split('\n');

  const out = [];
  for (const raw of lines) {
    let line = raw.trim();
    // Tables and rules.
    if (/^\|.*\|$/.test(line) || /^(-{3,}|\*{3,}|_{3,})$/.test(line)) continue;
    let marked = false;
    line = line
      .replace(/^#{1,6}\s+/, () => { marked = true; return ''; })
      .replace(/^>\s?/, '')
      .replace(/^([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, () => { marked = true; return ''; });
    line = line
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, '')
      .replace(/<[^>]+>/g, '')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/(\*\*|__)(.+?)\1/g, '$2')
      .replace(/(\*|_)(.+?)\1/g, '$2')
      .replace(/~~(.+?)~~/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (marked && line && !/[.!?:;]$/.test(line)) line += '.';
    out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

module.exports = { toSpeakable };
