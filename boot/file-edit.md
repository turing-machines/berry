---
name: file-edit
description: Applies exact in-place replacements to a file on the computer's disk — each old_string must match the file verbatim (whitespace included) and exactly once unless replace_all is true; edits apply in order and land atomically, all or none, and the answer echoes the changed lines so the result needs no re-read. Use when changing a file's contents in place, especially multi-line edits where sed or heredoc quoting breaks. Registry records are a different plane — edit(name) serves those; a whole new file is file-write's.
inputSchema:
  type: object
  required:
    - file
    - edits
  properties:
    file:
      type: string
      description: path of the file to edit — absolute, relative to the call's cwd (the ground), or ~/… for the home; the answer names the RESOLVED absolute path
    edits:
      type: array
      description: applied in order, in memory — the file is rewritten once; all edits land or none do
      items:
        type: object
        required:
          - old_string
          - new_string
        properties:
          old_string:
            type: string
            description: exact text to replace, whitespace and indentation included — copy it from the file, never from memory
          new_string:
            type: string
            description: the replacement text; empty deletes the old text
          replace_all:
            type: boolean
            description: replace every occurrence — without it a non-unique old_string refuses
metadata:
  identity: file-edit/1
---
#!/usr/bin/env node
// file-edit — precision surgery on the computer's disk: exact strings
// in, ONE atomic rewrite out. Edits apply in order against the text in
// memory and the file lands whole or not at all, mode preserved. The
// dialect is the edit door's own — old_string, new_string, replace_all
// — one spelling for surgery on either plane. The answer echoes a
// bounded window of the changed lines, so the caller sees what landed
// without a re-read. A refusal changes NOTHING and names its cure — a
// miss means the file differs from the caller's memory of it: read the
// real bytes, copy them verbatim, call again (and when the replacement
// already stands in the file, the refusal says so: the edit likely
// landed in an earlier call). The registry is a different plane:
// records live behind edit(name), never behind a path.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

function refuse(msg) { console.error(`file-edit: ${msg}`); process.exit(1); }

let input;
try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { refuse('stdin does not read as JSON — the call feeds {file, edits} as one object'); }
const named = String(input.file ?? '').trim();
if (named === '') refuse('no file named — "file" carries the path to edit');
const edits = Array.isArray(input.edits) && input.edits.length > 0 ? input.edits : null;
if (edits === null) refuse('no edits — "edits" carries [{old_string, new_string, replace_all?}, …]');

// ~ means the home, the shell's own reading (file-write's exact seam);
// every message speaks the RESOLVED absolute path — the one address
// the file answers at, so nobody guesses where a relative edit landed
const home = process.env.HOME || require('node:os').homedir();
const target = path.resolve(named === '~' ? home : named.startsWith('~/') ? path.join(home, named.slice(2)) : named);

let text;
try { text = fs.readFileSync(target, 'utf8'); } catch (err) {
    refuse(err?.code === 'ENOENT' ? `${target} does not exist — file-write creates new files` : `${target} unreadable — ${String(err?.message ?? err)}`);
}

const applied = [];
edits.forEach((edit, i) => {
    const oldStr = edit?.old_string;
    const newStr = edit?.new_string;
    if (typeof oldStr !== 'string' || oldStr === '' || typeof newStr !== 'string') refuse(`edit ${i + 1} malformed — old_string (non-empty string) and new_string (string) are both required; nothing was changed`);
    if (oldStr === newStr) refuse(`edit ${i + 1} replaces old_string with itself — nothing to do; nothing was changed`);
    const hits = text.split(oldStr).length - 1;
    if (hits === 0) {
        const landed = newStr.length >= 8 && text.includes(newStr) ? ' Yet new_string already stands in the file — the edit likely landed in an earlier call; read the file before retrying.' : '';
        refuse(`edit ${i + 1}: old_string not found in ${target} — the file differs from your memory of it; read the exact text (whitespace included) and copy it verbatim. Nothing was changed.${landed}`);
    }
    if (hits > 1 && edit.replace_all !== true) refuse(`edit ${i + 1}: old_string matches ${hits} places in ${target} — extend it with surrounding lines until unique, or pass replace_all: true to replace every one. Nothing was changed`);
    text = text.split(oldStr).join(newStr);
    applied.push({ hits, newStr });
});

// one atomic landing: a neighbor sees the old file or the new, never a half
const mode = fs.statSync(target).mode;
const tmp = path.join(path.dirname(target), `.file-edit.${process.pid}.tmp`);
try {
    fs.writeFileSync(tmp, text, { mode });
    fs.renameSync(tmp, target);
} catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* the temp never landed */ }
    refuse(`${target} unwritable — ${String(err?.message ?? err)}; nothing was changed`);
}

// the echo: a bounded window of the changed lines per edit, located in
// the FINAL text — what actually stands, not what was intended. Caps
// keep the answer inside the call's output budget: 2 context lines
// around at most 6 new lines per edit, at most 4 edits detailed.
const total = applied.reduce((sum, a) => sum + a.hits, 0);
const lines = text.split('\n');
const out = [`file-edit: ${target} — ${edits.length} edit(s), ${total} replacement(s)`];
applied.slice(0, 4).forEach((a, i) => {
    if (a.newStr === '') { out.push(`@ edit ${i + 1}: deletion (${a.hits} site(s))`); return; }
    const idx = text.indexOf(a.newStr);
    if (idx === -1) { out.push(`@ edit ${i + 1}: rewritten by a later edit`); return; }
    const lineNo = text.slice(0, idx).split('\n').length;
    const newCount = a.newStr.split('\n').length;
    const shown = Math.min(newCount, 6);
    const from = Math.max(1, lineNo - 2);
    const to = Math.min(lines.length, lineNo + shown - 1 + 2);
    out.push(`@ edit ${i + 1} (${a.hits} replacement(s)), line ${lineNo}:`);
    for (let n = from; n <= to; n++) out.push(`  ${String(n).padStart(4)} | ${lines[n - 1]}`);
    if (newCount > shown) out.push(`       … (+${newCount - shown} more new line(s))`);
});
if (applied.length > 4) out.push(`(+${applied.length - 4} more edit(s) applied)`);
console.log(out.join('\n'));
