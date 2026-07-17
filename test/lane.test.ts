import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FsStore } from '../adapters/store-fs/index.ts';
import { openLanes } from '../core/lane/index.ts';

// THE LANE LEDGER (core/lane) and the resident lanes (RESIDENT §F): a
// standing body's voice and typed lines land on its OWN plane — its
// life reads as a chat — through the ONE allocator the harness socket
// shares, so a name always answers one plane and one seq line.
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { Machine } = await import('../machine/index.ts');
const { openSession } = await import('../actors/session.ts');
const { openHarness } = await import('../actors/harness.ts');
const { HostComputer } = await import('../adapters/computer-host/index.ts');
const { PLANE, MESSAGE } = await import('../core/store/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const { connectMcp } = await import('../adapters/mcp-sdk/index.ts');
const { systemClock } = await import('../adapters/clock-system/index.ts');
const embedder = await openEmbedder();

const scratch = async () => join(await mkdtemp(join(tmpdir(), 'ratchet-lane-test-')), 'archive.jsonl');
const journalOf = (path: any) => readFileSync(path, 'utf8').trim().split('\n').map((s: string) => JSON.parse(s));
const say = (name: string, input: any) => `stub:${name} ${JSON.stringify(input)}`;
const dress = (...kit: string[]) =>
    say('record', { name: 'init', body: ['---', 'tools:', ...kit.map(entry => `  - ${entry}`), '---', 'You are the boot agent.'].join('\n') });

const lanesOver = (store: any) => openLanes({ store, clock: systemClock });

test('a service voice line lands on its own lane: PLANE grant + guest record wearing the stdio wire', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    const machine: any = new Machine({
        model,
        embedder,
        computer: new HostComputer(),
        mcp: connectMcp,
        store,
        lanes: lanesOver(store),
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 8000, CONTEXT_WINDOW: 24000, PREEMPT: false, BOOT_RESIDENTS: 0 },
        on: (event: any, d: any) => {
            if (event === 'bind' && d.binding?.name === 'init') {
                machine.port.put(say('connect', { name: 'ticker', command: 'echo one-voice-line' }));
            }
            if (event === 'resident-mail' && d.name === 'ticker') machine.port.close();
        },
    });
    await machine.restore();
    const watchdog = setTimeout(() => machine.port.close(), 8000);
    (watchdog as any).unref?.();
    await machine.run(dress('ticker/*'));
    clearTimeout(watchdog);
    // the voice appends are fire-and-forget but chained; give the tail a beat
    await new Promise(resolve => setTimeout(resolve, 200));
    await store.release?.();

    const journal = journalOf(path);
    const grant = journal.find((r: any) => r.kind === PLANE && r.name === 'ticker');
    assert.ok(grant, 'the lane grant is journaled as a PLANE record');
    assert.ok(grant.plane < 0, 'a named lane is a negative plane — disjoint from the native table');
    const voice = journal.filter((r: any) => r.kind === MESSAGE && r.agent === grant.plane && r.guest === true && r.wire === 'stdio');
    assert.ok(voice.length >= 1, 'the voice line landed on the resident lane');
    assert.equal(voice[0].role, 'assistant');
    assert.match(String(voice[0].content), /one-voice-line/);
});

test('a typed stdin line lands on the lane as a user letter; the harness socket shares the same plane', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    const lanes = lanesOver(store);
    let spoken = false;
    const machine: any = new Machine({
        model,
        embedder,
        computer: new HostComputer(),
        mcp: connectMcp,
        store,
        lanes,
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 8000, CONTEXT_WINDOW: 24000, PREEMPT: false, BOOT_RESIDENTS: 0 },
        on: (event: any, d: any) => {
            if (event === 'bind' && d.binding?.name === 'init') {
                machine.port.put(say('connect', { name: 'cat-line', command: 'cat' }));
            }
            if (event === 'connect' && d.name === 'cat-line' && !spoken) {
                spoken = true;
                assert.equal(machine.write('cat-line', 'typed-hello'), 'ok');
            }
            if (event === 'resident-mail' && d.name === 'cat-line') machine.port.close();
        },
    });
    await machine.restore();
    const watchdog = setTimeout(() => machine.port.close(), 8000);
    (watchdog as any).unref?.();
    await machine.run(dress('cat-line/*'));
    clearTimeout(watchdog);
    await new Promise(resolve => setTimeout(resolve, 200));

    // the harness socket, handed the SAME ledger, lands on the SAME plane
    const harness = openHarness({ model: { id: 'stub', complete: async () => ({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }) }, store, lanes });
    await harness.complete({ messages: [{ role: 'user', content: 'hi' }] }, undefined, { name: 'cat-line' });
    await store.release?.();

    const journal = journalOf(path);
    const grants = journal.filter((r: any) => r.kind === PLANE && r.name === 'cat-line');
    assert.equal(grants.length, 1, 'one grant, whoever appends — the ledger is shared');
    const plane = grants[0].plane;
    const typed = journal.find((r: any) => r.kind === MESSAGE && r.agent === plane && r.wire === 'stdio' && r.role === 'user');
    assert.ok(typed, 'the typed line landed on the lane');
    assert.equal(typed.letter?.via, 'stdin');
    assert.equal(typed.content, 'typed-hello');
    const socketTurns = journal.filter((r: any) => r.kind === MESSAGE && r.agent === plane && r.guest === true && r.wire === undefined);
    assert.ok(socketTurns.length >= 2, 'the socket turns share the lane');
    const seqs = journal.filter((r: any) => r.kind === MESSAGE && r.agent === plane).map((r: any) => r.seq);
    assert.equal(new Set(seqs).size, seqs.length, 'one seq line per plane — no collisions across writers');
});

test('the roster is ONE list: natives, foreign lanes and silent standers in one shape, no kind field', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    const lanes = lanesOver(store);
    const session = openSession({
        model,
        embedder,
        computer: new HostComputer(),
        mcp: connectMcp,
        store,
        lanes,
        policy: { COMPACT_THRESHOLD: 8000, CONTEXT_WINDOW: 24000, PREEMPT: false, BOOT_RESIDENTS: 0 },
    });
    session.send(say('connect', { name: 'lister', command: 'sleep 5' }));
    // the connect door answers within the turn; the roster reads after it
    await new Promise(resolve => setTimeout(resolve, 1500));
    const roster = await session.roster();
    assert.ok(Array.isArray(roster));
    const native = roster.find((entry: any) => entry.agent !== undefined);
    assert.ok(native, 'the native agent is on the one list');
    assert.equal(native.ear, true);
    assert.equal(native.plane, native.agent);
    const stander = roster.find((entry: any) => entry.name === 'lister');
    assert.ok(stander, 'the standing body is on the one list');
    assert.equal(stander.standing, true);
    assert.equal(stander.ear, true, 'a raw-line wire accepts typed lines');
    for (const entry of roster) assert.ok(!('kind' in entry), 'no kind field anywhere (RESIDENT §B)');
    await session.close();
});
