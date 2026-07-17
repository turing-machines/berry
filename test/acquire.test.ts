import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FsStore } from '../adapters/store-fs/index.ts';

// The acquire door — the TREE as the unit of adoption (CANON §14): a
// volume from the world binds WHOLE and VERBATIM under ONE name — a
// machine-written manifest over content addresses, files keeping their
// own names, heads and neighbours. Names are views: lookup by path,
// mount materializes the tree, promotion is a deliberate record(ref).
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { Machine } = await import('../machine/index.ts');
const { drive, scratch } = await import('./harness.ts');
const { BIND } = await import('../core/store/index.ts');
const { treeOf } = await import('../core/registry/index.ts');

const say = (name: string, input: any) => `stub:${name} ${JSON.stringify(input)}`;
const contextOf = (machine: any) =>
    machine.agents
        .get(machine.fg)
        .m.read()
        .map((message: any) =>
            typeof message.content === 'string'
                ? message.content
                : message.content
                      .map((block: any) => (block.type === 'text' ? block.text : block.type === 'tool_result' ? String(block.content) : ''))
                      .join('\n'),
        )
        .join('\n');

// The tree on disk — the ecosystem's own shape, served by a fake
// computer: a SKILL.md whose head names something ELSE than its file
// (the upstream convention), a #! server beside its template (the
// sibling link), a binary asset.
const FILES: Record<string, Buffer> = {
    '/work/s-volumes/superpowers/skills/brainstorming/SKILL.md': Buffer.from(
        '---\nname: brainstorming\ndescription: turn ideas into designs.\n---\n# Brainstorming\nAsk one question at a time.',
    ),
    '/work/s-volumes/superpowers/skills/brainstorming/scripts/server.cjs': Buffer.from(
        "#!/usr/bin/env node\nconst fs = require('fs');\nconst path = require('path');\nprocess.stdout.write(fs.readFileSync(path.join(__dirname, 'frame.html'), 'utf8'));\n",
    ),
    '/work/s-volumes/superpowers/skills/brainstorming/scripts/frame.html': Buffer.from('<!DOCTYPE html><title>frame</title>'),
    '/work/s-volumes/superpowers/skills/brainstorming/logo.png': Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.from('fake-png-bytes'),
    ]),
};
const computer = {
    // the real adapters guess by extension (adapters/std readBlob) and
    // fall to octet-stream on the unknown — the fake mirrors that
    read: async (path: string) =>
        FILES[path] ? { data: FILES[path].toString('base64'), media_type: path.endsWith('.md') ? 'text/markdown' : 'application/octet-stream' } : null,
};
const ROOT = '/work/s-volumes/superpowers/skills/brainstorming';
const TREE = ['SKILL.md', 'scripts/server.cjs', 'scripts/frame.html', 'logo.png'];
const ACQUIRE = say('acquire', { volume: 'brainstorm', root: ROOT, files: TREE });

