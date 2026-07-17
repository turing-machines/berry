import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// M2 — the foreign-kind worker runs ON the machine. The computer injects
// the machine's OWN harness socket into every call's and service's env
// (COMPUTER_SELF_WIRE), so a foreign harness dials the machine's
// /v1/messages with NO hand-set base_url or key of its own — its
// crossings land on the foreign plane, its spend on the machine's wallet.
// A foreign PROCESS the machine runs, routing its model calls through the
// machine's wire (Topology B). Proven on the HOST executor (127.0.0.1, no
// jail); the docker path injects identically and adds host.docker.internal
// for jail reachability (verified by review — no docker in this suite).
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { HostComputer } = await import('../adapters/computer-host/index.ts');
const { openHarness, openSession, serve } = await import('../actors/index.ts');
const { Metrics } = await import('../core/metrics/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const embedder = await openEmbedder();
const { charsMeter } = await import('../core/meter/index.ts');
const { FsStore } = await import('../adapters/store-fs/index.ts');

const drain = async (store: any) => {
    const records = [];
    for await (const record of store.replay()) records.push(record);
    return records;
};

test('self-wire: an armed computer injects the machine socket into the env, and the surface says so', async () => {
    const computer = new HostComputer({ selfWire: 'http://127.0.0.1:9420', selfWireKey: 'tok-1' });
    const r = await computer.exec('#!/bin/sh\necho "url=$ANTHROPIC_BASE_URL key=$ANTHROPIC_API_KEY"');
    assert.equal(r.exit, 0);
    assert.match(r.out, /url=http:\/\/127\.0\.0\.1:9420 key=tok-1/);
    // the surface states the armed wire — the model plans a program
    // that calls the model itself instead of standing a listener
    assert.match(computer.shape, /THE MODEL WIRE RIDES THE ENV/);
});

test('self-wire: unarmed by default — nothing leaks into the env, no words on the surface', async () => {
    const computer = new HostComputer({}); // COMPUTER_SELF_WIRE unset in this process
    const r = await computer.exec('#!/bin/sh\necho "[$ANTHROPIC_BASE_URL]"');
    assert.match(r.out, /\[\]/);
    assert.ok(!/THE MODEL WIRE/.test(computer.shape), 'an unarmed wire adds no words to the surface');
});

test('self-wire e2e: a foreign harness the machine RUNS dials the machine, lands on the foreign plane', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'ratchet-selfwire-')), 'archive.jsonl');
    const store = new FsStore(path);
    const session = openSession({ model, embedder, store, policy: { BURSTS: 8 } });
    const harness = openHarness({ model, store, meter: charsMeter });
    const server = await serve({ session, metrics: new Metrics(), tokens: ['hk-1'], harness, port: 0 });
    const base = `http://127.0.0.1:${server.address().port}`;
    // the machine arms its own wire and hands the worker a token the socket admits
    const computer = new HostComputer({ selfWire: base, selfWireKey: 'hk-1' });
    try {
        // a foreign harness (a plain node script the machine runs) that
        // dials the model using ONLY the injected env — no base_url, no
        // key of its own anywhere in the body
        const body =
            '#!/bin/sh\n' +
            "node -e '" +
            'fetch(process.env.ANTHROPIC_BASE_URL + "/v1/messages", {' +
            'method:"POST",' +
            'headers:{"x-api-key":process.env.ANTHROPIC_API_KEY,"content-type":"application/json"},' +
            'body:JSON.stringify({model:"claude-x",max_tokens:50,messages:[{role:"user",content:"hello from a worker"}]})' +
            '}).then(r=>r.json()).then(m=>console.log(m.content[0].text)).catch(e=>{console.error(String(e));process.exit(1)})' +
            "'";
        const r = await computer.exec(body, { timeout: 8000 });
        assert.equal(r.exit, 0, r.err);
        assert.match(r.out, /echo: hello from a worker/);

        // the crossing landed on the foreign plane, stamped — the worker
        // carried no wire config of its own; only the machine's injection
        const foreign = (await drain(store)).filter((rec: any) => rec.kind === 'message' && rec.agent === 0);
        assert.ok(
            foreign.some((rec: any) => rec.role === 'user' && rec.guest === true && /hello from a worker/.test(JSON.stringify(rec.content))),
            'the worker prompt lands as a guest user turn',
        );
        assert.ok(
            foreign.some((rec: any) => rec.role === 'assistant' && rec.model === model.id),
            'the burst the machine spoke lands stamped with its model (§15)',
        );
    } finally {
        server.close();
        await session.close();
    }
});
