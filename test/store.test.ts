import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FsStore } from '../adapters/store-fs/index.ts';
import { MESSAGE, EPISODE, BIND, SPAWN, FOCUS, PARK } from '../core/store/index.ts';
import { Machine } from '../machine/index.ts';
import { bindBody } from '../core/registry/index.ts';
import { fixedClock } from '../core/clock/index.ts';

const scratch = async () => join(await mkdtemp(join(tmpdir(), 'ratchet-store-')), 'journal.jsonl');

const drain = async (store: any) => {
    const records = [];
    for await (const record of store.replay()) records.push(record);
    return records;
};

test('append then replay: the journal comes back whole, in order', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    const records = [
        { kind: BIND, name: 'a', seq: 2 },
        { kind: EPISODE, n: 1, by: 1, episode: [{ role: 'user', content: 'hi' }], addresses: [null], seqs: [1] },
        { kind: BIND, name: 'a', seq: 7 },
    ];
    for (const record of records) await store.append(record);
    assert.deepEqual(await drain(new FsStore(path)), records);
});

test('a fresh archive replays empty, not as a fault', async () => {
    const store = new FsStore(await scratch());
    assert.deepEqual(await drain(store), []);
});

test('flush drains the append queue: after it, every un-awaited append is on the medium', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    // fire-and-forget, the machine's own #journal shape — flush is the checkpoint
    store.append({ kind: BIND, name: 'a', seq: 1 });
    store.append({ kind: BIND, name: 'b', seq: 2 });
    await store.flush();
    assert.equal((await drain(new FsStore(path))).length, 2);
    // a faulted append rejected its own caller; flush still resolves (never rejects)
    await store.flush();
    await store.release();
});

test('a torn last line is dropped — log recovery, not corruption', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: BIND, name: 'a', seq: 2 });
    await appendFile(path, '{"kind":"episode","n":2,"by":1,"epi'); // the process died mid-append
    const records = await drain(new FsStore(path));
    assert.equal(records.length, 1);
    assert.equal(records[0].name, 'a');
});

test('a torn line in the middle throws — that is real corruption', async () => {
    const path = await scratch();
    await writeFile(path, '{"kind":"bind"\n{"kind":"bind","name":"b","seq":2}\n');
    await assert.rejects(() => drain(new FsStore(path)));
});

test('restore: the archive replays into memory and the registry, counters resume', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    const episode = [
        { role: 'user', content: 'make a skill' },
        {
            role: 'assistant',
            content: [{ type: 'tool_use', id: 't1', name: 'bind', input: { name: 'git-skill', body: 'the skill body' } }],
        },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '[bound]' }] },
    ];
    await store.append({ kind: BIND, name: 'git-skill', seq: 43 });
    await store.append({ kind: BIND, name: 'logo', blob: 'sha256:' + 'd'.repeat(64), media_type: 'image/png' });
    await store.append({ kind: EPISODE, n: 1, by: 1, episode, addresses: episode.map(() => null), seqs: [42, 43, 44] });

    const machine = new Machine({ store: new FsStore(path), policy: {} });
    const { episodes, bindings } = await machine.restore();
    assert.equal(episodes, 1);
    assert.equal(bindings, 2);
    // a media bind resurrects on the content plane
    const logo = machine.registry.lookup('logo');
    assert.equal(logo.blob, 'sha256:' + 'd'.repeat(64));
    assert.equal(logo.media_type, 'image/png');
    // memory holds the episode, physically readable by both addressings
    assert.equal(machine.memory.count, 1);
    assert.equal(machine.memory.read(1).length, 3);
    // the pointer dereferences across the run boundary: trajectory
    // coordinate -> committed message -> the body that rode in the call
    const binding = machine.registry.lookup('git-skill');
    assert.equal(binding.version, 1);
    assert.equal(binding.seq, 43);
    assert.equal(bindBody(machine.memory.find(43), 'git-skill'), 'the skill body');
    // boot bindings are rebound at boot, not journaled twice
    assert.equal(machine.registry.lookup('init').version, 1);
    assert.equal(machine.registry.lookup('compact').version, 1);
    assert.equal(machine.registry.lookup('mcp-server-skill').version, 1); // the shipped skill stands from boot too
    // no agent exists before run(): birth waits until the counters are
    // final, so nothing ever needs renumbering
    assert.equal(machine.agents.size, 0);
});

