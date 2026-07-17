import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// M3 — a plane per worker. Many foreign harnesses share one socket; each
// gets its OWN plane (a distinct foreign agent id the socket resolves
// from x-berry-plane), so their delta cursors and seqs never collide, and
// the window can list + page each worker on its own. Attributed planes
// are NEGATIVE — disjoint from the native agent table (positive) — so a
// foreign caller can never name a native agent.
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
    const path = join(await mkdtemp(join(tmpdir(), 'ratchet-planes-')), 'archive.jsonl');
    const store = new FsStore(path);
    const session = openSession({ model, embedder, store, policy: { BURSTS: 8 } });
    const harness = openHarness({ model, store, meter: charsMeter });
    const server = await serve({ session, metrics: new Metrics(), tokens: ['hk-1'], harness, port: 0 });
    return { store, session, server, base: `http://127.0.0.1:${server.address().port}` };
};

const ask = (base: string, plane: string | null, content: string) =>
    fetch(`${base}/v1/messages`, {
        method: 'POST',
        headers: { 'x-api-key': 'hk-1', 'content-type': 'application/json', ...(plane !== null ? { 'x-berry-plane': plane } : {}) },
        body: JSON.stringify({ model: 'claude-x', max_tokens: 50, messages: [{ role: 'user', content }] }),
    });

test('a plane per worker: distinct headers land on distinct negative planes, listed and isolated', async () => {
    const { session, server, base } = await boot();
    try {
        await ask(base, '0', 'i am worker zero');
        await ask(base, '1', 'i am worker one');
        await ask(base, null, 'i am anonymous');

        const planes = await session.foreignPlanes();
        const ids = planes.map((p: any) => p.plane).sort((a: number, b: number) => a - b);
        assert.deepEqual(ids, [-2, -1, 0]); // worker 1 -> -2, worker 0 -> -1, anonymous -> 0
        for (const p of planes) assert.ok(p.plane <= 0, 'a foreign plane never collides with a native agent (positive)');

        // each worker's own conversation, isolated on its plane
        const w0 = await session.backlog(50, null, -1);
        assert.ok(w0.some((f: any) => JSON.stringify(f).includes('i am worker zero')));
        assert.ok(!w0.some((f: any) => JSON.stringify(f).includes('worker one')), 'worker planes do not bleed');
        const anon = await session.backlog(50, null, 0);
        assert.ok(anon.some((f: any) => JSON.stringify(f).includes('i am anonymous')));
    } finally {
        server.close();
        await session.close();
    }
});

test('per-plane cursors: interleaved workers keep separate delta cursors and seqs — no corruption', async () => {
    const { store, session, server, base } = await boot();
    try {
        const a1: any = await (await ask(base, '5', 'A first')).json(); // worker 5 -> plane -6
        await ask(base, '6', 'B first'); // worker 6 -> plane -7, its OWN cursor
        // A resends its whole context + a new line: only A's NEWS must
        // land, and only on A's plane — B's interleaved call must not have
        // moved A's cursor
        await fetch(`${base}/v1/messages`, {
            method: 'POST',
            headers: { 'x-api-key': 'hk-1', 'content-type': 'application/json', 'x-berry-plane': '5' },
            body: JSON.stringify({
                model: 'claude-x',
                max_tokens: 50,
                messages: [
                    { role: 'user', content: 'A first' },
                    { role: 'assistant', content: a1.content },
                    { role: 'user', content: 'A second' },
                ],
            }),
        });

        const foreign = [];
        for await (const r of store.replay()) if (r.kind === 'message' && r.guest === true) foreign.push(r);
        const aPlane = foreign.filter((r: any) => r.agent === -6);
        const bPlane = foreign.filter((r: any) => r.agent === -7);
        assert.equal(aPlane.filter((r: any) => r.role === 'user').length, 2, "only A's two news user turns — never the resent context");
        assert.equal(bPlane.filter((r: any) => r.role === 'user').length, 1, "B untouched by A's resend");
        // each plane's seqs are its own, monotonic from 1 (no cross-plane collision)
        assert.deepEqual(aPlane.map((r: any) => r.seq), [1, 2, 3, 4]);
        assert.deepEqual(bPlane.map((r: any) => r.seq), [1, 2]);
    } finally {
        server.close();
        await session.close();
    }
});

test('the plane wall: no header value can ever name a native agent', () => {
    const harness = openHarness({ model });
    assert.equal(harness.plane(undefined), 0); // anonymous
    assert.equal(harness.plane('0'), -1);
    assert.equal(harness.plane('41'), -42);
    assert.equal(harness.plane('not-a-number'), 0); // malformed → anonymous, never a native id
    assert.equal(harness.plane('-3'), 0); // a signed value is malformed → anonymous
    assert.ok(harness.plane('999999999') < 0, 'always the foreign (negative) space');
});
