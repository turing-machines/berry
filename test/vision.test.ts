import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { RED_PNG } from './fixtures.ts';
import { scratch, drive as harnessDrive, of, lastAssistantText } from './harness.ts';

// The vision live suite — the blob plane end to end against a REAL
// vision model: the image enters as bytes, lives everywhere as a
// reference, and is SEEN — through the wire, across a resurrection.
//
// Opt-in and paid: LIVE=1 plus a vision-capable MODEL, e.g.
//   LIVE=1 MODEL=google/gemini-2.0-flash-001 node --test test/vision.test.js
// The default `npm test` skips this file, per the suite discipline.
const LIVE = process.env.LIVE === '1';
if (LIVE) process.env.BURST_BUDGET ??= '600';

const { Machine } = LIVE ? await import('../machine/index.ts') : { Machine: null as any };
const { FsStore } = LIVE ? await import('../adapters/store-fs/index.ts') : { FsStore: null as any };
const drive = (options: any) => harnessDrive(Machine, options);

const opts = { skip: !LIVE && 'LIVE=1 and a vision MODEL to run', timeout: 300_000 };

test('an image is seen through the wire, weighs a reference, and survives resurrection', opts, async () => {
    const path = await scratch();
    const item = [
        { type: 'text', text: 'Name the dominant color of this image. Answer with one lowercase word.' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: RED_PNG } },
    ];

    // life 1: the image arrives as mail (the upload door's shape), and
    // the model NAMES it by the address label — bind-by-reference: the
    // full artifact act over media the model could never speak
    const first = await drive({
        input: 'You will receive an image; answer questions about it in one word.',
        lines: [
            item,
            'Now call the record tool with name "square" and ref set to the sha256 address shown next to the image. Then say "done".',
        ],
        store: new FsStore(path),
    });
    const bound = of(first.events, 'bind').find((x: any) => x.binding.name === 'square');
    assert.ok(bound, 'the model named the image by its reference');
    assert.match(bound.binding.blob, /^sha256:/);
    assert.equal(bound.binding.media_type, 'image/png');

    // the context weighs a reference, never bytes
    const context = first.machine.agents.get(first.machine.fg).m.read();
    const image = context.flatMap((m: any) => (Array.isArray(m.content) ? m.content : [])).find((b: any) => b.type === 'image');
    assert.match(image.ref, /^sha256:/);
    assert.equal(image.source, undefined, 'no bytes in the context');

    // and no journal record ever carries the payload
    for (const line of (await readFile(path, 'utf8')).split('\n')) {
        if (line) assert.ok(!line.includes(RED_PNG.slice(0, 40)), 'bytes never land in a journal record');
    }

    // life 2: resurrection — the artifact comes back BY NAME: load
    // fetches the ref from the registry, the blob plane supplies the
    // bytes at the wire, and the model sees the image again
    const second = await drive({
        input:
            'Call the lookup tool with name "square", look at what arrives, and answer with its ' +
            'dominant color — one lowercase word.',
        store: new FsStore(path),
    });
    assert.ok(of(second.events, 'wake').length >= 1, 'the agent woke with its context');
    const loaded = of(second.events, 'load').find((x: any) => x.binding.name === 'square');
    assert.ok(loaded, 'the artifact was fetched by name across the power boundary');
    assert.match(lastAssistantText(second.machine).toLowerCase(), /red/, 'the named image was SEEN after resurrection');
});
