import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The named plane and the visit demultiplex. A service's self-wire env
// carries /w/<name> in its base_url — the machine's OWN attribution, no
// harness cooperation — and the socket grants that name a foreign plane
// journaled as a PLANE record. Within one plane a harness multiplexes
// conversations over one wire (its working session, side-calls, retries);
// the socket matches every request to the VISIT whose recorded transcript
// it extends and stamps the visit on each guest record — the window then
// lists each visit as a chat (/planes) and pages one (backlog?plane=&visit=).
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { openHarness, openSession, serve } = await import('../actors/index.ts');
const { Metrics } = await import('../core/metrics/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const embedder = await openEmbedder();
const { charsMeter } = await import('../core/meter/index.ts');
const { FsStore } = await import('../adapters/store-fs/index.ts');

const boot = async (onPulse?: (d: any) => void) => {
    const path = join(await mkdtemp(join(tmpdir(), 'ratchet-visits-')), 'archive.jsonl');
    const store = new FsStore(path);
    const session = openSession({ model, embedder, store, policy: { BURSTS: 8 } });
    const harness = openHarness({ model, store, meter: charsMeter, ...(onPulse ? { on: onPulse } : {}) });
    const server = await serve({ session, metrics: new Metrics(), tokens: ['hk-1'], harness, port: 0 });
    return { store, session, server, base: `http://127.0.0.1:${server.address().port}` };
};

const drain = async (store: any) => {
    const records = [];
    for await (const record of store.replay()) records.push(record);
    return records;
};

const ask = (base: string, path: string, messages: any[]) =>
    fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'x-api-key': 'hk-1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-x', max_tokens: 100, messages }),
    });

test('the named plane: /w/<name> attributes the worker, grants a recorded plane, and the rail lists it', async () => {
    const pulses: any[] = [];
    const { store, session, server, base } = await boot(d => pulses.push(d));
    try {
        const first: any = await (await ask(base, '/w/claude/v1/messages', [{ role: 'user', content: 'find the bug' }])).json();
        // the working session grows: whole context resent + news
        await ask(base, '/w/claude/v1/messages', [
            { role: 'user', content: 'find the bug' },
            { role: 'assistant', content: first.content },
            { role: 'user', content: 'now fix it' },
        ]);
        // a side-call mid-session — a fresh opener the transcript does not
        // contain — lands in its OWN visit, never resetting the working one
        await ask(base, '/w/claude/v1/messages', [{ role: 'user', content: 'Write a short title for this session' }]);

        // the grant is journaled — the allocator's map is recorded state
        const records = await drain(store);
        const grant = records.find(r => r.kind === 'plane');
        assert.equal(grant?.name, 'claude');
        assert.ok(grant.plane < 0, 'a named worker lands in the foreign (negative) space');

        // guest records carry the visit in structure; the side-call sits apart
        const guests = records.filter(r => r.kind === 'message' && r.guest === true && r.agent === grant.plane);
        const working = guests.filter(r => r.visit === 0);
        const side = guests.filter(r => r.visit === 1);
        assert.equal(working.filter(r => r.role === 'user').length, 2, 'the resent context journals once — only news lands');
        assert.equal(side.filter(r => r.role === 'user').length, 1);
        assert.deepEqual(guests.map(r => r.seq), [1, 2, 3, 4, 5, 6], "one plane, one seq line — visits interleave on it");

        // the rail: the plane wears its name and lists both visits with labels
        const planes = await session.foreignPlanes();
        const mine = planes.find((p: any) => p.plane === grant.plane);
        assert.equal(mine?.name, 'claude');
        assert.equal(mine.standing, false); // nothing stands as a service here — read-only, honestly
        assert.equal(mine.visits.length, 2);
        assert.ok(mine.visits.some((v: any) => v.label?.includes('find the bug')));
        assert.ok(mine.visits.some((v: any) => v.label?.includes('Write a short title')));

        // the socket's pulse named the worker on every completion
        assert.ok(pulses.every(p => p.plane === grant.plane && p.name === 'claude'));
        assert.deepEqual(pulses.map(p => p.visit), [0, 0, 1]);

        // the wire door pages a NEGATIVE plane and one visit (the signed
        // form is a lawful selection — the regression this test pins)
        const page: any = await (
            await fetch(`${base}/backlog?plane=${grant.plane}&visit=1`, { headers: { authorization: 'Bearer hk-1' } })
        ).json();
        assert.ok(page.some((f: any) => JSON.stringify(f).includes('Write a short title')));
        assert.ok(!page.some((f: any) => JSON.stringify(f).includes('find the bug')), 'the visit cut holds');
    } finally {
        server.close();
        await session.close();
    }
});

