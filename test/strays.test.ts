import test from 'node:test';
import assert from 'node:assert/strict';

// The carrier table (§8 made total at the read side BY CONSTRUCTION:
// every bound coordinate's message is held from the bind — live or
// replayed — so resolution is one lookup) and the trust of the
// machine's own letters. The failure class both guard: a hard restart
// can cut the EPISODE cursor off the tail while its MESSAGE rows
// survive — a resident's body must not dangle over a journal that
// holds every byte, and the machine's own "did not rise" letter must
// never wear the prompt-injection caution mark.

const { Machine } = await import('../machine/index.ts');
const { FsStore } = await import('../adapters/store-fs/index.ts');
const { scratch } = await import('./harness.ts');

const fakeModel = (): any => ({
    id: 'fake/1',
    budget: 512,
    complete: async () => ({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }),
});

const wake = async (store: any, model: any) => {
    const events: any[] = [];
    const machine: any = new Machine({
        store,
        model,
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 4000, CONTEXT_WINDOW: 12000 },
        on: (event: any, d: any) => {
            events.push({ event, ...d });
            if (event === 'park' && d.agent === machine.fg) machine.port.close();
        },
    });
    await machine.run(null);
    return { machine, events };
};

const BODY = '#!/usr/bin/env node\nconsole.log("the whole tool, byte for byte")';

// The crash-cut archive: the window moved past the bind's carrier, but
// the EPISODE cursor that would have claimed the departed stretch never
// landed (the fsync boundary) — its MESSAGE rows survive, unclaimed.
const crashCut = async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: 'spawn', agent: 1, system: 'init', episode: 1, by: 0 });
    await store.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'record the tool' });
    await store.append({
        kind: 'message', agent: 1, seq: 2, role: 'assistant',
        content: [{ type: 'tool_use', id: 'u1', name: 'record', input: { name: 'fish', body: BODY } }],
    });
    await store.append({ kind: 'bind', name: 'fish', seq: 2, use: 'u1' });
    await store.append({
        kind: 'message', agent: 1, seq: 3, role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'u1', content: '[recorded fish@v1]' }],
    });
    await store.append({ kind: 'message', agent: 1, seq: 4, role: 'assistant', content: 'done' });
    // the window stands PAST the carrier; no EPISODE row claims seqs 1-2
    await store.append({ kind: 'park', agent: 1, system: 'init', episode: 2, window: [3, 4] });
    await store.release();
    return path;
};

test('a bound carrier the crash left in no view resolves from the carrier table — never "lost" over an intact WAL', async () => {
    const path = await crashCut();
    const events: any[] = [];
    const machine: any = new Machine({
        store: new FsStore(path),
        model: fakeModel(),
        policy: {},
        on: (event: any, d: any) => events.push({ event, ...d }),
    });
    await machine.restore();
    // resolution bottoms out at the trajectory: the carrier table holds every bound coordinate the WAL carries
    assert.equal(machine.read('fish'), BODY, 'the body the journal holds is the body the name answers');
    // counted and said (§5): the restore glass names how many were claimed
    const restored = events.find((e: any) => e.event === 'restore');
    assert.equal(restored.strays, 1);
});

test('the strays glass counts only the truly unclaimed — a committed episode is a view, not a stray', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: 'spawn', agent: 1, system: 'init', episode: 1, by: 0 });
    await store.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'record the tool' });
    await store.append({
        kind: 'message', agent: 1, seq: 2, role: 'assistant',
        content: [{ type: 'tool_use', id: 'u1', name: 'record', input: { name: 'fish', body: BODY } }],
    });
    await store.append({ kind: 'bind', name: 'fish', seq: 2, use: 'u1' });
    await store.append({ kind: 'message', agent: 1, seq: 3, role: 'assistant', content: 'the seed' });
    // the EPISODE row DID land: memory claims the carrier, no stray
    await store.append({ kind: 'episode', n: 1, by: 1, seqs: [1, 2], addresses: [null, null], window: [3] });
    await store.append({ kind: 'park', agent: 1, system: 'init', episode: 2, window: [3] });
    await store.release();

    const events: any[] = [];
    const machine: any = new Machine({
        store: new FsStore(path),
        model: fakeModel(),
        policy: {},
        on: (event: any, d: any) => events.push({ event, ...d }),
    });
    await machine.restore();
    assert.equal(machine.read('fish'), BODY);
    assert.equal(events.find((e: any) => e.event === 'restore').strays, undefined, 'nothing to claim, nothing said');
});

