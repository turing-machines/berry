import test from 'node:test';
import assert from 'node:assert/strict';

// The served machine, offline: the session door and its transport
// adapter over the stub model — the platform surface as a unit
// test. Env precedes the src imports (the live-test convention).
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { openSession, serve } = await import('../actors/index.ts');
const { Metrics } = await import('../core/metrics/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const embedder = await openEmbedder();
const hardware = { model, embedder };

test('the session door: send, stream, stats, close — the one handle a surface holds', async () => {
    const session = openSession({ ...hardware, policy: { BURSTS: 8 } });
    const frames: any[] = [];
    const off = session.stream((frame: any) => frames.push(frame));
    session.send('hello door');
    // the run parks after answering; the close is the world's goodbye
    await new Promise(resolve => setTimeout(resolve, 300));
    const stats = session.stats();
    assert.equal(stats.agents, 1);
    off();
    const run = await session.close();
    assert.equal(run.lives, 1);
    assert.ok(frames.some(f => f.type === 'token'));
    assert.match(
        frames.filter(f => f.type === 'token').map(f => f.token).join(''),
        /echo: hello door/,
    );
    assert.ok(frames.some(f => f.type === 'event' && f.event === 'park'));
    assert.throws(() => session.send('too late'), /closed/);
});

test('the server: refuses to start open, guards every door but health, speaks SSE', async () => {
    assert.throws(() => serve({ session: null, metrics: new Metrics(), tokens: [] }), /refusing to start open/);

    const metrics = new Metrics();
    const session = openSession({ ...hardware, policy: { BURSTS: 8 }, on: event => metrics.fold(event) });
    const server = await serve({ session, metrics, tokens: ['secret-1'], port: 0 });
    const base = `http://127.0.0.1:${server.address().port}`;
    const auth = { authorization: 'Bearer secret-1' };
    try {
        const consume = async (res: any) => {
            await res.text();
            return res.status;
        };
        assert.equal(await consume(await fetch(`${base}/healthz`)), 200); // content-free, auth-free
        assert.equal(await consume(await fetch(`${base}/metrics`)), 401); // everything else guarded
        assert.equal(await consume(await fetch(`${base}/input`, { method: 'POST', headers: auth, body: 'not json' })), 400);

        const stream = await fetch(`${base}/stream`, { headers: auth });
        const accepted = await fetch(`${base}/input`, {
            method: 'POST',
            headers: { ...auth, 'content-type': 'application/json' },
            body: JSON.stringify({ text: 'over the wire' }),
        });
        assert.equal(await consume(accepted), 202);

        // the stub streams word-wise: the spoken text is the JOIN of the
        // token frames, never one substring of the raw SSE bytes
        const reader = stream.body!.getReader();
        let sse = '';
        const spoken = () =>
            [...sse.matchAll(/"token":"([^"]*)"/g)].map(m => m[1]).join('');
        while (!spoken().includes('echo: over the wire')) {
            const { value, done } = await reader.read();
            if (done) break;
            sse += Buffer.from(value).toString();
        }
        assert.match(sse, /"type":"token"/);
        assert.ok(spoken().includes('echo: over the wire'));
        await reader.cancel();

        const scraped = await (await fetch(`${base}/metrics`, { headers: auth })).text();
        assert.match(scraped, /ratchet_events_total\{event="instr"\}/);
        assert.match(scraped, /ratchet_agents 1/);
    } finally {
        server.close();
        await session.close();
    }
});

test("the doors door: /doors serves the standing public links — the browser pane's seed", async () => {
    const session = openSession({ ...hardware, policy: {} });
    const server = await serve({ session, metrics: new Metrics(), tokens: ['t1'], port: 0 });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const refused = await fetch(`${base}/doors`);
        await refused.text();
        assert.equal(refused.status, 401, 'guarded like every door');
        // a machine with nothing standing answers the empty truth, never
        // a fault — the pane simply has no chips (the links-filled path
        // is the machine's own: test/service.test.ts, the watched bind)
        const listed = await (await fetch(`${base}/doors`, { headers: { authorization: 'Bearer t1' } })).json();
        assert.deepEqual(listed, []);
    } finally {
        server.close();
        await session.close();
    }
});

