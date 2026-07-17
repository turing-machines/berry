import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Memory retraction — the control-plane tombstone over recall (the
// registry-retire analog, CANON §8/§10). A wrong, poisoned or superseded
// episode is dropped from the meaning search and the index, but NOTHING is
// erased: its bodies stay on the trajectory, find(seq) still dereferences
// them, and a RETRACT cursor carries the drop across power-off. Destroying
// the bytes is a different, operator-only door (adapters/store-shred). This
// closes the one asymmetry the registry did not have: the name plane could
// retire a poisoned record, the memory plane could not retract a poisoned
// episode — it kept surfacing in recall forever.
process.env.MODEL = 'stub'; // the door test drives the machine — the stub parses `stub:recall {…}`
process.env.EMBED_URL = 'stub';

const { Memory } = await import('../core/memory/index.ts');
const { recallResponse } = await import('../core/recall/index.ts');
const { Machine } = await import('../machine/index.ts');
const { RETRACT } = await import('../core/store/index.ts');
const { FsStore } = await import('../adapters/store-fs/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const { drive, scratch } = await import('./harness.ts');

const message = (text: any) => ({ role: 'user', content: text });
const call = { id: 'toolu_1', type: 'tool_use', name: 'recall', input: { query: 'q' } };
const journalOf = (path: any) => readFileSync(path, 'utf8').trim().split('\n').map((s: string) => JSON.parse(s));

// ── the Memory mechanism ───────────────────────────────────────────────────

test('retract drops an episode from search and the index, never from a pointer', () => {
    const memory = new Memory();
    memory.commit(1, [message('about cats')], [[1, 0]], 1, [4]);
    memory.commit(2, [message('about dogs')], [[0, 1]], 1, [9]);
    assert.equal(memory!.nearest([1, 0])!.n, 1);
    assert.equal(memory.live, 2);

    assert.equal(memory.retract(1), true); // a live episode retracted
    assert.equal(memory.retract(1), false); // already retracted — no-op
    assert.equal(memory.retract(99), false); // never committed — no-op

    assert.equal(memory!.nearest([1, 0])!.n, 2); // 1 no longer surfaces; 2 is nearest now
    assert.deepEqual(memory.list().map((e: any) => e.n), [2]); // and it left the index
    assert.equal(memory.live, 1);
    assert.equal(memory.count, 2); // physically still both — nothing erased
    assert.equal(memory.read(1)[0].content, 'about cats'); // physical read holds
    assert.equal(memory.find(4).content, 'about cats'); // a binding into it still dereferences
});

test('unretract lifts a retraction — a mis-retract is fully recoverable', () => {
    const memory = new Memory();
    memory.commit(1, [message('a')], [[1, 0]]);
    memory.retract(1);
    assert.equal(memory.nearest([1, 0]), null); // gone from search
    assert.equal(memory.unretract(1), true); // brought back
    assert.equal(memory.unretract(1), false); // already live — no-op
    assert.equal(memory!.nearest([1, 0])!.n, 1); // surfaces again
    assert.equal(memory.live, 1);
});

// ── the recall response ────────────────────────────────────────────────────

test('recall over an all-retracted memory says so, and points at restore (not the "unaddressed" lie)', () => {
    const memory = new Memory();
    memory.commit(1, [message('poison')], [[1, 0]]);
    memory.retract(1);
    const answer = recallResponse(memory, call, 'q', null); // the translation found no candidates
    assert.equal(answer.length, 1);
    assert.match(answer[0].content, /all retracted/);
    assert.match(answer[0].content, /recall\(restore: n\)/);
    assert.ok(!answer[0].content.includes('committed while the embedder was down'), 'not the unaddressed diagnosis');
});

// ── the door, driven through the machine ───────────────────────────────────

test('the recall door retracts a live episode: it answers, drops it from recall, and journals a RETRACT', async () => {
    const path = await scratch();
    const seed = new FsStore(path);
    // one committed episode, then a park over its seed — the shape a real
    // post-compaction restore wakes into.
    await seed.append({ kind: 'spawn', agent: 1, system: 'init', episode: 1 });
    await seed.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'the poisoned fact' });
    await seed.append({ kind: 'message', agent: 1, seq: 2, role: 'assistant', content: 'seed' });
    await seed.append({ kind: 'episode', n: 1, by: 1, seqs: [1], addresses: [[1, 0]], window: [2], skill: 'compact/1', model: 'stub', embedder: 'trigram-stub/1' });
    await seed.append({ kind: 'park', agent: 1, system: 'init', episode: 2, window: [2] });

    const { machine } = await drive(Machine, {
        store: new FsStore(path),
        input: 'stub:recall {"retract": 1}',
        lines: ['done'],
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /retracted episode 1/); // the door's own answer
    assert.deepEqual(machine.memory.list().map((e: any) => e.n), []); // off the index
    assert.equal(machine.memory.live, 0);
    assert.equal(machine.memory.count, 1); // nothing erased
    assert.ok(journalOf(path).some((r: any) => r.kind === RETRACT && r.n === 1), 'a RETRACT cursor crossed to the journal');
});

// ── persistence across the power boundary ──────────────────────────────────

test('a RETRACT survives power-off: restore replays it — off recall, still dereferenceable', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: 'spawn', agent: 1, system: 'init', episode: 1 });
    await store.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'the poisoned fact' });
    await store.append({ kind: 'message', agent: 1, seq: 2, role: 'assistant', content: 'seed' });
    await store.append({ kind: 'bind', name: 'note', seq: 1 }); // a binding INTO the episode
    await store.append({ kind: 'episode', n: 1, by: 1, seqs: [1], addresses: [[1, 0]], window: [2], skill: 'compact/1', model: 'stub', embedder: 'trigram-stub/1' });
    await store.append({ kind: RETRACT, n: 1 });

    const machine: any = new Machine({ store: new FsStore(path), embedder: await openEmbedder(), policy: {} });
    await machine.restore();
    assert.equal(machine.memory.nearest([1, 0]), null); // retracted: off the meaning search
    assert.deepEqual(machine.memory.list(), []); // off the index
    assert.equal(machine.memory.live, 0);
    assert.equal(machine.memory.count, 1); // physically present — nothing erased
    assert.equal(machine.memory.find(1).content, 'the poisoned fact'); // the binding still dereferences
});

test('RETRACT restore:true lifts the retraction across power-off — latest record per n wins', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: 'spawn', agent: 1, system: 'init', episode: 1 });
    await store.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'a fact' });
    await store.append({ kind: 'message', agent: 1, seq: 2, role: 'assistant', content: 'seed' });
    await store.append({ kind: 'episode', n: 1, by: 1, seqs: [1], addresses: [[1, 0]], window: [2], skill: 'compact/1', model: 'stub', embedder: 'trigram-stub/1' });
    await store.append({ kind: RETRACT, n: 1 });
    await store.append({ kind: RETRACT, n: 1, restore: true }); // the latest lifts it

    const machine: any = new Machine({ store: new FsStore(path), embedder: await openEmbedder(), policy: {} });
    await machine.restore();
    assert.equal(machine!.memory.nearest([1, 0])!.n, 1); // the restore held across the boundary
    assert.equal(machine.memory.live, 1);
});
