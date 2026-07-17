import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// THE SOCKET TURN, end to end (RESIDENT §D: doors ride the mind
// socket): a cooperative caller drives a FULL multi-door computation of
// a native agent purely through /v1/messages — the machine dispatches
// every door inside the socket's own loop and lands the whole
// trajectory on the agent's own M; the caller's body carries no
// dispatch table. The native driver keeps running in parallel
// (the parked loop is untouched by the socket's computation).
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { openHarness, openSession, serve } = await import('../actors/index.ts');
const { Metrics } = await import('../core/metrics/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const embedder = await openEmbedder();
const { charsMeter } = await import('../core/meter/index.ts');
const { FsStore } = await import('../adapters/store-fs/index.ts');

const drain = async (store: any) => {
    const records: any[] = [];
    for await (const record of store.replay()) records.push(record);
    return records;
};

const boot = async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'ratchet-socket-turn-')), 'archive.jsonl');
    const store = new FsStore(path);
    const session = openSession({ model, embedder, store });
    const harness = openHarness({
        model,
        store,
        meter: charsMeter,
        doors: { turn: (agent: number, input: any, onToken?: (token: string) => void) => session.socketTurn(agent, input, onToken) },
    });
    const metrics = new Metrics();
    const server = await serve({ session, metrics, tokens: ['hk-1'], harness, port: 0 });
    return { store, session, server, base: `http://127.0.0.1:${(server.address() as any).port}` };
};

test('a multi-door turn drives purely through /v1/messages: doors machine-side, trajectory on the native M', async () => {
    const { store, session, server, base } = await boot();
    try {
        // boot the machine and let init park — the socket computes a
        // resting context (the native loop keeps the wait point). The
        // run's promise resolves only at close; the park is the signal.
        void session.resume();
        await session.ready();
        while (!session.agents().some((held: any) => held.agent === 1 && held.resting === true)) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        // one wake line asks TWO doors (the stub model turns each
        // stub: line into a tool_use): record a text, then look it up —
        // a genuine multi-door computation with a dependency between
        // the crossings' effects
        const wake = 'stub:record {"name":"socket-note","body":"the socket wrote this"}\nstub:lookup {"name":"socket-note"}';
        const res = await fetch(`${base}/v1/messages`, {
            method: 'POST',
            headers: { 'x-api-key': 'hk-1', 'content-type': 'application/json', 'x-berry-agent': '1' },
            body: JSON.stringify({ model: 'claude-x', max_tokens: 200, messages: [{ role: 'user', content: wake }] }),
        });
        assert.equal(res.status, 200);
        const message: any = await res.json();
        assert.equal(message.type, 'message');
        assert.equal(message.stop_reason, 'end_turn');
        // the final burst is the computation's REST — text, no unanswered asks
        assert.ok(message.content.some((block: any) => block.type === 'text'));
        assert.ok(!message.content.some((block: any) => block.type === 'tool_use'));

        // the doors really ran machine-side: the registry holds the record
        const artifact = await session.artifact('socket-note');
        assert.ok(artifact, 'the record door ran inside the socket');
        assert.match(String(artifact.body), /the socket wrote this/);

        // the whole trajectory is on the NATIVE agent's M (never a
        // guest plane): the wake line, a burst carrying two tool_use
        // blocks, their tool_results, and the rest
        const native = (await drain(store)).filter(r => r.kind === 'message' && r.agent === 1);
        assert.ok(native.some(r => r.role === 'user' && String(r.content).includes('stub:record')), 'the wake line landed on M');
        const asksSpoken = native.filter(r => r.role === 'assistant' && Array.isArray(r.content) && r.content.some((b: any) => b.type === 'tool_use'));
        assert.ok(asksSpoken.length >= 1, 'the door-asking burst landed on M');
        const results = native.filter(r => r.role === 'user' && Array.isArray(r.content) && r.content.some((b: any) => b.type === 'tool_result'));
        assert.ok(results.length >= 1, 'the door results landed on M');
        assert.ok(!(await drain(store)).some(r => r.kind === 'message' && r.guest === true), 'a native context journals no guest records');
    } finally {
        await new Promise(resolve => server.close(resolve));
        await session.close();
    }
});
