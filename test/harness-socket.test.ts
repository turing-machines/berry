import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The harness socket, offline: an Anthropic-Messages client (any
// harness) against the stub model, its trajectory landing on the
// foreign plane of the machine's own archive.
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { openHarness, openSession, serve } = await import('../actors/index.ts');
const { Metrics } = await import('../core/metrics/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const embedder = await openEmbedder();
const { charsMeter } = await import('../core/meter/index.ts');
const { FsStore } = await import('../adapters/store-fs/index.ts');

const boot = async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'ratchet-harness-')), 'archive.jsonl');
    const store = new FsStore(path);
    const session = openSession({ model, embedder, store, policy: { BURSTS: 8 } });
    const harness = openHarness({ model, store, meter: charsMeter });
    const metrics = new Metrics();
    const server = await serve({ session, metrics, tokens: ['hk-1'], harness, port: 0 });
    return { store, session, server, base: `http://127.0.0.1:${server.address().port}`, path };
};

const drain = async (store: any) => {
    const records = [];
    for await (const record of store.replay()) records.push(record);
    return records;
};

test('the harness socket: Anthropic dialect in, envelope out, the foreign trajectory journaled', async () => {
    const { store, session, server, base } = await boot();
    try {
        const res = await fetch(`${base}/v1/messages`, {
            method: 'POST',
            headers: { 'x-api-key': 'hk-1', 'content-type': 'application/json' }, // the harness convention
            body: JSON.stringify({
                model: 'claude-x',
                max_tokens: 100,
                messages: [{ role: 'user', content: 'hello from a harness' }],
            }),
        });
        assert.equal(res.status, 200);
        const message: any = await res.json();
        assert.equal(message.type, 'message');
        assert.equal(message.role, 'assistant');
        assert.equal(message.model, 'claude-x'); // the envelope answers what was asked
        assert.match(message.content[0].text, /echo: hello from a harness/);
        assert.equal(message.stop_reason, 'end_turn');
        assert.ok(message.usage.input_tokens > 0);

        // the foreign plane holds both sides of the exchange, agent 0
        const foreign = (await drain(store)).filter(r => r.kind === 'message' && r.agent === 0);
        assert.equal(foreign.length, 2);
        assert.equal(foreign[0].content, 'hello from a harness');

        // the delta cursor: a second call resends context, only the news lands
        await fetch(`${base}/v1/messages`, {
            method: 'POST',
            headers: { 'x-api-key': 'hk-1', 'content-type': 'application/json' },
            body: JSON.stringify({
                model: 'claude-x',
                max_tokens: 100,
                messages: [
                    { role: 'user', content: 'hello from a harness' },
                    { role: 'assistant', content: message.content },
                    { role: 'user', content: 'second line' },
                ],
            }),
        });
        const after = (await drain(store)).filter(r => r.kind === 'message' && r.agent === 0);
        assert.equal(after.length, 4); // +1 news +1 reply — never a repeated full context
    } finally {
        server.close();
        await session.close();
    }
});

test('the harness socket streams the protocol and carries tool_use whole', async () => {
    const { session, server, base } = await boot();
    try {
        const res = await fetch(`${base}/v1/messages`, {
            method: 'POST',
            headers: { 'x-api-key': 'hk-1', 'content-type': 'application/json' },
            body: JSON.stringify({
                model: 'claude-x',
                max_tokens: 100,
                stream: true,
                tools: [{ name: 'probe', description: 'p', input_schema: { type: 'object', properties: {} } }],
                messages: [{ role: 'user', content: 'stub:probe {"word":"crane"}' }],
            }),
        });
        assert.equal(res.status, 200);
        const sse = await res.text();
        assert.match(sse, /event: message_start/);
        assert.match(sse, /"type":"tool_use"/);
        assert.match(sse, /input_json_delta/);
        assert.ok(sse.includes('word') && sse.includes('crane'), 'the tool input rode the delta (escaped JSON)');
        assert.match(sse, /"stop_reason":"tool_use"/);
        assert.match(sse, /event: message_stop/);
    } finally {
        server.close();
        await session.close();
    }
});
