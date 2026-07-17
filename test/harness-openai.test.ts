import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// M4 — the harness socket's OpenAI FACE. A foreign harness on the OpenAI
// wire (chat/completions) is INTERCEPTED and run on the machine's OWN
// model, whatever it asked for; its crossings land on the foreign plane
// in the machine's block dialect, and the reply comes back OpenAI-shaped.
// The point is not the framework — it is the FORMAT: Anthropic or OpenAI,
// either way the harness runs on the machine's provider and model.
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { openHarness, openSession, serve } = await import('../actors/index.ts');
const { Metrics } = await import('../core/metrics/index.ts');
const { model, fromOpenAIRequest, toOpenAIMessage } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const embedder = await openEmbedder();
const { charsMeter } = await import('../core/meter/index.ts');
const { FsStore } = await import('../adapters/store-fs/index.ts');

const boot = async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'ratchet-openai-')), 'archive.jsonl');
    const store = new FsStore(path);
    const session = openSession({ model, embedder, store, policy: { BURSTS: 8 } });
    const harness = openHarness({ model, store, meter: charsMeter });
    const server = await serve({ session, metrics: new Metrics(), tokens: ['hk-1'], harness, port: 0 });
    return { store, session, server, base: `http://127.0.0.1:${server.address().port}` };
};
const drain = async (store: any) => {
    const r = [];
    for await (const x of store.replay()) r.push(x);
    return r;
};

test('the OpenAI face decodes a request and encodes a reply — the inverse of the outbound bends', () => {
    const decoded = fromOpenAIRequest({
        model: 'gpt-4o',
        messages: [
            { role: 'system', content: 'be terse' },
            { role: 'user', content: 'hi' },
            { role: 'assistant', content: 'ok', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'probe', arguments: '{"w":1}' } }] },
            { role: 'tool', tool_call_id: 'c1', content: 'done' },
        ],
        tools: [{ type: 'function', function: { name: 'probe', description: 'p', parameters: { type: 'object', properties: {} } } }],
    });
    assert.equal(decoded.model, 'gpt-4o');
    assert.equal(decoded.system, 'be terse');
    assert.equal(decoded.messages[0].content, 'hi');
    assert.equal(decoded.messages[1].content[0].type, 'text'); // assistant text
    assert.equal(decoded.messages[1].content[1].type, 'tool_use');
    assert.equal(decoded.messages[1].content[1].name, 'probe');
    assert.deepEqual(decoded.messages[1].content[1].input, { w: 1 });
    assert.equal(decoded.messages[2].content[0].type, 'tool_result'); // tool role → a tool_result block
    assert.equal(decoded.tools![0].input_schema.type, 'object');

    const enc = toOpenAIMessage({ content: [{ type: 'text', text: 'hello' }], stop_reason: 'end_turn' });
    assert.equal(enc.message.content, 'hello');
    assert.equal(enc.finish_reason, 'stop');
    const encTool = toOpenAIMessage({ content: [{ type: 'tool_use', id: 't1', name: 'probe', input: { a: 1 } }], stop_reason: 'tool_use' });
    assert.equal(encTool.message.content, null);
    assert.equal(encTool.finish_reason, 'tool_calls');
    assert.equal(encTool.message.tool_calls[0].function.name, 'probe');
    assert.equal(encTool.message.tool_calls[0].function.arguments, '{"a":1}');
});

test('interception: an OpenAI-format harness runs on the MACHINE model, journaled truthfully', async () => {
    const { store, session, server, base } = await boot();
    try {
        const res = await fetch(`${base}/v1/chat/completions`, {
            method: 'POST',
            headers: { authorization: 'Bearer hk-1', 'content-type': 'application/json' }, // the OpenAI convention
            body: JSON.stringify({ model: 'gpt-4o', messages: [{ role: 'user', content: 'hello from openai' }] }),
        });
        assert.equal(res.status, 200);
        const body: any = await res.json();
        assert.equal(body.object, 'chat.completion');
        assert.equal(body.model, 'gpt-4o'); // the wire ECHOES what was asked — cosmetic, keeps a strict client content
        assert.match(body.choices[0].message.content, /echo: hello from openai/); // ...but the MACHINE's model answered
        assert.equal(body.choices[0].finish_reason, 'stop');
        assert.ok(body.usage.total_tokens > 0);

        // the journal is the machine's block dialect on the foreign plane,
        // stamped with the model that ACTUALLY spoke (§15) — never gpt-4o
        const foreign = (await drain(store)).filter((r: any) => r.kind === 'message' && r.agent === 0);
        assert.ok(foreign.some((r: any) => r.role === 'user' && r.guest === true && /hello from openai/.test(JSON.stringify(r.content))));
        const burst = foreign.find((r: any) => r.role === 'assistant');
        assert.equal(burst.model, model.id, 'the burst is stamped with the machine model, not the requested one');
        assert.notEqual(burst.model, 'gpt-4o');
    } finally {
        server.close();
        await session.close();
    }
});

test('the OpenAI face streams chat.completion.chunk and carries tool_calls whole', async () => {
    const { session, server, base } = await boot();
    try {
        const res = await fetch(`${base}/v1/chat/completions`, {
            method: 'POST',
            headers: { authorization: 'Bearer hk-1', 'content-type': 'application/json' },
            body: JSON.stringify({
                model: 'gpt-4o',
                stream: true,
                tools: [{ type: 'function', function: { name: 'probe', parameters: { type: 'object', properties: {} } } }],
                messages: [{ role: 'user', content: 'stub:probe {"word":"crane"}' }],
            }),
        });
        assert.equal(res.status, 200);
        const sse = await res.text();
        assert.match(sse, /"object":"chat.completion.chunk"/);
        assert.match(sse, /"tool_calls"/);
        assert.ok(sse.includes('probe') && sse.includes('crane'), 'the tool call rode the stream');
        assert.match(sse, /"finish_reason":"tool_calls"/);
        assert.match(sse, /data: \[DONE\]/);
    } finally {
        server.close();
        await session.close();
    }
});
