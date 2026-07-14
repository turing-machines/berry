import test from 'node:test';
import assert from 'node:assert/strict';

// The trajectory's META facts (CANON §8 carried to the machine's own
// meta-facts): what a message IS — the burst's stop, a rebased seed's
// provenance — and what a birth IS — who spawned it, in which shape —
// are JOURNAL facts, not driver-local variables or in-memory-only
// fields. These tests pin the failure class each field retires:
//   stop        a mid-answer budget cut parked through power-off would
//               resurrect asleep forever if owed-ness lived in a local
//   by/background + answered
//               a tool-shape child would resurrect as an orphan that
//               forgets whom it owes if author/answered were volatile
//   note        a seed re-recognized from its own prose by regex is a
//               classifier that can drift from its writer
//   percept-<seq>  percept ids minted per run would collide across the
//               power boundary in an un-compacted resurrected window

const { Machine, sealPercept } = await import('../machine/index.ts');
const { Messages } = await import('../core/messages/index.ts');
const { openSession } = await import('../actors/index.ts');
const { FsStore } = await import('../adapters/store-fs/index.ts');
const { scratch } = await import('./harness.ts');

// A hand-rolled model: the machine takes injected hardware, so the
// test owns every burst's outcome (the stub dialect is not needed here).
const fakeModel = (script: any[] = []) => {
    const calls: any[] = [];
    return {
        id: 'fake/1',
        budget: 512,
        calls,
        complete: async (request: any) => {
            calls.push(request);
            return script.shift() ?? { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' };
        },
    };
};

// Wake a machine over an archive and let it settle: the world closes at
// the focused agent's park (after any owed burst), optionally speaking
// scripted lines at earlier parks.
const wake = async (store: any, model: any, lines: any[] = []) => {
    const events: any[] = [];
    const queue = [...lines];
    const machine: any = new Machine({
        store,
        model,
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000 },
        on: (event: any, d: any) => {
            events.push({ event, ...d });
            if (event === 'park' && d.agent === machine.fg) {
                if (queue.length > 0) machine.port.put(queue.shift());
                else machine.port.close();
            }
        },
    });
    const stats = await machine.run(null);
    return { machine, events, stats };
};

test('a budget-cut turn stays OWED across power-off: the resurrected agent finishes its answer unprompted', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: 'spawn', agent: 1, system: 'init', episode: 1, by: 0 });
    await store.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'tell me everything' });
    // the burst the budget cut mid-answer — its stop rides the record
    await store.append({ kind: 'message', agent: 1, seq: 2, role: 'assistant', content: 'part one of the answer…', stop: 'max_tokens' });
    await store.append({ kind: 'park', agent: 1, system: 'init', episode: 1, window: [1, 2] });
    await store.release();

    const model = fakeModel();
    const { machine } = await wake(new FsStore(path), model);
    assert.equal(model.calls.length, 1, 'the cut turn owed its continuation — one burst, no new input needed');
    const context = machine.agents.get(1).m.read();
    assert.equal(context.at(-1).role, 'assistant');
    assert.match(JSON.stringify(context.at(-1).content), /done/);
    // the meta survived the boundary on the message itself
    assert.equal(context[1].meta.stop, 'max_tokens');
});

test('a settled turn parks quietly: no stop, nothing owed — the control for the test above', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: 'spawn', agent: 1, system: 'init', episode: 1, by: 0 });
    await store.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'hello' });
    // an old-dialect row: no stop field — absence reads as settled (§10)
    await store.append({ kind: 'message', agent: 1, seq: 2, role: 'assistant', content: 'hello yourself' });
    await store.append({ kind: 'park', agent: 1, system: 'init', episode: 1, window: [1, 2] });
    await store.release();

    const model = fakeModel();
    await wake(new FsStore(path), model);
    assert.equal(model.calls.length, 0, 'a quiescent resurrection owes nothing');
});