test('the wear gate: a side-call quoting the session verbatim never lands in the working visit', async () => {
    const { store, session, server, base } = await boot();
    const speak = (system: string) =>
        fetch(`${base}/w/claude/v1/messages`, {
            method: 'POST',
            headers: { 'x-api-key': 'hk-1', 'content-type': 'application/json' },
            body: JSON.stringify({ model: 'claude-x', max_tokens: 100, system, messages: [{ role: 'user', content: 'the shared opener' }] }),
        });
    try {
        // the working loop opens a session under its own system prompt
        await speak('You are the working loop.');
        // the title generator quotes the opener VERBATIM — the exact
        // face, another system: by content alone this is the lost-reply
        // retry shape, and only the wear tells the two callers apart
        await speak('Write a short title for the session.');
        const guests = (await drain(store)).filter(r => r.kind === 'message' && r.guest === true);
        const working = guests.filter(r => r.visit === 0);
        const side = guests.filter(r => r.visit === 1);
        assert.equal(working.length, 2, 'the working visit holds its own turn and burst — nothing else');
        assert.equal(side.length, 2, 'the side-call is its own conversation, its opener journaled under its own visit');
    } finally {
        server.close();
        await session.close();
    }
});

test('wear never breaks an extending match: a redressed system continues the conversation', async () => {
    const { store, session, server, base } = await boot();
    const speak = (system: string, messages: any[]) =>
        fetch(`${base}/w/claude/v1/messages`, {
            method: 'POST',
            headers: { 'x-api-key': 'hk-1', 'content-type': 'application/json' },
            body: JSON.stringify({ model: 'claude-x', max_tokens: 100, system, messages }),
        });
    try {
        const first: any = await (await speak('workspace state: clean', [{ role: 'user', content: 'begin' }])).json();
        // the harness redressed its system mid-conversation (workspace
        // state rides there) — the resent transcript is the evidence,
        // and the visit continues
        await speak('workspace state: dirty', [
            { role: 'user', content: 'begin' },
            { role: 'assistant', content: first.content },
            { role: 'user', content: 'continue' },
        ]);
        const guests = (await drain(store)).filter(r => r.kind === 'message' && r.guest === true);
        assert.ok(guests.every(r => r.visit === 0), 'one conversation, however the system drifts');
        assert.equal(guests.filter(r => r.role === 'user').length, 2, 'the resent prefix lands nothing twice');
    } finally {
        server.close();
        await session.close();
    }
});

test('an aside stays off the chat list: a toolless one-turn side-call is marked, a working chat is not', async () => {
    const { session, server, base } = await boot();
    const speak = (body: any) =>
        fetch(`${base}/w/claude/v1/messages`, {
            method: 'POST',
            headers: { 'x-api-key': 'hk-1', 'content-type': 'application/json' },
            body: JSON.stringify({ model: 'claude-x', max_tokens: 100, ...body }),
        });
    try {
        // the working conversation carries its toolset
        await speak({
            system: 'You are the working loop.',
            tools: [{ name: 'probe', description: 'a door', input_schema: { type: 'object', properties: {} } }],
            messages: [{ role: 'user', content: 'do the work' }],
        });
        // the side computation offers no doors and speaks once
        await speak({ system: 'Write a short title.', messages: [{ role: 'user', content: 'the transcript to title' }] });
        const planes = await session.foreignPlanes();
        const mine = planes.find((p: any) => p.name === 'claude');
        const working = mine.visits.find((v: any) => v.label?.includes('do the work'));
        const side = mine.visits.find((v: any) => v.label?.includes('transcript to title'));
        assert.equal(working.aside, undefined, 'a conversation with doors is a chat');
        assert.equal(side.aside, true, 'a toolless one-turn call is an aside — witnessed, never a tab');
    } finally {
        server.close();
        await session.close();
    }
});

