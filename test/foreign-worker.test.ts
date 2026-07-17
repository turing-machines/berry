import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The foreign-kind worker, end to end and offline. An Anthropic-Messages
// harness (any vendor's agent) POSTs at the harness socket; its crossings
// land on the FOREIGN PLANE (agent 0), stamped in structure — guest (§8),
// model on the burst the machine actually spoke (§15), an external letter
// on a foreign user turn's prose (§6). The window's own look-back — the
// recorded-not-computed replay — renders that foreign trajectory when
// asked for the plane, while a bare foreground read still cannot see it:
// the isolation wall holds. This is the e2e loop of STATION-PLAN.md M0+M1.
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { openHarness, openSession, serve } = await import('../actors/index.ts');
const { Metrics } = await import('../core/metrics/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const embedder = await openEmbedder();
const { charsMeter } = await import('../core/meter/index.ts');
const { FsStore } = await import('../adapters/store-fs/index.ts');
const { LETTER } = await import('../machine/index.ts');

const boot = async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'ratchet-foreign-')), 'archive.jsonl');
    const store = new FsStore(path);
    const session = openSession({ model, embedder, store, policy: { BURSTS: 8 } });
    const harness = openHarness({ model, store, meter: charsMeter });
    const metrics = new Metrics();
    const server = await serve({ session, metrics, tokens: ['hk-1'], harness, port: 0 });
    return { store, session, server, base: `http://127.0.0.1:${server.address().port}` };
};

const drain = async (store: any) => {
    const records = [];
    for await (const record of store.replay()) records.push(record);
    return records;
};

const ask = (base: string, body: any) =>
    fetch(`${base}/v1/messages`, {
        method: 'POST',
        headers: { 'x-api-key': 'hk-1', 'content-type': 'application/json' }, // the harness convention
        body: JSON.stringify(body),
    });

test('a foreign worker: crossings land on the guest plane, stamped, and the window replays them', async () => {
    const { store, session, server, base } = await boot();
    try {
        const res = await ask(base, {
            model: 'claude-x',
            max_tokens: 100,
            messages: [{ role: 'user', content: 'hello from a harness' }],
        });
        assert.equal(res.status, 200);
        const message: any = await res.json();
        assert.match(message.content[0].text, /echo: hello from a harness/);

        // the records are stamped in STRUCTURE (§8/§15/§6) — no reader
        // re-derives what the plane is from prose
        const foreign = (await drain(store)).filter(r => r.kind === 'message' && r.agent === 0);
        assert.equal(foreign.length, 2);
        const [user, burst] = foreign;
        assert.equal(user.role, 'user');
        assert.equal(user.guest, true);
        assert.equal(user.letter?.via, 'guest'); // a foreign user turn's prose is external, never the operator's bare line
        assert.equal(burst.role, 'assistant');
        assert.equal(burst.guest, true);
        assert.equal(burst.model, model.id); // the machine vouches for the model that actually spoke (§15)

        // the window renders the foreign plane when asked for it — the
        // SAME recorded-not-computed replay the live feed draws
        const foreignFeed = await session.backlog(50, null, 0);
        const letterFrame = foreignFeed.find((f: any) => f.role === 'op' && f.name === LETTER);
        assert.ok(letterFrame, 'the user turn draws an external-letter card, not a bare "you" bubble');
        assert.equal(letterFrame.trust, 'external');
        assert.match(letterFrame.content, /hello from a harness/);
        assert.ok(foreignFeed.some((f: any) => f.role === 'assistant' && /echo: hello from a harness/.test(f.text)));

        // the isolation wall holds: a bare foreground read (no plane) does
        // NOT surface the foreign plane's content
        const foreground = await session.backlog(50);
        assert.ok(!foreground.some((f: any) => JSON.stringify(f).includes('hello from a harness')));
    } finally {
        server.close();
        await session.close();
    }
});

test('the guest stamp: only prose is an external letter — a tool_result turn carries none', async () => {
    const { store, session, server, base } = await boot();
    try {
        // a first-contact request whose resent context already carries an
        // assistant turn (with a tool_use) and its tool_result — the
        // harness authored those, not the machine
        await ask(base, {
            model: 'claude-x',
            max_tokens: 100,
            messages: [
                { role: 'user', content: 'first prompt' },
                { role: 'assistant', content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 't1', name: 'probe', input: {} }] },
                { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'the tool ran' }] },
            ],
        });
        const foreign = (await drain(store)).filter(r => r.kind === 'message' && r.agent === 0);
        const prose = foreign.find(r => r.role === 'user' && typeof r.content === 'string');
        const toolResult = foreign.find(r => r.role === 'user' && Array.isArray(r.content));
        const carried = foreign.find(r => r.role === 'assistant' && Array.isArray(r.content) && r.content.some((b: any) => b.type === 'tool_use'));
        assert.equal(prose?.letter?.via, 'guest'); // prose is an external letter
        assert.equal(toolResult?.guest, true);
        assert.equal(toolResult?.letter, undefined); // a tool_result carries no prose — it pairs with its tool_use, never a letter
        assert.equal(carried?.guest, true);
        assert.equal(carried?.model, undefined); // a resent context assistant turn is NOT a burst the machine spoke — no §15 stamp
    } finally {
        server.close();
        await session.close();
    }
});
