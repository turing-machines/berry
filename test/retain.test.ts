import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FsStore } from '../adapters/store-fs/index.ts';
import { ShreddedStore } from '../adapters/store-shred/index.ts';

// The expire operation: what must live, lives; what may die, dies as
// keys; the journal is never touched.
test('retain: age governs, records and live contexts are immortal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ratchet-retain-'));
    const journal = join(dir, 'archive.jsonl');
    const keys = join(dir, 'keys');
    const store = new ShreddedStore(new FsStore(journal), { keys });
    const OLD = Date.now() - 90 * 86_400_000;
    await store.append({ kind: 'spawn', agent: 1, system: 'init', episode: 1 });
    await store.append({ kind: 'message', agent: 1, seq: 1, at: OLD, role: 'user', content: 'old and unprotected' });
    await store.append({ kind: 'message', agent: 1, seq: 2, at: OLD, role: 'assistant', content: 'old but recorded' });
    await store.append({ kind: 'bind', name: 'kept', seq: 2 }); // the registry points here — immortal
    await store.append({ kind: 'message', agent: 1, seq: 3, at: OLD, role: 'assistant', content: 'the seed' });
    await store.append({ kind: 'episode', n: 1, by: 1, seqs: [1, 2], addresses: [null, null], window: [3], skill: 'compact/2', model: 'stub' });
    await store.append({ kind: 'message', agent: 1, seq: 4, at: OLD, role: 'user', content: 'old but live tail' });
    await store.append({ kind: 'message', agent: 0, seq: 5, at: OLD, role: 'user', content: 'old foreign traffic' });
    await store.append({ kind: 'message', agent: 0, seq: 6, at: Date.now(), role: 'user', content: 'young foreign traffic' });

    execFileSync('node', ['cmd/retain.ts', journal, keys, '--older-than', '30']);

    const replayed: any[] = [];
    for await (const record of store.replay()) replayed.push(record);
    const content = (seq: any) => replayed.find(r => r.kind === 'message' && r.seq === seq).content;
    assert.match(content(1), /destroyed by disposition/); // old, unprotected: dead
    assert.equal(content(2), 'old but recorded'); // the registry made it immortal
    assert.equal(content(3), 'the seed'); // the live window survives
    assert.equal(content(4), 'old but live tail'); // the stretch after the cursor survives
    assert.match(content(5), /destroyed by disposition/); // the foreign plane ages out
    assert.equal(content(6), 'young foreign traffic'); // youth survives
});
