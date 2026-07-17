import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FsStore } from '../adapters/store-fs/index.ts';
import { ShreddedStore, parseKek, rewrapKeys } from '../adapters/store-shred/index.ts';
import { conform } from './store-conformance.ts';

// The shredded store speaks the port exactly — the conformance suite
// is the proof (an adapter earns the name by passing it).
const scratch = async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ratchet-shred-'));
    return new ShreddedStore(new FsStore(join(dir, 'archive.jsonl')), { keys: join(dir, 'keys') });
};
conform('store-shred(fs)', scratch, async (store: any) => store);

// …and speaks it identically with the envelope on: the KEK changes what
// RESTS in the key directory, never what the port answers.
const KEK_A = parseKek(`alpha=${'a'.repeat(64)}`);
const KEK_B = parseKek(`bravo=${'b'.repeat(64)}`);
conform(
    'store-shred(fs, enveloped)',
    async () => {
        const dir = await mkdtemp(join(tmpdir(), 'ratchet-vault-'));
        return new ShreddedStore(new FsStore(join(dir, 'archive.jsonl')), { keys: join(dir, 'keys'), kek: KEK_A });
    },
    async (store: any) => store,
);

test('destruction is a key operation: the journal keeps its bytes, the content reads as a tombstone', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ratchet-shred-'));
    const path = join(dir, 'archive.jsonl');
    const store = new ShreddedStore(new FsStore(path), { keys: join(dir, 'keys') });
    await store.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'the secret is quartz-lantern-42' });
    await store.append({ kind: 'message', agent: 1, seq: 2, role: 'assistant', content: 'noted' });

    // at rest: the plaintext never touches the journal
    const raw = await readFile(path, 'utf8');
    assert.doesNotMatch(raw, /quartz-lantern-42/);
    assert.match(raw, /"shred":"m1"/);

    // before the erasure: replay decrypts
    const before = [];
    for await (const record of store.replay()) before.push(record);
    assert.equal(before[0].content, 'the secret is quartz-lantern-42');

    // the erasure: kill the key, touch nothing else
    await store.destroy({ seq: 1 });
    const after = [];
    for await (const record of store.replay()) after.push(record);
    assert.match(after[0].content, /destroyed by disposition/);
    assert.equal(after[1].content, 'noted'); // neighbours unharmed
    assert.match(await readFile(path, 'utf8'), /"shred":"m1"/); // the journal is untouched (§10)
});

test('blob shredding: plaintext identity, encrypted rest, absence after destroy', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ratchet-shred-'));
    const store = new ShreddedStore(new FsStore(join(dir, 'archive.jsonl')), { keys: join(dir, 'keys') });
    const bytes = Buffer.from('the picture bytes').toString('base64');
    const ref = await store.put(bytes, 'image/png');
    assert.equal(await store.put(bytes, 'image/png'), ref); // dedup by plaintext identity
    assert.equal(await store.get(ref), bytes);
    await store.destroy({ ref });
    assert.equal(await store.get(ref), null); // the ciphertext remains, unreadable — absence, honestly
});

test('the envelope: keys at rest wear the KEK, a legacy bare key stays readable, an unknown KEK refuses loudly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ratchet-vault-'));
    const path = join(dir, 'archive.jsonl');
    const keys = join(dir, 'keys');

    // a pre-envelope life writes a bare key…
    const bare = new ShreddedStore(new FsStore(path), { keys });
    await bare.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'written before the envelope' });

    // …then the deployment turns the KEK on: new keys wrap, old keys read
    const vaulted = new ShreddedStore(new FsStore(path), { keys, kek: KEK_A });
    await vaulted.append({ kind: 'message', agent: 1, seq: 2, role: 'user', content: 'the secret is opal-gate-7' });

    const legacy = JSON.parse(await readFile(join(keys, 'm1'), 'utf8'));
    assert.equal(typeof legacy.key, 'string'); // bare, as written — never rewritten in place
    const wrapped = JSON.parse(await readFile(join(keys, 'm2'), 'utf8'));
    assert.equal(wrapped.kek, 'alpha');
    assert.equal(wrapped.key, undefined); // no bare key bytes rest anywhere in the file
    assert.doesNotMatch(await readFile(join(keys, 'm2'), 'utf8'), /opal-gate-7/);

    const back = [];
    for await (const record of vaulted.replay()) back.push(record.content);
    assert.deepEqual(back, ['written before the envelope', 'the secret is opal-gate-7']);

    // nobody offers the master: the wrapped key REFUSES — a tombstone here would bury live content
    const keyless = new ShreddedStore(new FsStore(path), { keys });
    await assert.rejects(async () => {
        for await (const _ of keyless.replay());
    }, /wrapped under KEK "alpha"/);

    // a transplanted key file fails authentication: the name rides as AAD
    await writeFile(join(keys, 'm1'), await readFile(join(keys, 'm2'), 'utf8'));
    await assert.rejects(async () => {
        for await (const _ of vaulted.replay());
    }, /altered or transplanted/);
});

test('rotation: a mixed vault rewraps whole under the new KEK; no content ciphertext changes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ratchet-vault-'));
    const path = join(dir, 'archive.jsonl');
    const keys = join(dir, 'keys');

    // a vault holding a bare legacy key, an alpha-wrapped key, and a blob key
    const bare = new ShreddedStore(new FsStore(path), { keys });
    await bare.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'legacy plain-key era' });
    const vaulted = new ShreddedStore(new FsStore(path), { keys, kek: KEK_A });
    await vaulted.append({ kind: 'message', agent: 1, seq: 2, role: 'user', content: 'alpha era' });
    const blobRef = await vaulted.put(Buffer.from('the picture').toString('base64'), 'image/png');
    const journalBefore = await readFile(path, 'utf8');

    const swept = await rewrapKeys(keys, { to: KEK_B, from: [KEK_A] });
    assert.deepEqual(swept, { rewrapped: 3, current: 0, skipped: 0 });
    assert.equal(await readFile(path, 'utf8'), journalBefore); // the KEK never encrypted content

    // the new master alone reads everything; the retired one is no longer needed
    const rotated = new ShreddedStore(new FsStore(path), { keys, kek: KEK_B });
    const back = [];
    for await (const record of rotated.replay()) back.push(record.content);
    assert.deepEqual(back, ['legacy plain-key era', 'alpha era']);
    assert.equal(await rotated.get(blobRef), Buffer.from('the picture').toString('base64'));
    for (const id of ['m1', 'm2']) {
        assert.equal(JSON.parse(await readFile(join(keys, id), 'utf8')).kek, 'bravo');
    }

    // a second sweep finds everything current; a key under a KEK nobody
    // offered fails the sweep loudly instead of going quietly unreadable
    assert.deepEqual(await rewrapKeys(keys, { to: KEK_B, from: [KEK_A] }), { rewrapped: 0, current: 3, skipped: 0 });
    await assert.rejects(rewrapKeys(keys, { to: KEK_A, from: [] }), /nobody offered it/);
});

test('destruction under the envelope is unchanged: the wrapped key dies, the content reads as its tombstone', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ratchet-vault-'));
    const store = new ShreddedStore(new FsStore(join(dir, 'archive.jsonl')), { keys: join(dir, 'keys'), kek: KEK_A });
    await store.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'to be erased' });
    await store.destroy({ seq: 1 });
    for await (const record of store.replay()) assert.match(record.content, /destroyed by disposition/);
});