test('restore without a store is a no-op, and birth still waits for run()', async () => {
    const machine = new Machine({ policy: {} });
    const { episodes, bindings } = await machine.restore();
    assert.equal(episodes + bindings, 0);
    assert.equal(machine.agents.size, 0);
});

test('resurrection: parked agents wake with identity, context and coordinates', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({
        kind: PARK,
        agent: 1,
        system: 'init',
        episode: 2,
        focused: false,
        messages: [
            { role: 'assistant', content: 'the notes' },
            { role: 'user', content: 'hello' },
            { role: 'assistant', content: 'hi' },
        ],
        seqs: [9, 7, 8],
    });
    await store.append({
        kind: PARK,
        agent: 2,
        system: 'git-helper',
        episode: 3,
        focused: true,
        messages: [{ role: 'user', content: 'the baton' }],
        seqs: [10],
    });
    const machine = new Machine({ store: new FsStore(path), policy: {} });
    const { agents } = await machine.restore();
    assert.equal(agents, 2);
    const one = machine.agents.get(1);
    assert.equal(one.system, 'init');
    assert.equal(one.episode, 2);
    assert.deepEqual(one.m.seqs(), [9, 7, 8]); // coordinates cross the power boundary verbatim
    assert.equal(one.m.read()[1].content, 'hello');
    assert.equal(one.m.indexOf(7), 1); // pointers into the parked context dereference live again
    assert.equal(machine.agents.get(2).system, 'git-helper');
    assert.equal(machine.fg, 2); // the focused agent wakes focused
});

test('the boot sweep: a head over truly lost bytes is counted and NAMED at restore (§5)', async () => {
    // The one honest dangling — the WAL itself lost the carrier — is
    // said AT THE BOUNDARY, not discovered one lookup at a time in a
    // view days later.
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: BIND, name: 'ghost', seq: 99 }); // no record anywhere carries seq 99
    const events: any[] = [];
    const machine = new Machine({ store: new FsStore(path), policy: {}, on: (event: any, d: any) => events.push({ event, ...d }) });
    await machine.restore();
    const restored = events.find((e: any) => e.event === 'restore');
    assert.deepEqual(restored.dangling, ['ghost']);
});

test('crossing notes cross the power boundary on the park, like `answered`', async () => {
    // Notes the machine still owed the model at shutdown — a seed-loss,
    // an empty projection — re-arm exactly as parked: the resurrected
    // agent's first bare world line rides them as if the power boundary
    // never happened. Absent on old archives = nothing owed.
    const path = await scratch();
    const store = new FsStore(path);
    const crossing = {
        notes: [
            { episode: 4, kind: 'loss', lost: ['7343'], more: false },
            { episode: 5, kind: 'empty' },
        ],
        dropped: 2,
    };
    await store.append({
        kind: PARK,
        agent: 1,
        system: 'init',
        episode: 6,
        focused: true,
        messages: [{ role: 'user', content: 'still here?' }],
        seqs: [40],
        crossing,
    });
    const machine = new Machine({ store: new FsStore(path), policy: {} });
    await machine.restore();
    assert.deepEqual(machine.agents.get(1).crossing, crossing);
});

test('focus follows the LATEST focused park, not agent order', async () => {
    // Run A parked agent 2 focused; run B moved focus to agent 1 and parked
    // both. Both latest-per-agent records carry a focused claim from
    // different shutdowns — the newer one (later in the journal) wins.
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: PARK, agent: 2, system: 'helper', episode: 3, focused: true, messages: [{ role: 'user', content: 'old life' }], seqs: [5] });
    await store.append({ kind: PARK, agent: 1, system: 'init', episode: 2, focused: true, messages: [{ role: 'user', content: 'new life' }], seqs: [6] });
    const machine = new Machine({ store: new FsStore(path), policy: {} });
    await machine.restore();
    assert.equal(machine.fg, 1); // the later shutdown's focus
});

test('restore replays once — every later call joins the same replay, nothing double-commits', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: EPISODE, n: 1, by: 1, episode: [{ role: 'user', content: 'lived once' }], addresses: [null] });
    const machine = new Machine({ store: new FsStore(path), policy: {} });
    const [first, second] = await Promise.all([machine.restore(), machine.restore()]);
    assert.deepEqual(first, second); // one replay, two witnesses
    await machine.restore(); // and a third, later — still the same one
    assert.equal(machine.memory.count, 1); // the past committed exactly once
});

