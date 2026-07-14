---
name: file-write
description: Writes a whole file on the computer's disk from the call's content string — missing parent directories are created, the write lands atomically, append true appends instead of replacing. Use when creating or replacing a file whose content would need shell escaping through echo or a heredoc. Registry records are a different plane — record(name, body) serves those; an in-place change is file-edit's.
inputSchema:
  type: object
  required:
    - file
    - content
  properties:
    file:
      type: string
      description: path of the file to write, absolute or relative to the call's cwd
    content:
      type: string
      description: the whole file body, verbatim
    append:
      type: boolean
      description: append to the file instead of replacing it
metadata:
  identity: file-write/1
---
#!/usr/bin/env node
// file-write — a whole file landed from the call's typed input: no
// echo, no heredoc, no escaping. Parents are created, the write is
// atomic (an existing file keeps its mode), append rides the native
// appender. The registry is a different plane: a text meant to live
// under a NAME goes through record(name, body), never through a path.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

function refuse(msg) { console.error(`file-write: ${msg}`); process.exit(1); }

let input;
try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { refuse('stdin does not read as JSON — the call feeds {file, content, append?} as one object'); }
const file = String(input.file ?? '').trim();
if (file === '') refuse('no file named — "file" carries the path to write');
if (typeof input.content !== 'string') refuse('no content — "content" carries the whole file body as one string');

const target = path.resolve(file);
try { fs.mkdirSync(path.dirname(target), { recursive: true }); } catch (err) { refuse(`cannot create parents for ${file} — ${String(err?.message ?? err)}`); }

try {
    if (input.append === true) {
        fs.appendFileSync(target, input.content);
    } else {
        let mode;
        try { mode = fs.statSync(target).mode; } catch { /* a new file takes the default mode */ }
        const tmp = path.join(path.dirname(target), `.file-write.${process.pid}.tmp`);
        try {
            fs.writeFileSync(tmp, input.content, mode === undefined ? {} : { mode });
            fs.renameSync(tmp, target);
        } catch (err) {
            try { fs.unlinkSync(tmp); } catch { /* the temp never landed */ }
            throw err;
        }
    }
} catch (err) { refuse(`${file} unwritable — ${String(err?.message ?? err)}`); }
console.log(`file-write: ${file} — ${Buffer.byteLength(input.content)} bytes ${input.append === true ? 'appended' : 'written'}`);