test('the tool shape survives power-off: SPAWN carries by/background, PARK carries answered', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: 'spawn', agent: 1, system: 'init', episode: 1, by: 0 });
    await store.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'hi' });
    await store.append({ kind: 'message', agent: 1, seq: 2, role: 'assistant', content: 'hello' });
    await store.append({ kind: 'park', agent: 1, system: 'init', episode: 1, window: [1, 2] });
    // a background (tool-shape) child of agent 1, parked before delivering
    await store.append({ kind: 'spawn', agent: 2, system: 'init', episode: 2, by: 1, background: true });
    await store.append({ kind: 'message', agent: 2, seq: 3, role: 'user', content: 'the task' });
    await store.append({ kind: 'message', agent: 2, seq: 4, role: 'assistant', content: 'answer42' });
    await store.append({ kind: 'park', agent: 2, system: 'init', episode: 2, window: [3, 4] });
    // a second child that DID deliver before the power-off
    await store.append({ kind: 'spawn', agent: 3, system: 'init', episode: 3, by: 1, background: true });
    await store.append({ kind: 'message', agent: 3, seq: 5, role: 'user', content: 'another task' });
    await store.append({ kind: 'message', agent: 3, seq: 6, role: 'assistant', content: 'already told you' });
    await store.append({ kind: 'park', agent: 3, system: 'init', episode: 3, window: [5, 6], answered: true });
    await store.append({ kind: 'focus', agent: 1 });
    await store.release();

    const machine: any = new Machine({ store: new FsStore(path), model: fakeModel(), policy: {} });
    await machine.restore();
    assert.equal(machine.agents.get(1).author, undefined, 'an interactive life owes nobody');
    assert.equal(machine.agents.get(2).author, 1, 'the birth fact came back off SPAWN');
    assert.equal(machine.agents.get(2).answered, false, 'its first answer is still owed');
    assert.equal(machine.agents.get(3).answered, true, 'a delivered answer stays delivered — no double letter');
});

test('the seed note is a tap fact: rebase stamps meta, the message and the tap both carry it', () => {
    let n = 0;
    const seen: any[] = [];
    const m = new Messages(
        () => ++n,
        (role: any, _content: any, seq: any, meta: any) => seen.push({ role, seq, meta }),
    );
    m.append('user', 'the whole conversation');
    m.append('assistant', 'an answer');
    m.rebase('working notes', 2, { note: { kind: 'seed', episode: 7 } });
    assert.deepEqual(m.read()[0].meta, { note: { kind: 'seed', episode: 7 } }, 'the seed knows what it is, in structure');
    assert.deepEqual(seen.at(-1).meta, { note: { kind: 'seed', episode: 7 } }, 'the WAL heard the same fact');
});

test('the look back classifies a seed by its RECORD, not its prose — a suffix-less seed still draws as glass', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: 'spawn', agent: 1, system: 'init', episode: 1, by: 0 });
    await store.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'question' });
    // a seed whose text carries NO "(episode N …)" mark — the regex reader
    // would misdraw it as speech; the note field says what it is
    await store.append({
        kind: 'message', agent: 1, seq: 2, role: 'assistant',
        content: 'plain working notes with no provenance suffix at all',
        note: { kind: 'seed', episode: 3 },
    });
    await store.append({ kind: 'message', agent: 1, seq: 3, role: 'assistant', content: 'ordinary speech' });
    await store.release();

    const session = openSession({ store: new FsStore(path) });
    try {
        const past = await session.backlog();
        const glass = past.find((frame: any) => frame.role === 'glass' && frame.event === 'compact');
        assert.deepEqual(glass, { seq: 2, role: 'glass', event: 'compact', episode: 3 });
        assert.ok(past.some((frame: any) => frame.role === 'assistant' && frame.text === 'ordinary speech'), 'speech still draws as speech');
    } finally {
        await session.close();
    }
});

test('seedValues ignores the machine\'s own forms — an address or a version pin is never a "lost" fact', async () => {
    const { seedValues } = await import('../machine/index.ts');
    const hash = '0'.repeat(63) + '1';
    const values = seedValues(
        `the port is 7343; saved [audio sha256:${hash} · audio/mpeg] as fish-tts@v3; bare ${hash} too (episode 37 committed whole to memory)`,
    );
    assert.ok(values.has('7343'), 'a real value stays watched');
    assert.ok(![...values].some((token: any) => token.includes('sha256') || token.includes(hash)), 'content addresses are recoverable by construction, never lost');
    assert.ok(!values.has('v3'), 'a version pin is registry bookkeeping');
    assert.ok(!values.has('37'), 'the provenance suffix stays stripped');
});

test('a refused burst is a bus fault, never machine death: the event is said, new mail retries, the machine lives', async () => {
    // The model throws past the adapter's whole retry ladder (a 400,
    // an oversized request an old archive still poisons) — a fault that
    // propagated would kill the machine with every sibling on it, and a
    // server whose machine died would keep swallowing /input into a
    // dead port. Instead: burst-fault on the glass, the driver waits for
    // the world to change something, the next line answers.
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: 'spawn', agent: 1, system: 'init', episode: 1, by: 0 });
    await store.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'first ask' });
    await store.append({ kind: 'park', agent: 1, system: 'init', episode: 1, window: [1] });
    await store.release();

    let calls = 0;
    const model: any = {
        id: 'fake/1',
        budget: 512,
        complete: async () => {
            calls += 1;
            if (calls === 1) throw new Error('413 request too large');
            return { content: [{ type: 'text', text: 'answered' }], stop_reason: 'end_turn' };
        },
    };
    const events: any[] = [];
    const machine: any = new Machine({
        store: new FsStore(path),
        model,
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000 },
        on: (event: any, d: any) => {
            events.push({ event, ...d });
            // the world reacts to the fault the way a user does: says
            // something new — which is exactly what un-parks the driver
            if (event === 'burst-fault') machine.port.put('try again');
            if (event === 'park' && d.agent === machine.fg) machine.port.close();
        },
    });
    await machine.run(null);
    assert.ok(events.some((e: any) => e.event === 'burst-fault' && e.message.includes('413')), 'the refusal is said on the glass');
    assert.equal(calls, 2, 'new mail retried the burst — no tight loop, no death');
    const last = machine.agents.get(1).m.read().at(-1);
    assert.match(JSON.stringify(last.content), /answered/, 'the machine lived to answer');
});

