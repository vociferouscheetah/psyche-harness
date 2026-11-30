/**
 * vault.js — the one frontmatter reader and the one Obsidian link builder that
 * every vault route shares. Pure functions over strings: this module binds no
 * filesystem primitive, so importing it cannot make a read-only route write.
 */

import { basename } from 'node:path';

/** A YAML scalar: `"…"` is JSON-decoded, `'…'` unquoted, `true`/`false` are booleans, the rest is trimmed text. */
function scalar(raw) {
  const v = raw.trim();
  if (v === 'true' || v === 'false') return v === 'true';
  const q = v[0];
  if (v.length < 2 || (q !== '"' && q !== "'") || !v.endsWith(q)) return v;
  if (q === '"') {
    try {
      return JSON.parse(v);
    } catch {
      /* not JSON: the text between the quotes */
    }
  }
  return v.slice(1, -1);
}

/**
 * The leading `---` block (after an optional BOM), closed by the next line that
 * reads `---`. Top-level `key: value` scalars only, and deliberately not YAML: the
 * Ledger splices inside this block by offset and must never re-serialize it.
 * `start`/`end` are offsets into the ORIGINAL text, BOM included, spanning both
 * fences. A note without one reads as `{ present: false, front: {} }`.
 */
export function readFrontmatter(text) {
  const none = { present: false, front: {}, start: 0, end: 0 };
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const open = /^---\r?\n/.exec(text.slice(start));
  if (!open) return none;
  const front = {};
  let i = start + open[0].length;
  while (i < text.length) {
    let j = text.indexOf('\n', i);
    j = j < 0 ? text.length : j + 1;
    const line = text.slice(i, j).replace(/\r?\n$/, '');
    if (line.trim() === '---') return { present: true, front, start, end: j };
    const m = /^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/.exec(line);
    if (m) front[m[1]] = scalar(m[2]);
    i = j;
  }
  return none;
}

/**
 * obsidian://open for a vault-relative note, `.md` optional. Obsidian keys a
 * vault by its folder name, so the vault is named by `basename(root)`.
 */
export function obsidianUri(root, file, anchor = '') {
  const note = String(file).replace(/\\/g, '/').replace(/\.md$/i, '');
  return `obsidian://open?vault=${encodeURIComponent(basename(root))}&file=${encodeURIComponent(anchor ? `${note}#${anchor}` : note)}`;
}
