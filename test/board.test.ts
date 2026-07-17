import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { openSession } = await import('../actors/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const { FsStore } = await import('../adapters/store-fs/index.ts');

const settle = (ms: any) => new Promise(r => setTimeout(r, ms));
// the journal is the truth (§8): tool answers and delivered mail are
// MESSAGE records — the test reads the archive, not a window
const journalText = async (path: any) => {
    const out = [];
    for await (const r of new FsStore(path).replay())
        if (r.kind === 'message') out.push(JSON.stringify({ content: r.content, ...(r.letter ? { letter: r.letter } : {}) }));
    return out.join('\n');
};

test('the board: a standing interest hears matching publications as mail — and only those', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'ratchet-board-')), 'archive.jsonl');
    const embedder = await openEmbedder();
    const session = openSession({ model, embedder, store: new FsStore(path), policy: { BURSTS: 30 } });
    const glass: any[] = [];
    session.stream((f: any) => f.type === 'event' && glass.push(f));
    try {
        // agent 1 stands an interest in bananas (sparse trigram world: the stub embedder's geometry stays honest)
        const listener = await session.spawn('init', 'stub:subscribe {"query":"banana banana banana"}');
        await settle(300);
        // agent 2 publishes a match and a miss
        const speaker = await session.spawn('init', 'stub:publish {"text":"banana banana bread today"}');
        await settle(300);
        session.deliver(speaker, 'stub:publish {"text":"zzzz qqqq vvvv wwww"}');
        await settle(300);

        assert.ok(glass.some(f => f.event === 'subscribe' && f.agent === listener));
        const published = glass.filter(f => f.event === 'publish');
        assert.equal(published[0].reached, 1); // the banana line landed
        assert.equal(published[1].reached, 0); // the noise reached nobody — said, not failed

        // the delivered mail is on the journal, as a letter labeled with
        // provenance (the receive canon): the letter's record carries the
        // pipe, sender and matched query as its letter field, the words
        // as its content
        await session.close();
        const journal = await journalText(path);
        assert.match(journal, /"letter":\{"via":"board","from":"agent:\d+","matched":"banana banana banana"\}/);
        assert.match(journal, /banana banana bread/);
    } finally {
        await session.close();
    }
});

test('the board: self-skip, the quota wall, and resurrection', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'ratchet-board-')), 'archive.jsonl');
    const embedder = await openEmbedder();
    const day = () => openSession({ model, embedder, store: new FsStore(path), policy: { BURSTS: 40, BOARD_QUOTA: 2 } });
    let session = day();
    const glass: any[] = [];
    session.stream((f: any) => f.type === 'event' && glass.push(f));
    try {
        const agent = await session.spawn('init', 'stub:subscribe {"query":"crimson crimson lantern"}');
        await settle(250);
        // publishing a line that matches HIS OWN subscription reaches nobody
        session.deliver(agent, 'stub:publish {"text":"crimson crimson lantern lit"}');
        await settle(250);
        assert.equal(glass.filter(f => f.event === 'publish').pop().reached, 0);
        // the wall: quota 2 — third subscription refused in code
        session.deliver(agent, 'stub:subscribe {"query":"amber amber gate"}');
        await settle(250);
        session.deliver(agent, 'stub:subscribe {"query":"violet violet door"}');
        await settle(250);
        await session.close();
        assert.match(await journalText(path), /subscribe refused: 2 standing/);

        // resurrection: the board refolds from the journal — a fresh sibling's publication still lands
        session = day();
        const glass2: any[] = [];
        session.stream((f: any) => f.type === 'event' && glass2.push(f));
        await session.spawn('init', 'stub:publish {"text":"crimson crimson lantern shines"}');
        await settle(400);
        assert.equal(glass2.filter(f => f.event === 'publish').pop()?.reached, 1, 'the refolded subscription heard it');
    } finally {
        await session.close();
    }
});
