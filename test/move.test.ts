import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FsStore } from '../adapters/store-fs/index.ts';
import { SignedStore } from '../adapters/store-sign/index.ts';
import { ShreddedStore } from '../adapters/store-shred/index.ts';

// The mover is a wire: a signed, shredded archive travels VERBATIM and
// the copy still answers for itself — the chain verifies, the keys
// (which never travel through the port) still open it, the tombstones
// stay tombstones.
test('move: a signed shredded archive travels whole, fs to fs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ratchet-move-'));
    const from = join(dir, 'a.jsonl');
    const to = join(dir, 'b.jsonl');
    const sign = join(dir, 'sign');
    const keys = join(dir, 'keys');

    const source = new ShreddedStore(new SignedStore(new FsStore(from), { keys: sign }), { keys });
    await source.append({ kind: 'spawn', agent: 1, system: 'init', episode: 1 });
    await source.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'travels sealed' });
    await source.append({ kind: 'message', agent: 1, seq: 2, role: 'assistant', content: 'to be erased before the trip' });
    const blob = Buffer.from('the picture bytes').toString('base64');
    const ref = await source.put(blob, 'image/png');
    await source.destroy({ seq: 2 });
    await source.release();

    const said = execFileSync('node', ['cmd/move.ts', from, to], { encoding: 'utf8' });
    assert.match(said, /3 record\(s\), 1 blob\(s\) traveled/);
    assert.match(said, /the archive is signed/);
    assert.match(said, /the KEY DIRECTORY does not travel/);

    // verbatim: the journal's bytes are the journal's bytes
    assert.equal(await readFile(to, 'utf8'), await readFile(from, 'utf8'));

    // the chain still verifies on the copy (same signing keys, the operator's to carry)
    const sealed = new SignedStore(new FsStore(to), { keys: sign });
    let n = 0;
    for await (const _ of sealed.replay()) n++;
    assert.equal(n, 3);

    // the shred keys still open the copy; the erased line stays erased
    const opened = new ShreddedStore(new SignedStore(new FsStore(to), { keys: sign }), { keys });
    const back = [];
    for await (const record of opened.replay()) if (record.kind === 'message') back.push(record.content);
    assert.equal(back[0], 'travels sealed');
    assert.match(back[1], /destroyed by disposition/);
    assert.equal(await opened.get(ref), blob); // the cipher blob crossed with its identity intact
});

test('move: refuses a non-empty target, refuses an empty source, and --dry writes nothing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ratchet-move-'));
    const from = join(dir, 'a.jsonl');
    const source = new FsStore(from);
    await source.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'hello' });
    await source.release();

    // a target already holding a journal is refused — one archive, one history
    const taken = join(dir, 'taken.jsonl');
    const target = new FsStore(taken);
    await target.append({ kind: 'message', agent: 9, seq: 1, role: 'user', content: 'already a life here' });
    await target.release();
    assert.throws(
        () => execFileSync('node', ['cmd/move.ts', from, taken], { stdio: 'pipe' }),
        error => /already holds a journal/.test(String((error as any).stderr)),
    );

    // an empty source is a wrong path, said loudly — not a vacuous success
    assert.throws(
        () => execFileSync('node', ['cmd/move.ts', join(dir, 'nothing.jsonl'), join(dir, 'c.jsonl')], { stdio: 'pipe' }),
        error => /replays empty/.test(String((error as any).stderr)),
    );

    // --dry counts and touches nothing
    const dryTo = join(dir, 'd.jsonl');
    const said = execFileSync('node', ['cmd/move.ts', from, dryTo, '--dry'], { encoding: 'utf8' });
    assert.match(said, /1 record\(s\), 0 blob\(s\) would travel/);
    await assert.rejects(readFile(dryTo, 'utf8'), /ENOENT/);
});

// The enterprise leg needs its medium — skipped honestly without it
// (the store-pg suite's own convention; CI wires the URL).
const url = process.env.RATCHET_PG_TEST_URL;
test('move: fs to pg and back — the round trip is the identity', url ? {} : { skip: 'no RATCHET_PG_TEST_URL' }, async () => {
    const pg = (await import('pg')).default;
    const admin = new pg.Pool({ connectionString: url, max: 1 });
    const name = `ratchet_move_${Date.now()}`;
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    const dbUrl = url!.replace(/\/[^/]*$/, `/${name}`);

    const dir = await mkdtemp(join(tmpdir(), 'ratchet-move-'));
    const from = join(dir, 'a.jsonl');
    const source = new FsStore(from);
    await source.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'round trip' });
    const blob = Buffer.from('bytes for the trip').toString('base64');
    await source.put(blob, 'text/plain');
    await source.release();

    execFileSync('node', ['cmd/move.ts', from, dbUrl], { encoding: 'utf8' });
    const back = join(dir, 'b.jsonl');
    execFileSync('node', ['cmd/move.ts', dbUrl, back], { encoding: 'utf8' });

    assert.equal(await readFile(back, 'utf8'), await readFile(from, 'utf8'));
    const returned = new FsStore(back);
    for await (const { ref } of returned.list()) assert.equal(await returned.get(ref), blob);
});
