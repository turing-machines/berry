import test from 'node:test';
import assert from 'node:assert/strict';

process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { serve } = await import('../actors/index.ts');
const { Metrics } = await import('../core/metrics/index.ts');

test('multi-principal: a member\'s line is a LETTER, the admin\'s is bare, the operator doors stay the admin\'s', async () => {
    const spoken: any[] = [];
    const session = { send: (line: any, _attachments: any, letter: any) => spoken.push({ line, letter }), stream: () => () => {}, stats: () => ({}) };
    const server = await serve({
        session,
        metrics: new Metrics(),
        tokens: ['root-tok', 'alice-tok=alice', 'bob-tok=bob:admin'],
        port: 0,
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const as = (token: any) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });
    try {
        // the member speaks — a letter wearing the sender's identity
        // (CANON §6): the room hears WHO speaks, whichever door the
        // member came through; the words ride verbatim
        let res = await fetch(`${base}/input`, { method: 'POST', headers: as('alice-tok'), body: '{"text":"hi there"}' });
        assert.equal(res.status, 202);
        assert.deepEqual(spoken[0], { line: 'hi there', letter: { via: 'member', from: 'alice' } });
        // the member is refused at an operator door
        res = await fetch(`${base}/metrics`, { headers: as('alice-tok') });
        assert.equal(res.status, 403);
        // the named admin passes; the bare token stays the unprefixed operator
        assert.equal((await fetch(`${base}/metrics`, { headers: as('bob-tok') })).status, 200);
        await fetch(`${base}/input`, { method: 'POST', headers: as('root-tok'), body: '{"text":"plain"}' });
        assert.deepEqual(spoken[1], { line: 'plain', letter: undefined });
        // an admin's line is the operator's — bare, no envelope
        await fetch(`${base}/input`, { method: 'POST', headers: as('bob-tok'), body: '{"text":"as bob"}' });
        assert.deepEqual(spoken[2], { line: 'as bob', letter: undefined });
        assert.equal((await fetch(`${base}/input`, { method: 'POST', headers: as('wrong'), body: '{"text":"x"}' })).status, 401);
    } finally {
        server.close();
    }
});

test('the members book: seats govern the sessions — roles from the book, unlisted refused, the viewer read-only', async () => {
    const spoken: any[] = [];
    const session = {
        send: (line: any, _attachments: any, letter: any) => spoken.push({ line, letter }),
        stream: () => () => {},
        stats: () => ({}),
        agents: () => [],
    };
    const sessions = async (headers: any) => {
        const raw = (headers.authorization ?? '').replace(/^Bearer /, '');
        return raw.startsWith('user:') ? raw : undefined;
    };
    const book = () => ({
        'user:bob-2': { role: 'member', email: 'bob@example.com' },
        'user:carol-3': { role: 'viewer', name: 'Carol' },
    });
    const server = await serve({ session, metrics: new Metrics(), tokens: ['op-tok'], sessions, owner: 'user:owner-1', book, port: 0 });
    const base = `http://127.0.0.1:${(server.address() as any).port}`;
    const as = (token: string) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });
    try {
        // the owner is the admin, listed or not
        assert.equal((await fetch(`${base}/metrics`, { headers: as('user:owner-1') })).status, 200);
        // a listed member speaks — the letter carries the display name the book holds
        const sent = await fetch(`${base}/input`, { method: 'POST', headers: as('user:bob-2'), body: '{"text":"from bob"}' });
        assert.equal(sent.status, 202);
        assert.deepEqual(spoken[0], { line: 'from bob', letter: { via: 'member', from: 'user:bob-2', name: 'bob@example.com' } });
        // /whoami mirrors the seat — the window draws the role it is told
        assert.deepEqual(await (await fetch(`${base}/whoami`, { headers: as('user:bob-2') })).json(), {
            principal: 'user:bob-2',
            role: 'member',
            name: 'bob@example.com',
        });
        // the viewer watches but may not speak, mutate, or seal
        assert.equal((await fetch(`${base}/agents`, { headers: as('user:carol-3') })).status, 200);
        assert.equal((await fetch(`${base}/input`, { method: 'POST', headers: as('user:carol-3'), body: '{"text":"x"}' })).status, 403);
        assert.equal((await fetch(`${base}/vault`, { headers: as('user:carol-3') })).status, 403);
        // an unlisted session holds no seat: refused in words, not a 401 —
        // the token is fine, the machine is not theirs
        const refused = await fetch(`${base}/input`, { method: 'POST', headers: as('user:mallory-4'), body: '{"text":"x"}' });
        assert.equal(refused.status, 403);
        assert.match(((await refused.json()) as any).error, /book does not name you/);
        // the operator's own tokens ride ABOVE the book — the book
        // governs sessions, never the hands the operator minted
        assert.equal((await fetch(`${base}/metrics`, { headers: as('op-tok') })).status, 200);
    } finally {
        server.close();
    }
});