test('a tree adopts whole: ONE name, the manifest, every byte by content address, the journal row', async () => {
    const path = await scratch();
    const { machine } = await drive(Machine, {
        store: new FsStore(path),
        computer,
        input: ACQUIRE,
        lines: [say('lookup', { name: '/registry' }), 'done'],
    });
    const context = contextOf(machine);
    assert.match(context, /acquired volume "brainstorm"@v1 — a TREE of 4 file\(s\)/);
    // the door echoes the adopted SKILL.md head — the exact index line
    // for a SKILLS section, the name mismatch named (adoption never
    // rewrites; the echo only reads)
    assert.match(context, /The tree carries SKILL\.md \(its head names "brainstorming" while the volume stands as "brainstorm"/);
    assert.match(context, /its index line for a SKILLS section, verbatim: "brainstorming — turn ideas into designs\."/);
    // ONE name on the shelf — the tree never flattens into members
    assert.equal(machine.registry.names.filter((name: string) => name.startsWith('brainstorm')).length, 1);
    const binding = machine.registry.lookup('brainstorm');
    assert.equal(binding.volume, 'brainstorm');
    assert.match(binding.blob, /^sha256:/);
    // the manifest is the carrier: resolve answers live, and it parses
    const entries = treeOf(machine.read('brainstorm'))!;
    assert.equal(entries.length, 4);
    assert.deepEqual(entries.map(entry => entry.path).sort(), [...TREE].sort());
    // VERBATIM: the upstream head naming "brainstorming" ≠ file name is
    // NOT a refusal — adoption never demands surgery
    assert.ok(entries.find(entry => entry.path === 'SKILL.md'));
    // bytes typed by the ingest rule: the #! server is TEXT, the png is media
    assert.equal(entries.find(entry => entry.path === 'scripts/server.cjs')!.media_type, 'text/plain');
    assert.equal(entries.find(entry => entry.path === 'logo.png')!.media_type, 'image/png');
    // the journal: one BIND row carries the volume stamp and the manifest blob
    const records = readFileSync(path, 'utf8').trim().split('\n').map((line: string) => JSON.parse(line));
    const binds = records.filter((record: any) => record.kind === BIND && record.volume === 'brainstorm');
    assert.equal(binds.length, 1);
    assert.equal(binds[0].blob, binding.blob);
});

test('lookup by path — names are views over the tree: a text member renders, a media member rides its label, a miss lists the way', async () => {
    const { machine } = await drive(Machine, {
        store: new FsStore(await scratch()),
        computer,
        input: ACQUIRE,
        lines: [
            say('lookup', { name: 'brainstorm/SKILL.md' }),
            say('lookup', { name: 'brainstorm/logo.png' }),
            say('lookup', { name: 'brainstorm/nope.md' }),
            'done',
        ],
    });
    const context = contextOf(machine);
    assert.match(context, /--- brainstorm\/SKILL\.md — text\/markdown, a member of tree "brainstorm"@v1 ---/);
    assert.match(context, /name: brainstorming/, 'the member body arrives verbatim, upstream head intact');
    assert.match(context, /\[image sha256:[0-9a-f]{64} · image\/png\] — brainstorm\/logo\.png, a tree member/);
    assert.match(context, /\[no "nope\.md" in tree "brainstorm" — lookup\("brainstorm"\) lists its files\]/);
});

test('mount materializes the tree whole: siblings intact, a #! member executable — the runtime runs as its author laid it out', async () => {
    const { HostComputer } = await import('../adapters/computer-host/index.ts');
    const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    // a REAL tree on the host disk: a #! script that reads its SIBLING
    const root = join(await mkdtemp(join(tmpdir(), 'ratchet-tree-')), 'skill');
    await mkdir(join(root, 'scripts'), { recursive: true });
    await writeFile(join(root, 'scripts', 'run.sh'), '#!/bin/sh\ncat "$(dirname "$0")/data.txt"\n');
    await writeFile(join(root, 'scripts', 'data.txt'), 'sibling bytes alive');
    const { machine } = await drive(Machine, {
        store: new FsStore(await scratch()),
        computer: new HostComputer(),
        input: say('acquire', { volume: 'kit', root, files: ['scripts/run.sh', 'scripts/data.txt'] }),
        lines: [say('exec', { command: 'mnt/kit/scripts/run.sh', mount: ['kit'] }), 'done'],
    });
    const context = contextOf(machine);
    assert.match(context, /sibling bytes alive/, 'the mounted #! ran and found its sibling by relative path');
    // the mount's ADDRESS and LIFETIME ride the answer: the farm lives
    // in the call's own cwd for that call alone — the projection's law,
    // said where the mount rode
    assert.match(context, /mount landed at mnt\/<name> under this call's OWN cwd, for THIS call alone/);
    assert.match(context, /the farm is torn down when the call ends/);
});

test('the walls: paths stay inside the tree, the ONE name is owned, a missing file refuses everything', async () => {
    const path = await scratch();
    const { machine } = await drive(Machine, {
        store: new FsStore(path),
        computer,
        input: say('acquire', { volume: 'brainstorm', root: ROOT, files: ['../escape.md'] }),
        lines: [
            say('acquire', { volume: 'brainstorm', root: ROOT, files: [...TREE, 'missing.md'] }),
            say('record', { name: 'held', body: 'my local notes' }),
            say('acquire', { volume: 'held', root: ROOT, files: TREE }),
            'done',
        ],
    });
    const context = contextOf(machine);
    assert.match(context, /a member path is RELATIVE to root, inside the tree/);
    assert.match(context, /could not read .*missing\.md/);
    assert.match(context, /"held" already stands as local work/);
    assert.equal(machine.registry.lookup('brainstorm'), null, 'nothing bound: the tree lands whole or not at all');
    assert.equal(machine.registry.lookup('held').volume, undefined, 'the local record stands untouched');
});

test('the tree survives the power boundary: the manifest refills, a member reads and mounts from the archive alone', async () => {
    const path = await scratch();
    await drive(Machine, {
        store: new FsStore(path),
        computer,
        input: ACQUIRE,
        lines: ['done'],
    });
    // the next life: no computer that can read the checkout — the tree
    // must answer from the archive (the disk was only its cache)
    const { machine } = await drive(Machine, {
        store: new FsStore(path),
        input: say('lookup', { name: 'brainstorm/scripts/server.cjs' }),
        lines: ['done'],
    });
    assert.equal(machine.registry.lookup('brainstorm').volume, 'brainstorm');
    assert.match(contextOf(machine), /#!\/usr\/bin\/env node/, 'the member body rehydrated off the archive');
});

test('update is a new manifest: re-acquire binds v2, the old tree answers its pin forever', async () => {
    const { machine } = await drive(Machine, {
        store: new FsStore(await scratch()),
        computer,
        input: ACQUIRE,
        lines: [say('acquire', { volume: 'brainstorm', root: ROOT, files: TREE.slice(0, 2) }), 'done'],
    });
    assert.equal(machine.registry.lookup('brainstorm').version, 2);
    assert.equal(treeOf(machine.read('brainstorm'))!.length, 2, 'the fresh pull is the new truth');
    const pinned = machine.registry.lookup('brainstorm', 1);
    assert.equal(pinned.version, 1, 'the first edition still answers its pin');
});

test('promotion is deliberate: a member ref recorded as a NAME stands on its own line, no copy', async () => {
    const path = await scratch();
    const { machine } = await drive(Machine, {
        store: new FsStore(path),
        computer,
        input: ACQUIRE,
        lines: ['done'],
    });
    const entries = treeOf(machine.read('brainstorm'))!;
    const skill = entries.find(entry => entry.path === 'SKILL.md')!;
    // the wild spelling: a manifest line re-typed WITHOUT its sha256:
    // prefix — the naming act canonicalizes, or the plane's ref dialect
    // fractures (isBlobRef and mount refuse a bare hex)
    const { machine: second } = await drive(Machine, {
        store: new FsStore(path),
        computer,
        input: say('record', { name: 'brainstorming', ref: skill.ref.replace(/^sha256:/, '') }),
        lines: ['done'],
    });
    const promoted = second.registry.lookup('brainstorming');
    assert.equal(promoted.blob, skill.ref, 'the same bytes, the canonical spelling — a view, never a copy');
    assert.match(second.read('brainstorming'), /Ask one question at a time/);
});

test('an edit aimed at a tree MEMBER names the two real paths — materialize, or promote by ref', async () => {
    // observed live: "nothing recorded" sent the model re-recording
    // upstream bytes; the refusal must teach §14 instead — adopted
    // bytes stay upstream's, a local change is a copy or a promotion
    const { machine } = await drive(Machine, {
        store: new FsStore(await scratch()),
        computer,
        input: ACQUIRE,
        lines: [say('edit', { name: 'brainstorm/scripts/server.cjs', edits: [{ old_string: 'fs', new_string: 'io' }] }), 'done'],
    });
    const context = contextOf(machine);
    assert.match(context, /"brainstorm\/scripts\/server\.cjs" is a tree MEMBER, not a record/);
    assert.match(context, /materialize the tree into a workspace/);
    assert.match(context, /record\(<new-name>, ref:/);
});

test('the tree wall: record and edit over a VOLUME manifest refuse — notes ride their own name, retire-then-record replaces deliberately', async () => {
    // observed live: install notes recorded straight over a fresh
    // volume hid its manifest (lookup answered the notes, the members
    // went unlisted), and undoing it cost a retire/re-acquire dance —
    // the wall names the cure at the act instead
    const { machine } = await drive(Machine, {
        store: new FsStore(await scratch()),
        computer,
        input: ACQUIRE,
        lines: [
            say('record', { name: 'brainstorm', body: 'my install notes over the manifest' }),
            say('edit', { name: 'brainstorm', edits: [{ old_string: 'a TREE', new_string: 'my tree' }] }),
            'done',
        ],
    });
    const context = contextOf(machine);
    assert.match(context, /record refused: "brainstorm" is a VOLUME/);
    assert.match(context, /record\("brainstorm-notes", …\)/, 'the notes cure is named');
    assert.match(context, /retire\("brainstorm"\), then record/, 'the deliberate replacement is the two-act');
    assert.match(context, /edit refused: "brainstorm" is a VOLUME/);
    assert.match(context, /machine-authored manifest/);
    // nothing bound over it: the manifest still resolves as the tree
    const entries = treeOf(machine.read('brainstorm'))!;
    assert.equal(entries.length, 4, 'the tree still answers whole');
    assert.equal(machine.registry.lookup('brainstorm').volume, 'brainstorm');
});