test('a retry resends what the archive holds — nothing lands twice', async () => {
    const { store, session, server, base } = await boot();
    try {
        await ask(base, '/w/claude/v1/messages', [{ role: 'user', content: 'the one prompt' }]);
        // the reply never reached the harness; it resends the identical context
        await ask(base, '/w/claude/v1/messages', [{ role: 'user', content: 'the one prompt' }]);
        const guests = (await drain(store)).filter(r => r.kind === 'message' && r.guest === true);
        assert.equal(guests.filter(r => r.role === 'user').length, 1, 'the retried context adds no duplicate turns');
        assert.equal(guests.filter(r => r.role === 'assistant').length, 2, 'each completion the machine spoke is vouched for');
        assert.ok(guests.every(r => r.visit === 0), 'a retry stays in its visit');
    } finally {
        server.close();
        await session.close();
    }
});

test('the warm-up: a restarted socket continues every coordinate off the journal', async () => {
    const { store, session, server, base } = await boot();
    try {
        const first: any = await (await ask(base, '/w/claude/v1/messages', [{ role: 'user', content: 'before the restart' }])).json();
        // a NEW socket over the same journal — the restart
        const reborn = openHarness({ model, store, meter: charsMeter });
        await reborn.complete(
            {
                messages: [
                    { role: 'user', content: 'before the restart' },
                    { role: 'assistant', content: first.content },
                    { role: 'user', content: 'after the restart' },
                ],
            },
            undefined,
            { name: 'claude' },
        );
        const records = await drain(store);
        assert.equal(records.filter(r => r.kind === 'plane').length, 1, 'the grant is read back, never re-minted');
        const guests = records.filter(r => r.kind === 'message' && r.guest === true);
        assert.deepEqual(guests.map(r => r.seq), [1, 2, 3, 4], 'seqs continue — no restart at 1 over a held trajectory');
        assert.ok(guests.every(r => r.visit === 0), 'the conversation is recognized across the power boundary');
        assert.equal(guests.filter(r => r.role === 'user').length, 2, 'the resent prefix lands nothing twice');
    } finally {
        server.close();
        await session.close();
    }
});

test('one channel in: /input with `to` types at a standing service — and 404s honestly when nothing stands', async () => {
    const { session, server, base } = await boot();
    try {
        const answer = await fetch(`${base}/input`, {
            method: 'POST',
            headers: { authorization: 'Bearer hk-1', 'content-type': 'application/json' },
            body: JSON.stringify({ text: 'anyone home?', to: 'ghost' }),
        });
        assert.equal(answer.status, 404);
        // attachments never ride a stdin line — the mailbox is their one channel
        const refused = await fetch(`${base}/input`, {
            method: 'POST',
            headers: { authorization: 'Bearer hk-1', 'content-type': 'application/json' },
            body: JSON.stringify({ text: 'with a file', to: 'ghost', attachments: [{ ref: 'sha256:x' }] }),
        });
        assert.equal(refused.status, 400);
    } finally {
        server.close();
        await session.close();
    }
});

test('guest coordinates never lean into the native space: the machine replays past them', async () => {
    // a journal holding ONLY a guest trajectory (high seqs) must not
    // inflate the native id clock or the native trajectory table — the
    // guest is a tenancy log the machine witnessed, never its own life
    const path = join(await mkdtemp(join(tmpdir(), 'ratchet-visits-')), 'archive.jsonl');
    const store = new FsStore(path);
    for (let seq = 1; seq <= 5; seq++) {
        await store.append({ kind: 'message', agent: 0, seq, at: seq, guest: true, visit: 0, role: 'user', content: `guest line ${seq}`, letter: { via: 'guest', from: 'harness' } });
    }
    const session = openSession({ model, embedder, store, policy: { BURSTS: 8 } });
    try {
        const foreground = await session.backlog(50);
        assert.equal(foreground.length, 0, 'a bare foreground read sees no guest bytes');
        const plane = await session.backlog(50, null, 0);
        assert.equal(plane.length, 5);
    } finally {
        await session.close();
    }
});