test('a failed projection re-arms the compaction, never kills the machine: nothing was evicted', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: 'spawn', agent: 1, system: 'init', episode: 1, by: 0 });
    await store.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'a long conversation head' });
    await store.append({ kind: 'message', agent: 1, seq: 2, role: 'assistant', content: 'a long answer '.repeat(40) });
    await store.append({ kind: 'message', agent: 1, seq: 3, role: 'user', content: 'more' });
    await store.append({ kind: 'park', agent: 1, system: 'init', episode: 1, window: [1, 2, 3] });
    await store.release();

    const model: any = {
        id: 'fake/1',
        budget: 512,
        complete: async (request: any) => {
            // the PROJECTION burst (its trailing block is the compaction
            // instruction) refuses; ordinary bursts answer fine
            const tail = JSON.stringify(request.at(-1)?.content ?? '');
            if (tail.includes('compaction:')) throw new Error('projection refused');
            return { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' };
        },
    };
    const events: any[] = [];
    let fillers = 0;
    const machine: any = new Machine({
        store: new FsStore(path),
        model,
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 10, CONTEXT_WINDOW: 100000 }, // every boundary wants a compaction
        on: (event: any, d: any) => {
            events.push({ event, ...d });
            if (event === 'park' && d.agent === machine.fg) {
                // the fault lands in the background; keep the world talking
                // until the driver has surfaced it at a boundary (capped —
                // a machine that never surfaces it fails the assert below)
                if (!events.some((e: any) => e.event === 'compact-fault') && fillers < 8) {
                    fillers += 1;
                    machine.port.put('go on');
                } else {
                    machine.port.close();
                }
            }
        },
    });
    const stats = await machine.run(null); // resolves — the projection fault never propagates
    assert.ok(events.some((e: any) => e.event === 'compact-fault'), 'the fault is said on the glass');
    assert.ok(stats, 'the run completed: a bus fault of the model is not machine death');
    // §2 held: nothing left the context — the swap never ran
    assert.ok(machine.agents.get(1).m.read().length >= 3, 'the prefix is intact, nothing was evicted');
});

test('percept ids are trajectory coordinates: a resurrected window with old-dialect ids never collides', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: 'spawn', agent: 1, system: 'init', episode: 1, by: 0 });
    await store.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'hi' });
    // an OLD-dialect percept pair (counter id), parked whole — no
    // compaction ever cleared it: exactly the window a per-run counter
    // would collide into
    await store.append({
        kind: 'message', agent: 1, seq: 2, role: 'assistant',
        content: [{ type: 'tool_use', id: 'percept-1', name: 'percept', input: { via: 'post', from: 'agent:9' } }],
    });
    await store.append({
        kind: 'message', agent: 1, seq: 3, role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'percept-1', content: 'old mail' }],
    });
    await store.append({ kind: 'message', agent: 1, seq: 4, role: 'assistant', content: 'noted' });
    await store.append({ kind: 'park', agent: 1, system: 'init', episode: 1, window: [1, 2, 3, 4] });
    await store.release();

    const model = fakeModel();
    const { machine } = await wake(new FsStore(path), model, [sealPercept({ via: 'post', from: 'agent:9' }, 'new mail')]);
    const context = machine.agents.get(1).m.read();
    const uses = context.flatMap((message: any, index: any) =>
        (Array.isArray(message.content) ? message.content : [])
            .filter((block: any) => block.type === 'tool_use' && block.name === 'percept')
            .map((block: any) => ({ id: block.id, seq: machine.agents.get(1).m.seq(index) })),
    );
    assert.equal(uses.length, 2);
    assert.notEqual(uses[0].id, uses[1].id, 'no two percept pairs in one window share an id');
    assert.equal(uses[1].id, `percept-${uses[1].seq}`, 'the fresh id IS its trajectory coordinate');
});