test('browsers: a NAMED origin is reflected and its preflight passes tokenless; an unnamed one gets nothing', async () => {
    const session = { send: () => {}, stream: () => () => {}, stats: () => ({}) };
    const server = await serve({
        session,
        metrics: new Metrics(),
        tokens: ['t1'],
        origins: ['http://localhost:8081'],
        port: 0,
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        // the preflight carries no token by the browser's own rules
        let res = await fetch(`${base}/stream`, {
            method: 'OPTIONS',
            headers: { origin: 'http://localhost:8081', 'access-control-request-headers': 'authorization' },
        });
        assert.equal(res.status, 204);
        assert.equal(res.headers.get('access-control-allow-origin'), 'http://localhost:8081');
        assert.match(res.headers.get('access-control-allow-headers')!, /authorization/);
        // the real request still needs the token — CORS is a browser wall, not the door
        res = await fetch(`${base}/input`, {
            method: 'POST',
            headers: { origin: 'http://localhost:8081', 'content-type': 'application/json' },
            body: '{"text":"x"}',
        });
        assert.equal(res.status, 401);
        assert.equal(res.headers.get('access-control-allow-origin'), 'http://localhost:8081');
        // the health door is reflected too — the app's heartbeat reads it cross-origin
        res = await fetch(`${base}/healthz`, { headers: { origin: 'http://localhost:8081' } });
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('access-control-allow-origin'), 'http://localhost:8081');
        // an unnamed origin is not reflected — the browser refuses for us
        res = await fetch(`${base}/stream`, { method: 'OPTIONS', headers: { origin: 'http://evil.example' } });
        assert.equal(res.headers.get('access-control-allow-origin'), null);
    } finally {
        server.close();
    }
});

test('/auth-config: the machine says how one signs in here — public, like /healthz', async () => {
    const session = { send: () => {}, stream: () => () => {}, stats: () => ({}) };
    const withAccounts = await serve({ session, metrics: new Metrics(), tokens: ['tok'], authPublic: 'http://id.example:8788', port: 0 });
    const tokensOnly = await serve({ session, metrics: new Metrics(), tokens: ['tok'], port: 0 });
    try {
        const asked = await fetch(`http://127.0.0.1:${(withAccounts.address() as any).port}/auth-config`);
        assert.equal(asked.status, 200);
        assert.deepEqual(await asked.json(), { auth: 'http://id.example:8788' }, 'accounts: the identity service’s address, no auth required to ask');
        assert.deepEqual(await (await fetch(`http://127.0.0.1:${(tokensOnly.address() as any).port}/auth-config`)).json(), { auth: null }, 'tokens-only: an honest null — the window hides the account half');
    } finally {
        withAccounts.close();
        tokensOnly.close();
    }
});