test('the latest PARK per agent wins across shutdowns', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    const park = (messages: any, seqs: any) => ({
        kind: PARK,
        agent: 1,
        system: 'init',
        episode: 2,
        focused: true,
        messages,
        seqs,
    });
    await store.append(park([{ role: 'user', content: 'first life' }], [1]));
    await store.append(park([{ role: 'user', content: 'first life' }, { role: 'assistant', content: 'second life' }], [1, 2]));
    const machine = new Machine({ store: new FsStore(path), policy: {} });
    const { agents } = await machine.restore();
    assert.equal(agents, 1);
    assert.equal(machine.agents.get(1).m.read().length, 2);
    assert.equal(machine.agents.get(1).m.read()[1].content, 'second life');
});

// --- The WAL dialect (CANON §8): the trajectory is primary ---

test('crash recovery: a context rebuilds from the WAL alone — no park needed', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: SPAWN, agent: 1, system: 'init', episode: 1 });
    await store.append({ kind: MESSAGE, agent: 1, seq: 1, role: 'user', content: 'hello' });
    await store.append({ kind: MESSAGE, agent: 1, seq: 2, role: 'assistant', content: 'hi' });
    // the process dies here — no PARK
    const machine = new Machine({ store: new FsStore(path), policy: {} });
    const { agents } = await machine.restore();
    assert.equal(agents, 1);
    const one = machine.agents.get(1);
    assert.equal(one.system, 'init');
    assert.equal(one.episode, 1); // never compacted: the birth number stands
    assert.deepEqual(one.m.seqs(), [1, 2]);
    assert.equal(one.m.read()[0].content, 'hello');
    assert.equal(machine.fg, 1);
});

test('a compaction is a cursor: the EPISODE record carries no messages, memory dereferences the WAL', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: SPAWN, agent: 1, system: 'init', episode: 1 });
    await store.append({ kind: MESSAGE, agent: 1, seq: 1, role: 'user', content: 'the fact: port 7343' });
    await store.append({ kind: MESSAGE, agent: 1, seq: 2, role: 'assistant', content: 'noted' });
    await store.append({ kind: MESSAGE, agent: 1, seq: 3, role: 'assistant', content: 'the seed notes' }); // the rebase tap
    await store.append({ kind: EPISODE, n: 1, by: 1, seqs: [1, 2], addresses: [null, null], window: [3] });
    await store.append({ kind: MESSAGE, agent: 1, seq: 4, role: 'user', content: 'next question' }); // lived after the compaction, then a crash
    const machine = new Machine({ store: new FsStore(path), policy: {} });
    const { episodes, agents } = await machine.restore();
    assert.equal(episodes, 1);
    assert.equal(agents, 1);
    // memory holds the segment, dereferenced from the WAL
    assert.equal(machine.memory.read(1).length, 2);
    assert.equal(machine.memory.read(1)[0].content, 'the fact: port 7343');
    assert.equal(machine.memory.find(1).content, 'the fact: port 7343'); // pointers dereference
    // the live context = the post-swap window + the crashed stretch
    const one = machine.agents.get(1);
    assert.deepEqual(one.m.seqs(), [3, 4]);
    assert.equal(one.m.read()[0].content, 'the seed notes');
    assert.equal(one.m.read()[1].content, 'next question');
    assert.ok(one.episode > 1); // the in-progress number was burned at the crash; a fresh one is assigned
});

test('a new-dialect park is coordinates only, and later WAL entries ride on top of an old park', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    // run A (old dialect): parked with messages verbatim
    await store.append({
        kind: PARK,
        agent: 1,
        system: 'init',
        episode: 2,
        focused: true,
        messages: [{ role: 'user', content: 'from the old world' }],
        seqs: [5],
    });
    // run B (new dialect): woke, lived two more messages, crashed
    await store.append({ kind: MESSAGE, agent: 1, seq: 6, role: 'assistant', content: 'a new day' });
    await store.append({ kind: MESSAGE, agent: 1, seq: 7, role: 'user', content: 'and a crash' });
    const machine = new Machine({ store: new FsStore(path), policy: {} });
    await machine.restore();
    const one = machine.agents.get(1);
    assert.deepEqual(one.m.seqs(), [5, 6, 7]); // the park's window, then the crashed stretch
    assert.equal(one.m.read()[0].content, 'from the old world');
    assert.equal(one.m.read()[2].content, 'and a crash');
    assert.equal(one.episode, 2); // the park preserved the in-progress number
});

