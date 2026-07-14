import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The artifact doors — glass over the namespace, whole: "artifact" is
// the glass's noun for the named whole (a note, a skill, a film), and
// no artifact CATEGORY ever enters the machine (§11) — the doors
// answer ONE shape (text as body, media as its ref through the blob
// door) and the version line answers every pin forever (the ratchet).
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { openSession, serve } = await import('../actors/index.ts');
const { Metrics } = await import('../core/metrics/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const { FsStore } = await import('../adapters/store-fs/index.ts');
const hardware = { model, embedder: await openEmbedder() };
const settle = (ms: any) => new Promise(resolve => setTimeout(resolve, ms));

test('artifacts: the version line answers every pin — latest by name, the past by number', async () => {
    const session = openSession({ ...hardware, policy: { BURSTS: 20 } });
    try {
        session.send('stub:record {"name":"note","body":"the first draft"}');
        await settle(300);
        session.send('stub:record {"name":"note","body":"the second draft"}');
        await settle(300);

        // the list is the WHOLE namespace — boot bindings (init, compact,
        // resident) are artifacts too; the viewer hides nothing
        const listed = await session.artifacts();
        assert.ok(listed.some((entry: any) => entry.name === 'init'));
        assert.deepEqual(listed.find((entry: any) => entry.name === 'note'), { name: 'note', version: 2 });
        assert.deepEqual(await session.artifact('note'), { name: 'note', version: 2, body: 'the second draft' });
        // the pin: rebinding moved the pointer, never the past
        assert.deepEqual(await session.artifact('note', 1), { name: 'note', version: 1, body: 'the first draft' });
        // honest absences: an unbound name, a pin that never was
        assert.equal(await session.artifact('nope'), null);
        assert.equal(await session.artifact('note', 9), null);
    } finally {
        await session.close();
    }
});

test('artifacts: a window that only LOOKS still sees the archive — the read joins the one replay', async () => {
    const journal = join(mkdtempSync(join(tmpdir(), 'artifacts-')), 'archive.jsonl');
    const first = openSession({ ...hardware, store: new FsStore(journal), policy: { BURSTS: 20 } });
    first.send('stub:record {"name":"note","body":"survives the power boundary"}');
    await settle(300);
    await first.close(); // power-off

    // the next serve boots; NOBODY speaks — the viewer opens the tab
    // (a read that skips the replay would show a feed alive off the
    // journal while the registry answers boot bindings alone)
    const second = openSession({ ...hardware, store: new FsStore(journal), policy: { BURSTS: 20 } });
    try {
        const listed = await second.artifacts();
        assert.deepEqual(listed.find((entry: any) => entry.name === 'note'), { name: 'note', version: 1 });
        assert.deepEqual(await second.artifact('note'), { name: 'note', version: 1, body: 'survives the power boundary' });
    } finally {
        await second.close();
    }
});

test('the artifact doors: list and pin over the wire, one shape; members may look', async () => {
    const ref = `sha256:${'a'.repeat(64)}`;
    const asked: any[] = [];
    const session = {
        send: () => {},
        stream: () => () => {},
        stats: () => ({}),
        artifacts: () => [
            { name: 'note', version: 2 },
            { name: 'poster', version: 1, ref, media_type: 'image/png' },
        ],
        artifact: (name: any, version: any) => {
            asked.push({ name, version });
            if (name === 'note') return version === null ? { name, version: 2, body: 'the draft' } : version === 1 ? { name, version: 1, body: 'v1' } : null;
            if (name === 'poster' && version === null) return { name, version: 1, ref, media_type: 'image/png' };
            return null;
        },
    };
    const server = await serve({ session, metrics: new Metrics(), tokens: ['t1', 'secret=alice'], port: 0 });
    const base = `http://127.0.0.1:${server.address().port}`;
    const operator = { authorization: 'Bearer t1' };
    try {
        const listed = await fetch(`${base}/artifacts`, { headers: operator });
        assert.equal(listed.status, 200);
        assert.deepEqual(await listed.json(), [
            { name: 'note', version: 2 },
            { name: 'poster', version: 1, ref, media_type: 'image/png' },
        ]);

        // latest by name; the past by ?v — the wire hands the pin through
        assert.deepEqual(await (await fetch(`${base}/artifact/note`, { headers: operator })).json(), { name: 'note', version: 2, body: 'the draft' });
        assert.deepEqual(await (await fetch(`${base}/artifact/note?v=1`, { headers: operator })).json(), { name: 'note', version: 1, body: 'v1' });
        // media answers as its ref — the bytes ride the blob door
        assert.deepEqual(await (await fetch(`${base}/artifact/poster`, { headers: operator })).json(), { name: 'poster', version: 1, ref, media_type: 'image/png' });
        assert.deepEqual(asked, [
            { name: 'note', version: null },
            { name: 'note', version: 1 },
            { name: 'poster', version: null },
        ]);

        // honest absences over the wire
        assert.equal((await fetch(`${base}/artifact/nope`, { headers: operator })).status, 404);
        assert.equal((await fetch(`${base}/artifact/note?v=9`, { headers: operator })).status, 404);

        // the doors are doors: no token, no registry; a member may look
        assert.equal((await fetch(`${base}/artifacts`)).status, 401);
        assert.equal((await fetch(`${base}/artifacts`, { headers: { authorization: 'Bearer secret' } })).status, 200);
        assert.equal((await fetch(`${base}/artifact/note`, { headers: { authorization: 'Bearer secret' } })).status, 200);
    } finally {
        server.close();
    }
});
