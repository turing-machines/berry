import test from 'node:test';
import assert from 'node:assert/strict';

// A plain id (no '/') keeps the module off the OpenRouter path, so the
// import neither searches parent .env files nor needs any key — the
// client is constructed lazily, on first use.
process.env.MODEL = 'test-model';
const { toMessages } = await import('../adapters/model/index.ts');

test('same-author neighbours merge into one API message', () => {
    const api = toMessages([
        { role: 'user', content: 'a' },
        { role: 'user', content: 'b' },
        { role: 'assistant', content: 'c' },
    ]);
    assert.equal(api.length, 2);
    assert.equal(api[0]!.role, 'user');
    assert.deepEqual(
        api[0]!.content.map((b: any) => b.text),
        ['a', 'b'],
    );
});

test('empty string messages are skipped', () => {
    const api = toMessages([
        { role: 'user', content: '' },
        { role: 'user', content: 'real' },
    ]);
    assert.equal(api.length, 1);
    assert.equal(api[0]!.content.length, 1);
});

test('a trailing assistant text is prefill: trailing whitespace trimmed', () => {
    const api = toMessages([
        { role: 'user', content: 'q' },
        { role: 'assistant', content: 'seed with tail   \n' },
    ]);
    const last = api[api.length - 1];
    assert.equal(last!.role, 'assistant');
    assert.equal(last!.content[last!.content.length - 1].text, 'seed with tail');
});

test('one cache breakpoint rides the end of M', () => {
    const api = toMessages([
        { role: 'user', content: 'q' },
        { role: 'assistant', content: 'a' },
    ]);
    const blocks = api.flatMap(msg => msg.content);
    const marked = blocks.filter(b => b.cache_control);
    assert.equal(marked.length, 1);
    assert.equal(marked[0], blocks[blocks.length - 1]);
});

test('an all-empty M yields an empty request instead of a crash', () => {
    assert.deepEqual(toMessages([{ role: 'user', content: '' }]), []);
    assert.deepEqual(toMessages([]), []);
});

test('block content passes through with tool_use intact', () => {
    const api = toMessages([
        {
            role: 'assistant',
            content: [
                { type: 'text', text: 'calling' },
                { type: 'tool_use', id: 't', name: 'load', input: { name: 'x' } },
            ],
        },
    ]);
    assert.equal(api[0]!.content[1].type, 'tool_use');
    assert.equal(api[0]!.content[1].name, 'load');
});

// --- seam #4: the retry story — classification, pacing, the loop ---

test('transient: transport codes, 429 and 5xx, SDK deadline phrases — and honest 4xx are NOT', async () => {
    const { transient } = await import('../adapters/model/index.ts');
    assert.ok(transient({ code: 'ECONNRESET' }));
    assert.ok(transient({ cause: { code: 'UND_ERR_SOCKET' } }));
    assert.ok(transient({ status: 429 }));
    assert.ok(transient({ status: 500 }));
    assert.ok(transient({ status: 503 }));
    assert.ok(transient({ message: 'fetch failed' }));
    assert.ok(transient({ message: 'Request timed out.' }));
    assert.ok(!transient({ status: 400, message: 'max_tokens is required' }), 'a malformed request never retries');
    assert.ok(!transient({ status: 401 }), 'a bad key never retries');
    assert.ok(!transient({ message: 'boom' }));
});

test('retryDelay: Retry-After wins (seconds and HTTP-date forms), clamped; else jittered backoff', async () => {
    const { retryDelay } = await import('../adapters/model/index.ts');
    // seconds form, via a Headers instance (the SDKs carry one)
    assert.equal(retryDelay(0, { headers: new Headers({ 'retry-after': '2' }) }), 2000);
    // plain-record form (older SDK shapes)
    assert.equal(retryDelay(3, { headers: { 'retry-after': '1' } }), 1000);
    // HTTP-date form lands near its distance
    const date = retryDelay(0, { headers: { 'retry-after': new Date(Date.now() + 3000).toUTCString() } });
    assert.ok(date > 1000 && date <= 3000, `an HTTP-date Retry-After is honored (${date} ms)`);
    // a provider asking for ten minutes is clamped — one opinion never hangs a burst
    assert.equal(retryDelay(0, { headers: { 'retry-after': '600' } }), 60_000);
    // no header: exponential backoff, jittered into [backoff/2, backoff]
    assert.equal(retryDelay(0, { status: 500 }, () => 0), 250);
    assert.equal(retryDelay(0, { status: 500 }, () => 1), 500);
    assert.equal(retryDelay(2, { status: 500 }, () => 0), 1000);
    assert.equal(retryDelay(2, { status: 500 }, () => 1), 2000);
    // the cap holds for late attempts too
    assert.equal(retryDelay(20, { status: 500 }, () => 1), 60_000);
});

