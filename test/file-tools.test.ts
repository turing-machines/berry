import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { afterHead } from '../core/registry/index.ts';

// The file pair (boot/file-edit.md, boot/file-write.md) is the machine's
// precision surgery on the computer's disk — exact strings in, one atomic
// landing out, refusals that change nothing and name their cure. These
// tests run the shipped #! bodies verbatim (the head stripped by the kind
// law's own afterHead), so the suite reddens the moment the algorithm
// drifts from its contract: the edit door's dialect (old_string,
// new_string, replace_all), all-or-nothing landing, mode preserved, the
// bounded echo of what stands.

const boot = (name: string) => afterHead(readFileSync(fileURLToPath(new URL(`../boot/${name}.md`, import.meta.url)), 'utf8'));

const scratch = mkdtempSync(join(tmpdir(), 'file-tools-'));
const EDIT = join(scratch, 'file-edit.js');
const WRITE = join(scratch, 'file-write.js');
writeFileSync(EDIT, boot('file-edit'));
writeFileSync(WRITE, boot('file-write'));

const run = (script: string, input: unknown, cwd: string) => {
    const res = spawnSync(process.execPath, [script], {
        cwd,
        input: typeof input === 'string' ? input : JSON.stringify(input),
        encoding: 'utf8',
    });
    return { status: res.status, out: res.stdout, err: res.stderr };
};

const dir = () => mkdtempSync(join(scratch, 'case-'));

test('a multi-line edit lands and the answer echoes the changed lines by number', () => {
    const cwd = dir();
    writeFileSync(join(cwd, 't.txt'), 'alpha\nbeta\ngamma\ndelta\n');
    const res = run(EDIT, { file: 't.txt', edits: [{ old_string: 'beta\ngamma', new_string: 'BETA\nGAMMA' }] }, cwd);
    assert.equal(res.status, 0, res.err);
    assert.equal(readFileSync(join(cwd, 't.txt'), 'utf8'), 'alpha\nBETA\nGAMMA\ndelta\n');
    assert.match(res.out, /1 edit\(s\), 1 replacement\(s\)/);
    assert.match(res.out, /@ edit 1 \(1 replacement\(s\)\), line 2:/, 'the echo locates the landing');
    assert.match(res.out, /2 \| BETA/, 'the echo shows the new text as it stands');
    assert.match(res.out, /1 \| alpha/, 'the echo carries context around the change');
});

test('a non-unique old_string refuses, names the count and the replace_all cure, and changes nothing', () => {
    const cwd = dir();
    writeFileSync(join(cwd, 't.txt'), 'x\nx\n');
    const res = run(EDIT, { file: 't.txt', edits: [{ old_string: 'x', new_string: 'y' }] }, cwd);
    assert.equal(res.status, 1);
    assert.match(res.err, /matches 2 places/);
    assert.match(res.err, /replace_all: true/);
    assert.equal(readFileSync(join(cwd, 't.txt'), 'utf8'), 'x\nx\n');
});

test('replace_all replaces every occurrence and the echo counts them', () => {
    const cwd = dir();
    writeFileSync(join(cwd, 't.txt'), 'x\nx\nx\n');
    const res = run(EDIT, { file: 't.txt', edits: [{ old_string: 'x', new_string: 'y', replace_all: true }] }, cwd);
    assert.equal(res.status, 0, res.err);
    assert.equal(readFileSync(join(cwd, 't.txt'), 'utf8'), 'y\ny\ny\n');
    assert.match(res.out, /3 replacement\(s\)/);
});

test('edits land all or none: a miss on the second edit leaves the first unapplied', () => {
    const cwd = dir();
    writeFileSync(join(cwd, 't.txt'), 'one\ntwo\n');
    const res = run(EDIT, { file: 't.txt', edits: [
        { old_string: 'one', new_string: '1' },
        { old_string: 'absent', new_string: 'x' },
    ] }, cwd);
    assert.equal(res.status, 1);
    assert.match(res.err, /edit 2: old_string not found/);
    assert.match(res.err, /Nothing was changed/);
    assert.equal(readFileSync(join(cwd, 't.txt'), 'utf8'), 'one\ntwo\n');
});

test('a miss whose replacement already stands says the edit likely landed earlier', () => {
    const cwd = dir();
    writeFileSync(join(cwd, 't.txt'), 'const value = REPLACED_TOKEN;\n');
    const res = run(EDIT, { file: 't.txt', edits: [{ old_string: 'ORIGINAL_TOKEN', new_string: 'REPLACED_TOKEN' }] }, cwd);
    assert.equal(res.status, 1);
    assert.match(res.err, /new_string already stands in the file/);
});

