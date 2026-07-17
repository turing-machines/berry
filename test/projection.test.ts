import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DiskProjection } from '../adapters/std/index.ts';
import { HostComputer } from '../adapters/computer-host/index.ts';

// The disk projection's law, held by mechanism: machine bytes touch a
// computer's disk as the ADDRESSED PLANE (cas/<ref>, read-only,
// standing — an address cannot go stale) and as PER-CALL FARMS (bin/,
// mnt/ in the call's cwd, entry modes preserved, refcounted, torn down
// with the call). The ghost these tests redden on was observed live: a
// stale mount served an OLD version after a re-acquire, and the model
// recorded a false law it learned from the ghost.

const scratch = () => mkdtempSync(join(tmpdir(), 'projection-'));
const REF = 'sha256:' + 'ab'.repeat(32);
const B64 = Buffer.from('the addressed bytes').toString('base64');

test('the plane: a blob lands under its address, read-only, once — the second ensure is the dedup', async () => {
    const plane = new DiskProjection(join(scratch(), 'cas'));
    const file = await plane.ensure(REF, B64);
    assert.equal(file, join(plane.dir, 'sha256-' + 'ab'.repeat(32)));
    assert.equal(readFileSync(file, 'utf8'), 'the addressed bytes');
    assert.equal(statSync(file).mode & 0o777, 0o444);
    const again = await plane.ensure(REF, B64);
    assert.equal(again, file);
});

test('the farm lives exactly one call: planted with modes, torn down whole, the work untouched', async () => {
    const dir = scratch();
    const plane = new DiskProjection(join(dir, 'cas'));
    const cwd = join(dir, 's-work');
    mkdirSync(cwd, { recursive: true });
    writeFileSync(join(cwd, 'mine.txt'), 'the work owns this');
    const unfarm = await plane.plant(cwd, [
        { path: 'mnt/kit/scripts/run.sh', data: '#!/bin/sh\necho hi', mode: 0o700 },
        { path: 'mnt/kit/data.txt', data: 'sibling' },
        { path: 'bin/tool', data: '#!/bin/sh\n', mode: 0o700 },
    ]);
    assert.equal(statSync(join(cwd, 'mnt/kit/scripts/run.sh')).mode & 0o777, 0o700);
    assert.equal(readFileSync(join(cwd, 'mnt/kit/data.txt'), 'utf8'), 'sibling');
    await unfarm();
    assert.equal(existsSync(join(cwd, 'mnt')), false, 'the farm root leaves no skeleton');
    assert.equal(existsSync(join(cwd, 'bin')), false);
    assert.equal(readFileSync(join(cwd, 'mine.txt'), 'utf8'), 'the work owns this', 'the work stays');
});

test('concurrent calls of one session share one farm: the refcount holds the file until the last teardown', async () => {
    const dir = scratch();
    const plane = new DiskProjection(join(dir, 'cas'));
    const cwd = join(dir, 's-shared');
    mkdirSync(cwd, { recursive: true });
    const entry = [{ path: 'mnt/tool.txt', data: 'shared bytes' }];
    const first = await plane.plant(cwd, entry);
    const second = await plane.plant(cwd, entry);
    await first();
    assert.equal(readFileSync(join(cwd, 'mnt/tool.txt'), 'utf8'), 'shared bytes', 'the second call still holds the farm');
    await second();
    assert.equal(existsSync(join(cwd, 'mnt')), false, 'the last teardown removes it');
});

test('an entry that knows its ref lands on the plane too — the standing addressed spelling', async () => {
    const dir = scratch();
    const plane = new DiskProjection(join(dir, 'cas'));
    const cwd = join(dir, 'c1');
    mkdirSync(cwd, { recursive: true });
    const unfarm = await plane.plant(cwd, [{ path: 'mnt/doc.pdf', data: B64, encoding: 'base64', ref: REF }]);
    await unfarm();
    assert.equal(existsSync(join(cwd, 'mnt')), false, 'the farm died with the call');
    assert.equal(readFileSync(join(plane.dir, 'sha256-' + 'ab'.repeat(32)), 'utf8'), 'the addressed bytes', 'the plane stands');
});

test('the boot sweep clears farm roots of a crashed life and nothing else', async () => {
    const workspace = scratch();
    mkdirSync(join(workspace, 'mnt/ghost'), { recursive: true });
    writeFileSync(join(workspace, 'mnt/ghost/stale.txt'), 'a life that never tore down');
    mkdirSync(join(workspace, 'bin'), { recursive: true });
    writeFileSync(join(workspace, 'notes.md'), 'the work');
    await DiskProjection.sweep(workspace);
    assert.equal(existsSync(join(workspace, 'mnt')), false);
    assert.equal(existsSync(join(workspace, 'bin')), false);
    assert.equal(readFileSync(join(workspace, 'notes.md'), 'utf8'), 'the work');
});

test('THE GHOST IS DEAD: a later call on the same ground sees no farm from an earlier one', async () => {
    const computer = new HostComputer();
    const mounted = await computer.exec('#!/bin/sh\ncat mnt/ghost-kit/note.txt', {
        volume: [{ path: 'mnt/ghost-kit/note.txt', data: 'v1 bytes' }],
    });
    assert.equal(mounted.exit, 0);
    assert.match(mounted.out, /v1 bytes/, 'the farm answers inside its own call');
    // the assert is scoped to THIS test's own plant: the ground is one
    // shared home, and a parallel test file's farm may stand beside it
    const later = await computer.exec('#!/bin/sh\ntest ! -e mnt/ghost-kit && echo NO-FARM');
    assert.match(later.out + later.err, /NO-FARM/, 'the farm is gone for the next call — nothing stale can stand');
});

test('the adapter tells the plane on its surface', () => {
    const computer = new HostComputer();
    assert.equal(typeof computer.cas, 'string');
    assert.ok(computer.cas.length > 0);
});