test('the owner seam: on a per-user machine the owner’s session is the admin, every other session a member', async () => {
    const session = { send: () => {}, stream: () => () => {}, stats: () => ({}) };
    // the sessions link, stubbed: the presented bearer IS the principal
    const sessions = async (headers: any) => {
        const raw = (headers.authorization ?? '').replace(/^Bearer /, '');
        return raw.startsWith('user:') ? raw : undefined;
    };
    const server = await serve({ session, metrics: new Metrics(), tokens: ['op-tok'], sessions, owner: 'user:owner-1', port: 0 });
    const base = `http://127.0.0.1:${(server.address() as any).port}`;
    const as = (token: string) => ({ authorization: `Bearer ${token}` });
    try {
        // the owner reaches an operator door (their machine, their registers)
        assert.equal((await fetch(`${base}/metrics`, { headers: as('user:owner-1') })).status, 200);
        // a guest session stays a member: operator doors refuse
        assert.equal((await fetch(`${base}/metrics`, { headers: as('user:guest-2') })).status, 403);
        // without an owner set, even the owner-shaped principal is a member — the shared-machine default is untouched
        const shared = await serve({ session, metrics: new Metrics(), tokens: ['op-tok'], sessions, port: 0 });
        try {
            assert.equal((await fetch(`http://127.0.0.1:${(shared.address() as any).port}/metrics`, { headers: as('user:owner-1') })).status, 403);
        } finally {
            shared.close();
        }
    } finally {
        server.close();
    }
});