test('FOCUS records survive the power boundary and the last one wins', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: SPAWN, agent: 1, system: 'init', episode: 1 });
    await store.append({ kind: SPAWN, agent: 2, system: 'helper', episode: 2 });
    await store.append({ kind: MESSAGE, agent: 1, seq: 1, role: 'user', content: 'to one' });
    await store.append({ kind: MESSAGE, agent: 2, seq: 2, role: 'user', content: 'to two' });
    await store.append({ kind: FOCUS, agent: 2 });
    const machine = new Machine({ store: new FsStore(path), policy: {} });
    await machine.restore();
    assert.equal(machine.fg, 2);
});

test('the journal row is the realisation row: a keyed compaction resurrects replayable (CANON §4)', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: SPAWN, agent: 1, system: 'init', episode: 1 });
    await store.append({ kind: MESSAGE, agent: 1, seq: 1, role: 'user', content: 'work' });
    await store.append({ kind: MESSAGE, agent: 1, seq: 2, role: 'assistant', content: 'done' });
    // the seed's provenance is META at its birth (§8) — the rebase stamps
    // it, the WAL carries it; a bare assistant head never realises (§6)
    await store.append({ kind: MESSAGE, agent: 1, seq: 3, role: 'assistant', content: 'the seed', note: { kind: 'seed', episode: 1 } });
    await store.append({
        kind: EPISODE, n: 1, by: 1, seqs: [1, 2], addresses: [null, null], window: [3],
        skill: 'compact/1', model: 'test-model',
    });
    // an old-dialect compaction beside it: no key, no realisation — replay
    // must not invent rows the journal never declared
    await store.append({
        kind: EPISODE, n: 2, by: 1, episode: [{ role: 'user', content: 'older world' }], addresses: [null], seqs: [4],
    });
    const machine = new Machine({ store: new FsStore(path), policy: {} });
    await machine.restore();
    assert.equal(machine.realisations, 1);
});

// --- The port's conformance suite + this adapter's own walls ---

import { conform } from './store-conformance.ts';
import { writeFile as fsWrite } from 'node:fs/promises';

const journals = new WeakMap();
conform(
    'store-fs',
    async () => {
        const path = await scratch();
        const store = new FsStore(path);
        journals.set(store, path);
        return store;
    },
    async (store: any) => new FsStore(journals.get(store)), // the power boundary: a NEW handle on the same journal
);

test('the fence: a live foreign holder refuses the second writer; a stale one is taken over', async () => {
    const path = await scratch();
    // pid 1 is init: alive forever, never ours — the fence must hold
    await fsWrite(`${path}.fence`, '1');
    await assert.rejects(() => new FsStore(path).append({ kind: 'bind', name: 'x', seq: 1 }), /fenced by live pid 1/);
    // a dead holder (an absurd pid) is stale — the writer takes over
    await fsWrite(`${path}.fence`, '999999999');
    await new FsStore(path).append({ kind: 'bind', name: 'x', seq: 1 });
    const store = new FsStore(path);
    const records = [];
    for await (const record of store.replay()) records.push(record);
    assert.equal(records.length, 1);
});

test('canonical: one byte-form per value — key order, whitespace, undefined all collapse', async () => {
    const { canonical } = await import('../core/std/index.ts');
    assert.equal(canonical({ b: 1, a: [2, { z: 3, y: 4 }] }), canonical({ a: [2, { y: 4, z: 3 }], b: 1 }));
    assert.equal(canonical({ a: 1, gone: undefined }), canonical({ a: 1 }));
    assert.equal(canonical({ skill: 'compact/1', model: 'stub', seqs: [1, 2] }), '{"model":"stub","seqs":[1,2],"skill":"compact/1"}');
});

test('the clock port: every WAL stamp is the injected clock, not the host', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    const machine = new Machine({
        store,
        clock: fixedClock(777),
        policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000, PREEMPT: false },
        model: { id: 'stub', budget: 100, complete: async () => ({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }) },
    });
    await machine.spawn('init', 'hello from the world');
    await new Promise(resolve => setTimeout(resolve, 50)); // the fire-and-forget appends land
    const stamps = (await drain(new FsStore(path))).filter(record => record.kind === MESSAGE).map(record => record.at);
    assert.ok(stamps.length > 0, 'the input rode the WAL');
    assert.ok(stamps.every(at => at === 777), 'every stamp is the fixed moment — determinism by injection');
});