test("an agent's death moves no carrier — the table has held the bound body since the bind", async () => {
    // Two lives: the main agent, and a sibling whose window CARRIES a
    // record's bind that never committed to an episode. The carrier
    // table holds the body from the bind itself, so a death is a pure
    // control-plane act — no kill-time sweep, no orphaned body waiting
    // for the next power cycle; this test guards the guarantee, not a
    // sweep.
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: 'spawn', agent: 1, system: 'init', episode: 1, by: 0 });
    await store.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'hi' });
    await store.append({ kind: 'message', agent: 1, seq: 2, role: 'assistant', content: 'hello' });
    await store.append({ kind: 'park', agent: 1, system: 'init', episode: 1, window: [1, 2], focused: true });
    await store.append({ kind: 'spawn', agent: 2, system: 'init', episode: 2, by: 1 });
    await store.append({ kind: 'message', agent: 2, seq: 3, role: 'user', content: 'record the tool' });
    await store.append({
        kind: 'message', agent: 2, seq: 4, role: 'assistant',
        content: [{ type: 'tool_use', id: 'u1', name: 'record', input: { name: 'fish', body: BODY } }],
    });
    await store.append({ kind: 'bind', name: 'fish', seq: 4, use: 'u1' });
    await store.append({ kind: 'message', agent: 2, seq: 5, role: 'assistant', content: 'done' });
    await store.append({ kind: 'park', agent: 2, system: 'init', episode: 3, window: [3, 4, 5] });
    await store.release();

    const machine: any = new Machine({ store: new FsStore(path), model: fakeModel(), policy: {}, on: () => {} });
    await machine.restore();
    assert.equal(machine.read('fish'), BODY, "alive: the sibling's window is the carrier");
    assert.ok(machine.kill(2, 1), 'the sibling dies');
    assert.equal(machine.read('fish'), BODY, 'dead: the binding still resolves — the table held the body all along, no restart owed');
});

test("the machine's own restore letter rides via 'machine' — trust self, never the injection caution", async () => {
    const path = await scratch();
    const store = new FsStore(path);
    await store.append({ kind: 'spawn', agent: 1, system: 'init', episode: 1, by: 0 });
    await store.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'hi' });
    // the agent DRESSES for the resident (the ears follow the kit) —
    // the did-not-rise letter lands only on a wearer, never on the author as such
    await store.append({
        kind: 'message', agent: 1, seq: 2, role: 'assistant',
        content: [{ type: 'tool_use', id: 'u1', name: 'record', input: { name: 'init', body: '---\ntools:\n  - ghost/*\n---\nYou are the boot agent.' } }],
    });
    await store.append({ kind: 'bind', name: 'init', seq: 2, use: 'u1' });
    await store.append({ kind: 'message', agent: 1, seq: 3, role: 'assistant', content: 'hello' });
    await store.append({ kind: 'park', agent: 1, system: 'init', episode: 1, window: [1, 2, 3] });
    // a resident still standing on the journal — this machine mounts no MCP
    // client, so it cannot rise and the letter is owed
    await store.append({ kind: 'daemon', name: 'ghost', by: 1 });
    await store.release();

    const { events } = await wake(new FsStore(path), fakeModel());
    assert.ok(events.some((e: any) => e.event === 'resident-down' && e.name === 'ghost'));
    const letter = events.find((e: any) => e.event === 'op' && e.name === 'percept' && e.input?.from === 'ghost');
    assert.ok(letter, 'the letter landed as a percept');
    assert.equal(letter.input.via, 'machine', "the machine's own words wear the machine's voice");
    assert.equal(letter.trust, 'self', 'zero outside bytes — no caution mark');
});
