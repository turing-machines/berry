import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FsStore } from '../adapters/store-fs/index.ts';
import { SignedStore } from '../adapters/store-sign/index.ts';
import { ShreddedStore } from '../adapters/store-shred/index.ts';
import { conform } from './store-conformance.ts';

const scratch = async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ratchet-sign-'));
    return { dir, journal: join(dir, 'archive.jsonl') };
};
conform('store-sign(fs)', async () => {
    const { dir, journal } = await scratch();
    return new SignedStore(new FsStore(journal), { keys: join(dir, 'keys') });
}, async (store: any) => store);

test('tamper-evidence: mutation, excision and reorder all break the chain loudly', async () => {
    const { dir, journal } = await scratch();
    const keys = join(dir, 'keys');
    const store = new SignedStore(new FsStore(journal), { keys });
    await store.append({ kind: 'message', seq: 1, content: 'the fact is 42' });
    await store.append({ kind: 'message', seq: 2, content: 'noted' });
    await store.append({ kind: 'message', seq: 3, content: 'carried' });

    const lines = (await readFile(journal, 'utf8')).trim().split('\n');
    const tamper = async (mutated: any) => {
        await writeFile(journal, mutated.join('\n') + '\n');
        const reader = new SignedStore(new FsStore(journal), { keys });
        await assert.rejects(async () => {
            for await (const _ of reader.replay());
        }, /signed archive/);
    };
    await tamper([lines[0], lines[1]!.replace('noted', 'never'), lines[2]]); // mutation
    await tamper([lines[0], lines[2]]); // excision
    await tamper([lines[1], lines[0], lines[2]]); // reorder

    // the honest copy still verifies, and a fresh writer extends the claimed tail
    await writeFile(journal, lines.join('\n') + '\n');
    const heir = new SignedStore(new FsStore(journal), { keys });
    await heir.append({ kind: 'message', seq: 4, content: 'extended' });
    const replayed = [];
    for await (const record of heir.replay()) replayed.push(record);
    assert.equal(replayed.length, 4);
    assert.equal(replayed[3].content, 'extended');
    assert.equal(replayed[0].prev, undefined); // yielded records are clean
});

test('shred over sign: erasure kills content, never the chain', async () => {
    const { dir, journal } = await scratch();
    const store = new ShreddedStore(new SignedStore(new FsStore(journal), { keys: join(dir, 'sign') }), {
        keys: join(dir, 'shred'),
    });
    await store.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'the secret' });
    await store.append({ kind: 'message', agent: 1, seq: 2, role: 'user', content: 'the mundane' });
    await store.destroy({ seq: 1 });
    const replayed = [];
    for await (const record of store.replay()) replayed.push(record); // the signed layer verified underneath
    assert.match(replayed[0].content, /destroyed by disposition/);
    assert.equal(replayed[1].content, 'the mundane');
});