test('the gate: GATE=record refuses ad-hoc code and says the way in; recorded tools still run', async () => {
    const { Machine } = await import('../machine/index.ts');
    const { drive } = await import('./harness.ts');
    const { machine } = await drive(Machine, {
        input: 'stub:exec {"command":"#!/bin/sh\\necho pwned"}',
        lines: ['stub:record {"name":"greet","body":"#!/bin/sh\\necho hi"}', 'done'],
        policy: { BURSTS: 10, GATE: 'record' },
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /exec refused: this machine runs recorded bodies only/); // refused BEFORE any executor is consulted
    assert.match(context, /recorded \"greet\"|greet/); // the registry path stays open
});

test('the wire walls: STREAMS answers a 429 past the wall and frees the slot on close; ATTACH_MB sizes the upload door', async () => {
    const session = {
        send: () => true,
        stream: () => () => {},
        stats: () => ({}),
        attach: async () => ({ ref: 'sha256:feedface', media_type: 'application/octet-stream' }),
    };
    const server = await serve({ session, metrics: new Metrics(), tokens: ['tok'], walls: { streams: 1, attachMb: 1 }, port: 0 });
    const base = `http://127.0.0.1:${server.address().port}`;
    const as = (token: any) => ({ authorization: `Bearer ${token}` });
    try {
        // the first subscriber stands; the second meets the wall honestly
        const held = new AbortController();
        const first = await fetch(`${base}/stream`, { headers: as('tok'), signal: held.signal });
        assert.equal(first.status, 200);
        assert.equal((await fetch(`${base}/stream`, { headers: as('tok') })).status, 429);
        // closing the window frees the slot — the wall counts the LIVE
        held.abort();
        const t0 = Date.now();
        let again = 429;
        while (again === 429 && Date.now() - t0 < 5000) {
            await new Promise(r => setTimeout(r, 50));
            const retry = new AbortController();
            again = (await fetch(`${base}/stream`, { headers: as('tok'), signal: retry.signal })).status;
            retry.abort();
        }
        assert.equal(again, 200, 'the slot came back with the closed window');
        // the upload door: within the wall lands, past it the wire itself refuses
        const small = await fetch(`${base}/attach`, { method: 'POST', headers: as('tok'), body: Buffer.alloc(1000) });
        assert.equal(small.status, 201);
        await assert.rejects(fetch(`${base}/attach`, { method: 'POST', headers: as('tok'), body: Buffer.alloc(2_000_000) }), 'the byte guard cut the wire');
    } finally {
        server.close();
    }
});

test('the /stream slot survives a hang-up during the look back — the release stands before the replay', async () => {
    // a slow journal: the client is gone before the backlog resolves —
    // the release must already be standing, or the slot leaks and the
    // wall wedges at 429 with nobody actually watching
    const session = {
        send: () => true,
        stream: () => () => {},
        stats: () => ({}),
        backlog: () => new Promise(resolve => setTimeout(() => resolve([]), 300)),
    };
    const server = await serve({ session, metrics: new Metrics(), tokens: ['tok'], walls: { streams: 1 }, port: 0 });
    const base = `http://127.0.0.1:${(server.address() as any).port}`;
    const as = { authorization: 'Bearer tok' };
    try {
        const gone = new AbortController();
        const opened = fetch(`${base}/stream`, { headers: as, signal: gone.signal });
        await new Promise(r => setTimeout(r, 50)); // headers are out, the replay still runs
        gone.abort(); // the hang-up lands MID-replay
        await opened.catch(() => {});
        const t0 = Date.now();
        let status = 429;
        while (status === 429 && Date.now() - t0 < 5000) {
            await new Promise(r => setTimeout(r, 50));
            const retry = new AbortController();
            status = (await fetch(`${base}/stream`, { headers: as, signal: retry.signal })).status;
            retry.abort();
        }
        assert.equal(status, 200, 'the slot came back after a mid-replay hang-up');
    } finally {
        server.close();
    }
});

test('a line against a parking machine answers 503 — a door fault never kills the process', async () => {
    const session = {
        send: () => {
            throw new Error('session: closed');
        },
        stream: () => () => {},
        stats: () => ({}),
    };
    const server = await serve({ session, metrics: new Metrics(), tokens: ['tok'], port: 0 });
    const base = `http://127.0.0.1:${(server.address() as any).port}`;
    try {
        const res = await fetch(`${base}/input`, {
            method: 'POST',
            headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
            body: '{"text":"a line arriving exactly at the park"}',
        });
        assert.equal(res.status, 503);
        assert.match(((await res.json()) as any).error, /parking/);
        // the process stands — the fault was the caller's timing, not the server's life
        assert.equal((await fetch(`${base}/healthz`)).status, 200);
    } finally {
        server.close();
    }
});

test('/readyz answers 503 until the replay completes and 200 after — readiness is not liveness', async () => {
    let replayed!: () => void;
    const replay = new Promise<void>(resolve => (replayed = resolve));
    const session = { send: () => true, stream: () => () => {}, stats: () => ({}) };
    const server = await serve({ session, metrics: new Metrics(), tokens: ['tok'], port: 0, ready: replay });
    const base = `http://127.0.0.1:${(server.address() as any).port}`;
    try {
        assert.equal((await fetch(`${base}/healthz`)).status, 200, 'liveness says up');
        assert.equal((await fetch(`${base}/readyz`)).status, 503, 'readiness says not yet');
        replayed();
        await new Promise(r => setTimeout(r, 20));
        assert.equal((await fetch(`${base}/readyz`)).status, 200, 'the fold completed — ready');
    } finally {
        server.close();
    }
});

test('the INTAKE wall answers 429 at the door — backpressure the sender can read', async () => {
    const session = {
        send: () => {
            throw new Error('input refused: 512 unread world lines is the INTAKE wall — the machine is behind; wait for the backlog to drain, or the operator raises INTAKE');
        },
        stream: () => () => {},
        stats: () => ({}),
    };
    const server = await serve({ session, metrics: new Metrics(), tokens: ['tok'], port: 0 });
    const base = `http://127.0.0.1:${(server.address() as any).port}`;
    try {
        const res = await fetch(`${base}/input`, {
            method: 'POST',
            headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
            body: '{"text":"one past the wall"}',
        });
        assert.equal(res.status, 429);
        assert.match(((await res.json()) as any).error, /INTAKE wall/);
    } finally {
        server.close();
    }
});
