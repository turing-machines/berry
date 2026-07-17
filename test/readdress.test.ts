import test from 'node:test';
import assert from 'node:assert/strict';

// The repair pass and its ADDRESS amendment (machine/compacting.js repair,
// CANON §2 at the address plane): an episode committed unaddressed is a
// DEBT, not a terminal state — the next proven embedder contact pays
// it, journals the amendment, and restore replays it under the same
// foreign-space law as EPISODE rows.
process.env.EMBED_URL = 'stub';

const { Machine, repair } = await import('../machine/index.ts');
const { Memory } = await import('../core/memory/index.ts');
const { ADDRESS } = await import('../core/store/index.ts');
const { FsStore } = await import('../adapters/store-fs/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const { scratch } = await import('./harness.ts');

const message = (text: any) => ({ role: 'user', content: text });
const ctxOf = (memory: any, embedder: any, journaled: any, events: any) => ({
    memory,
    embedder,
    journal: (record: any) => journaled.push(record),
    on: (event: any, data: any) => events.push({ event, ...data }),
    down: () => false,
    repairing: null, // the memoized in-flight pass (machine.ts ctx) — null between flights
});

test('the repair pass pays the addressing debt and journals the ADDRESS amendment', async () => {
    const memory = new Memory();
    memory.commit(1, [message('the port is 7343'), message('noted')], [null, null], 1, [1, 2]);
    memory.commit(2, [message('lit already')], [[1, 1]], 1, [3]);
    const journaled: any[] = [];
    const events: any[] = [];
    const embedder = { id: 'stub-x/1', embedAll: async (texts: any) => texts.map((text: any) => [text.length, 1]) };
    const ctx = ctxOf(memory, embedder, journaled, events);
    await repair(ctx);
    assert.deepEqual(memory.gaps(), []);
    assert.ok(memory.nearest([1, 0]) !== null, 'the repaired episode answers the meaning search');
    const amendment = journaled.find(record => record.kind === ADDRESS);
    assert.equal(amendment.n, 1);
    assert.equal(amendment.embedder, 'stub-x/1');
    assert.equal(amendment.addresses.length, 2);
    assert.ok(amendment.addresses.every((vector: any) => vector !== null), 'the amendment carries the FULL merged array');
    assert.ok(events.some(entry => entry.event === 'readdress' && entry.n === 1 && entry.messages === 2));
    // idempotent: no debt, no amendment, no event
    await repair(ctx);
    assert.equal(journaled.filter(record => record.kind === ADDRESS).length, 1);
});

test('a faltering embedder stops the pass — said, not silent — and the next contact resumes it', async () => {
    const memory = new Memory();
    memory.commit(1, [message('one')], [null], 1, [1]);
    memory.commit(2, [message('two')], [null], 1, [2]);
    let calls = 0;
    const embedder = {
        id: 'stub-x/1',
        embedAll: async (texts: any) => {
            calls++;
            return calls === 1 ? texts.map(() => null) : texts.map((text: any) => [text.length, 1]);
        },
    };
    const journaled: any[] = [];
    const events: any[] = [];
    const ctx = ctxOf(memory, embedder, journaled, events);
    await repair(ctx); // first contact fails wholesale: nothing repaired, the fault said
    assert.deepEqual(
        memory.gaps().map(gap => gap.n),
        [1, 2],
    );
    assert.ok(events.some(entry => entry.event === 'embed-down' && entry.op === 'repair' && entry.lost === 1));
    await repair(ctx); // the embedder is back: both episodes pay
    assert.deepEqual(memory.gaps(), []);
    assert.equal(journaled.filter(record => record.kind === ADDRESS).length, 2);
});

test('the ADDRESS amendment survives the power boundary: restore replays it into a searchable memory', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: 'spawn', agent: 1, system: 'init', episode: 1 });
    await store.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'the fact' });
    await store.append({ kind: 'message', agent: 1, seq: 2, role: 'assistant', content: 'seed' });
    await store.append({
        kind: 'episode', n: 1, by: 1, seqs: [1], addresses: [null], window: [2],
        skill: 'compact/1', model: 'stub', embedder: 'trigram-stub/1', // committed while the embedder was down
    });
    await store.append({ kind: ADDRESS, n: 1, addresses: [[1, 0]], embedder: 'trigram-stub/1' });
    const machine = new Machine({ store: new FsStore(path), embedder: await openEmbedder(), policy: {} });
    await machine.restore();
    assert.equal(machine!.memory.nearest([1, 0])!.n, 1); // the repair held across power-off
    assert.deepEqual(machine.memory.gaps(), []);
});

test('a foreign-space ADDRESS amendment never serves: the gap stays, the degrade is said', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: 'spawn', agent: 1, system: 'init', episode: 1 });
    await store.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'the fact' });
    await store.append({ kind: 'message', agent: 1, seq: 2, role: 'assistant', content: 'seed' });
    await store.append({
        kind: 'episode', n: 1, by: 1, seqs: [1], addresses: [null], window: [2],
        skill: 'compact/1', model: 'stub', embedder: 'trigram-stub/1',
    });
    await store.append({ kind: ADDRESS, n: 1, addresses: [[1, 0]], embedder: 'some-other-model/9' });
    const events: any[] = [];
    const machine = new Machine({
        store: new FsStore(path),
        embedder: await openEmbedder(),
        policy: {},
        on: (event, data) => events.push({ event, ...data }),
    });
    await machine.restore();
    assert.equal(machine.memory.nearest([1, 0]), null); // foreign vectors degrade, never serve
    assert.deepEqual(machine.memory.gaps(), [{ n: 1, missing: [0] }]); // the debt stands for this run's repair
    assert.ok(events.some(entry => entry.event === 'foreign-addresses' && entry.embedder === 'some-other-model/9'));
});
