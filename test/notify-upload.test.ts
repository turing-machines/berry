import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { openNotifier, openSession, serve } = await import('../actors/index.ts');
const { Metrics } = await import('../core/metrics/index.ts');
const { client } = await import('../sdk/client.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const { FsStore } = await import('../adapters/store-fs/index.ts');

test('the notifier: telling events reach the webhook, the quota mutes the storm', async () => {
    const received: any[] = [];
    const hook = createServer((req, res) => {
        let body = '';
        req.on('data', c => (body += c));
        req.on('end', () => {
            received.push(JSON.parse(body));
            res.writeHead(200).end();
        });
    });
    await new Promise<void>(r => hook.listen(0, () => r()));
    try {
        const notifier = openNotifier({ url: `http://127.0.0.1:${(hook.address() as any).port}`, quota: 2 });
        const log = notifier.wrap({ emit: () => {} });
        log.emit('info', 'task-done', { id: 'abc', agent: 3 });
        log.emit('info', 'harness', { asked: 'x' }); // not a telling kind — never leaves the exhaust
        log.emit('info', 'seed-loss', { episode: 7, lost: ['17:00'] });
        log.emit('info', 'task-done', { id: 'over-quota', agent: 4 }); // the wall
        await new Promise(r => setTimeout(r, 300));
        assert.equal(received.length, 3); // two told + one muted notice
        assert.match(received[0].text, /task done: abc/);
        assert.match(received[1].text, /seed loss detected at episode 7/);
        assert.equal(received[2].event, 'muted');
        assert.equal(received[0].content, received[0].text); // Discord-shaped too
    } finally {
        hook.close();
    }
});

test('the upload door: bytes in, a ref out, the ref rides a line onto the journal', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'ratchet-up-')), 'archive.jsonl');
    const store = new FsStore(path);
    const session = openSession({ model, embedder: await openEmbedder(), store, policy: { BURSTS: 8 } });
    const server = await serve({ session, metrics: new Metrics(), tokens: ['u1'], port: 0 });
    const ratchet = client(`http://127.0.0.1:${server.address().port}`, 'u1');
    try {
        const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('bytes')]);
        const { ref, media_type } = await ratchet.upload(png, 'image/png');
        assert.match(ref, /^sha256:[0-9a-f]{64}$/);
        assert.equal(media_type, 'image/png');
        // the egress half: the bytes come back by address, typed by
        // their own magic; an unknown address degrades to null
        const back: any = await ratchet.blob(ref);
        assert.equal(back.type, 'image/png');
        assert.deepEqual(Buffer.from(await back.arrayBuffer()), png);
        assert.equal(await ratchet.blob(`sha256:${'0'.repeat(64)}`), null);
        await ratchet.send('what is on this picture?', [{ ref, media_type }]);
        await new Promise(r => setTimeout(r, 400));
        await session.close();
        const records = [];
        for await (const r of new FsStore(path).replay()) records.push(r);
        const line = records.find(r => r.kind === 'message' && JSON.stringify(r.content).includes(ref));
        assert.ok(line, 'the ref block landed on the trajectory');
        assert.equal(await store.get(ref), png.toString('base64')); // the bytes are owned
    } finally {
        server.close();
        await session.close();
    }
});

test('an uploaded video survives the refresh as ONE rendering: media on the frame, the address prose scrubbed', async () => {
    // The SSOT chain, end to end: upload -> ref block + label onto M ->
    // power the window off -> the look back serves the SAME bubble the
    // composer echoed live — the video as a media field, the operator's
    // words as the text, and NEVER the machine's address prose drawn over
    // the player it names (an unscrubbed refresh would draw
    // "[video sha256:…](see the attachment)" as the bubble text).
    const path = join(await mkdtemp(join(tmpdir(), 'ratchet-vid-')), 'archive.jsonl');
    const session = openSession({ model, embedder: await openEmbedder(), store: new FsStore(path), policy: { BURSTS: 8 } });
    const server = await serve({ session, metrics: new Metrics(), tokens: ['u1'], port: 0 });
    const ratchet = client(`http://127.0.0.1:${server.address().port}`, 'u1');
    try {
        const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from('frames')]);
        const { ref, media_type } = await ratchet.upload(webm, 'application/octet-stream'); // the magic wins over the lying declaration
        assert.equal(media_type, 'video/webm');
        await ratchet.send('watch this', [{ ref, media_type, name: 'cat-demo.webm' }]);
        await new Promise(r => setTimeout(r, 400));
    } finally {
        server.close();
        await session.close();
    }
    // the refreshed window: a second session over the same journal
    const second = openSession({ model, embedder: await openEmbedder(), store: new FsStore(path) });
    try {
        const past: any[] = await second.backlog();
        const bubble = past.find((frame: any) => frame.role === 'user' && frame.media?.length > 0);
        assert.ok(bubble, 'the operator line carries its media as structure');
        assert.equal(bubble.media[0].media_type, 'video/webm');
        assert.equal(bubble.media[0].name, 'cat-demo.webm', 'the filename survives the refresh — the chip knows what the sender called it');
        assert.equal(bubble.text, 'watch this', 'the words alone — the label prose is scrubbed, the player draws off the field');
        // ...and the MODEL's own view carries the name too: the label on the
        // trajectory names the file, context a hash cannot give
        const records: any[] = [];
        for await (const r of new FsStore(path).replay()) records.push(r);
        const line = records.find(r => r.kind === 'message' && JSON.stringify(r.content).includes('cat-demo.webm'));
        assert.ok(line, 'the label on M carries the filename');
    } finally {
        await second.close();
    }
});

test('a WORDLESS attachment: no placeholder is invented, no empty text block rides — the tiles are the bubble', async () => {
    // A placeholder would put "(see the attachment)" in the sender's mouth
    // (words they never typed, journaled in their voice) because the wire
    // refuses an empty text block. Instead the empty line simply adds no
    // text
    // block — the labels speak — and the look back serves text '' with the
    // media field: the window draws tiles alone.
    const path = join(await mkdtemp(join(tmpdir(), 'ratchet-mute-')), 'archive.jsonl');
    const session = openSession({ model, embedder: await openEmbedder(), store: new FsStore(path), policy: { BURSTS: 8 } });
    const server = await serve({ session, metrics: new Metrics(), tokens: ['u1'], port: 0 });
    const ratchet = client(`http://127.0.0.1:${server.address().port}`, 'u1');
    try {
        const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('pixels')]);
        const { ref, media_type } = await ratchet.upload(png, 'image/png');
        await ratchet.send('', [{ ref, media_type, name: 'sunset.png' }]);
        await new Promise(r => setTimeout(r, 400));
    } finally {
        server.close();
        await session.close();
    }
    const records: any[] = [];
    for await (const r of new FsStore(path).replay()) records.push(r);
    // no empty text block ever landed on M — the provider would refuse it
    for (const r of records.filter(r => r.kind === 'message' && Array.isArray(r.content))) {
        for (const block of r.content) {
            if (block.type === 'text') assert.ok(block.text.length > 0, 'an empty text block never rides');
        }
    }
    const second = openSession({ model, embedder: await openEmbedder(), store: new FsStore(path) });
    try {
        const past: any[] = await second.backlog();
        const bubble = past.find((frame: any) => frame.role === 'user' && frame.media?.length > 0);
        assert.ok(bubble, 'the wordless line still draws — its media is the bubble');
        assert.equal(bubble.text, '', 'no words were said, none are shown');
        assert.equal(bubble.media[0].name, 'sunset.png');
    } finally {
        await second.close();
    }
});