test('dollar patterns in new_string land literally, and the mode survives the rewrite', () => {
    const cwd = dir();
    const file = join(cwd, 't.sh');
    writeFileSync(file, 'echo TOKEN\n');
    chmodSync(file, 0o755);
    const res = run(EDIT, { file: 't.sh', edits: [{ old_string: 'TOKEN', new_string: '$& $1 ${x}' }] }, cwd);
    assert.equal(res.status, 0, res.err);
    assert.equal(readFileSync(file, 'utf8'), 'echo $& $1 ${x}\n');
    assert.equal(statSync(file).mode & 0o777, 0o755);
});

test('an empty new_string deletes, and the echo says so', () => {
    const cwd = dir();
    writeFileSync(join(cwd, 't.txt'), 'keep\ndrop\nkeep\n');
    const res = run(EDIT, { file: 't.txt', edits: [{ old_string: 'drop\n', new_string: '' }] }, cwd);
    assert.equal(res.status, 0, res.err);
    assert.equal(readFileSync(join(cwd, 't.txt'), 'utf8'), 'keep\nkeep\n');
    assert.match(res.out, /deletion/);
});

test('unreadable stdin and a missing file refuse with the cure, never a stack', () => {
    const cwd = dir();
    const bad = run(EDIT, 'not json', cwd);
    assert.equal(bad.status, 1);
    assert.match(bad.err, /does not read as JSON/);
    const gone = run(EDIT, { file: 'absent.txt', edits: [{ old_string: 'a', new_string: 'b' }] }, cwd);
    assert.equal(gone.status, 1);
    assert.match(gone.err, /file-write creates new files/);
});

test('file-write lands a whole file, parents included, and append appends', () => {
    const cwd = dir();
    const res = run(WRITE, { file: 'deep/nested/out.md', content: '# Title\n\n`a > b && c`\n' }, cwd);
    assert.equal(res.status, 0, res.err);
    assert.equal(readFileSync(join(cwd, 'deep/nested/out.md'), 'utf8'), '# Title\n\n`a > b && c`\n');
    assert.match(res.out, /written/);
    const more = run(WRITE, { file: 'deep/nested/out.md', content: 'tail\n', append: true }, cwd);
    assert.equal(more.status, 0, more.err);
    assert.match(readFileSync(join(cwd, 'deep/nested/out.md'), 'utf8'), /tail\n$/);
    assert.match(more.out, /appended/);
});

test('an overwrite keeps the standing mode, and a content-less call refuses', () => {
    const cwd = dir();
    mkdirSync(join(cwd, 'd'));
    const file = join(cwd, 'd', 'run.sh');
    writeFileSync(file, 'old\n');
    chmodSync(file, 0o700);
    const res = run(WRITE, { file: 'd/run.sh', content: 'new\n' }, cwd);
    assert.equal(res.status, 0, res.err);
    assert.equal(statSync(file).mode & 0o777, 0o700);
    assert.equal(readFileSync(file, 'utf8'), 'new\n');
    const bare = run(WRITE, { file: 'd/run.sh' }, cwd);
    assert.equal(bare.status, 1);
    assert.match(bare.err, /"content" carries the whole file body/);
});

test('~ means the home, and the answer names the RESOLVED absolute path — nobody guesses where a write landed', () => {
    // observed live: "~/hello-world/index.html" resolved literally
    // minted a directory NAMED "~" on the ground, the answer echoed
    // the raw input, and the agent hunted the file the tool swore was
    // written — then stood a server over an empty directory.
    const home = dir();
    const env = { ...process.env, HOME: home };
    const wrote = spawnSync(process.execPath, [WRITE], {
        cwd: dir(),
        input: JSON.stringify({ file: '~/site/index.html', content: 'grounded\n' }),
        encoding: 'utf8',
        env,
    });
    assert.equal(wrote.status, 0, wrote.stderr);
    assert.equal(readFileSync(join(home, 'site/index.html'), 'utf8'), 'grounded\n');
    assert.match(wrote.stdout, new RegExp(`file-write: ${home}/site/index\\.html`), 'the answer speaks the resolved absolute path');
    assert.throws(() => statSync(join(home, '~')), 'no literal "~" directory is ever minted');
    const edited = spawnSync(process.execPath, [EDIT], {
        cwd: dir(),
        input: JSON.stringify({ file: '~/site/index.html', edits: [{ old_string: 'grounded', new_string: 'edited' }] }),
        encoding: 'utf8',
        env,
    });
    assert.equal(edited.status, 0, edited.stderr);
    assert.match(edited.stdout, new RegExp(`file-edit: ${home}/site/index\\.html`));
    assert.equal(readFileSync(join(home, 'site/index.html'), 'utf8'), 'edited\n');
});

test('a relative write answers with the absolute path it landed at', () => {
    const cwd = dir();
    const res = run(WRITE, { file: 'notes/a.txt', content: 'x' }, cwd);
    assert.equal(res.status, 0, res.err);
    assert.match(res.out, new RegExp(`file-write: ${cwd}/notes/a\\.txt — 1 bytes written`));
});