test('seam #4 re-issues through transient faults: a 429 with Retry-After, a 500, then a clean stream', async () => {
    const { createServer } = await import('node:http');
    let hits = 0;
    const server = createServer((req, res) => {
        if ((req.url ?? '').endsWith('/models')) {
            return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[]}');
        }
        hits++;
        if (hits === 1) return void res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '0' }).end('{"error":"paused"}');
        if (hits === 2) return void res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"boom"}');
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'answer' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
    });
    await new Promise<void>(resolve => server.listen(0, () => resolve()));
    const port = (server.address() as any).port;
    const { llm } = await import('../adapters/model/index.ts');
    const retries: any[] = [];
    try {
        const out = await llm([{ role: 'user', content: 'q' }], {
            wire: { model: 'vendor/model', url: `http://127.0.0.1:${port}/v1`, key: 'k', budget: 128, temperature: 0, reasoningOff: false },
            onRetry: (attempt: any, wait: any, err: any) => retries.push({ attempt, wait, status: err?.status }),
        } as any);
        assert.equal(retries.length, 2, 'both faults were re-issued, not thrown');
        assert.equal(retries[0].status, 429);
        assert.equal(retries[0].wait, 0, "the provider's Retry-After: 0 was honored verbatim");
        assert.equal(retries[1].status, 500);
        assert.ok(retries[1].wait >= 500 && retries[1].wait <= 1000, `attempt 1 backs off jittered (${retries[1].wait} ms)`);
        assert.deepEqual(out.content, [{ type: 'text', text: 'answer' }]);
        assert.equal(out.stop_reason, 'end_turn');
    } finally {
        server.close();
    }
});

test('seam #4 gives up honestly: a non-transient fault throws on the spot, no retry burned', async () => {
    const { createServer } = await import('node:http');
    let hits = 0;
    const server = createServer((req, res) => {
        if ((req.url ?? '').endsWith('/models')) {
            return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[]}');
        }
        hits++;
        res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"who are you"}');
    });
    await new Promise<void>(resolve => server.listen(0, () => resolve()));
    const port = (server.address() as any).port;
    const { llm } = await import('../adapters/model/index.ts');
    const retries: any[] = [];
    try {
        await assert.rejects(
            llm([{ role: 'user', content: 'q' }], {
                wire: { model: 'vendor/model', url: `http://127.0.0.1:${port}/v1`, key: 'k', budget: 128, temperature: 0, reasoningOff: false },
                onRetry: (attempt: any, wait: any) => retries.push({ attempt, wait }),
            } as any),
            (err: any) => err?.status === 401,
        );
        assert.equal(hits, 1, 'one ask, one honest refusal');
        assert.equal(retries.length, 0);
    } finally {
        server.close();
    }
});

test('the anthropic wire keeps SDK retries OFF and wears the per-attempt timeout — seam #4 owns the retry story on BOTH wires', async () => {
    process.env.ANTHROPIC_API_KEY ??= 'test-key'; // the SDK demands a key at construction; no wire is dialed
    const { anthropicClient } = await import('../adapters/model/index.ts');
    const client: any = anthropicClient();
    // SDK retries UNDER the seam's ladder would multiply attempts
    // (~15 per burst on a provider 429) and stretch every failure by
    // the SDK's own backoff — the ladder is the one retry diary.
    assert.equal(client.maxRetries, 0, 'SDK retries stay off');
    assert.equal(client.timeout, Number(process.env.WIRE_TIMEOUT_MS ?? 8 * 60_000), 'a hung attempt dies into a retry, never a spinner');
});

test('the wire lanes: the gate bounds in-flight attempts FIFO, a queued preemption leaves at once, 0 disarms', async () => {
    const { laneGate } = await import('../adapters/model/index.ts');
    const gate = laneGate(() => 2);
    assert.equal(await gate.acquire(), true);
    assert.equal(await gate.acquire(), true);
    assert.equal(gate.held(), 2);
    let entered = false;
    const queued = gate.acquire().then((held: boolean) => {
        entered = true;
        return held;
    });
    await new Promise(r => setTimeout(r, 10));
    assert.equal(entered, false, 'the third waits its turn');
    gate.vacate();
    assert.equal(await queued, true);
    assert.equal(gate.held(), 2, 'the freed lane went to exactly one waiter');
    // a preemption in queue rejects at once — the abort is the machine's own act
    const control = new AbortController();
    const preempted = gate.acquire(control.signal);
    control.abort();
    await assert.rejects(preempted, /preempted while queued/);
    gate.vacate();
    gate.vacate();
    assert.equal(gate.held(), 0);
    // the self-host default: no wall, nothing held
    const open = laneGate(() => 0);
    assert.equal(await open.acquire(), false);
});