test('the agents doors: /agents lists who runs, /focus is the TUI /fg over the wire', async () => {
    const session = openSession({ ...hardware, policy: {} });
    const server = await serve({ session, metrics: new Metrics(), tokens: ['t1'], port: 0 });
    const base = `http://127.0.0.1:${server.address().port}`;
    const auth = { authorization: 'Bearer t1' };
    const json = { ...auth, 'content-type': 'application/json' };
    try {
        session.send('hello');
        await new Promise(resolve => setTimeout(resolve, 300));
        // a window-spawned sibling: focus does NOT move (a task must not steal the foreground)
        const agent = await session.spawn('init', 'work quietly');
        await new Promise(resolve => setTimeout(resolve, 300));

        let listed: any = await (await fetch(`${base}/agents`, { headers: auth })).json();
        assert.equal(listed.length, 2);
        assert.equal(listed.find((agent: any) => agent.focused).agent, 1, 'the window spawn left the foreground alone');
        assert.ok(listed.every((agent: any) => typeof agent.system === 'string' && Number.isInteger(agent.episode)));

        // the move: the machine journals it and answers with a focus event
        const moved = await fetch(`${base}/focus`, { method: 'POST', headers: json, body: JSON.stringify({ agent }) });
        assert.equal(moved.status, 200);
        listed = await (await fetch(`${base}/agents`, { headers: auth })).json();
        assert.equal(listed.find((agent: any) => agent.focused).agent, agent);

        // nobody there — said, never thrown
        assert.equal((await fetch(`${base}/focus`, { method: 'POST', headers: json, body: '{"agent":99}' })).status, 404);
        assert.equal((await fetch(`${base}/focus`, { method: 'POST', headers: json, body: 'not json' })).status, 400);

        // /kill — the window's close button on one agent: the world may
        // end even the focused one (focus falls back), the last live
        // agent refuses (409 — machines are closed, never emptied).
        const killed = await fetch(`${base}/kill`, { method: 'POST', headers: json, body: JSON.stringify({ agent }) });
        assert.equal(killed.status, 200);
        listed = await (await fetch(`${base}/agents`, { headers: auth })).json();
        assert.equal(listed.length, 1, 'the table holds the living only');
        assert.equal(listed[0].focused, true, 'the terminal returned to the survivor');
        assert.equal((await fetch(`${base}/kill`, { method: 'POST', headers: json, body: JSON.stringify({ agent }) })).status, 404);
        assert.equal(
            (await fetch(`${base}/kill`, { method: 'POST', headers: json, body: JSON.stringify({ agent: listed[0].agent }) })).status,
            409,
        );
    } finally {
        server.close();
        await session.close();
    }
});

test('the INTAKE wall: a flooded machine refuses the next world line in words — backpressure, never unbounded growth', async () => {
    // a wire that never answers: every sent line queues behind the
    // hung burst (RX plus the focused mailbox — the two unbounded
    // queues the wall reads as one backlog)
    const hung = {
        id: 'stub/hung',
        budget: 128,
        complete: (_m: any, { signal }: any) =>
            new Promise<any>(resolve => {
                signal?.addEventListener('abort', () => resolve({ content: [], stop_reason: 'preempted' }));
            }),
    };
    const session = openSession({ model: hung, embedder, policy: { INTAKE: 3, PREEMPT: false, PARK_GRACE_MS: 100 } });
    try {
        session.send('the line the wire never answers'); // starts the run
        session.send('queued 1');
        session.send('queued 2');
        session.send('queued 3');
        assert.throws(
            () => session.send('one past the wall'),
            /INTAKE wall/,
            'the wall refuses in words, naming itself and the cure',
        );
    } finally {
        await session.close(); // the park grace cuts the hung wire
    }
});
