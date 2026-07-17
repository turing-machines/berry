import test from 'node:test';
import assert from 'node:assert/strict';
// the drive-based tests below run the STUB model (they feed `stub:` tool
// lines); set it before the harness (which imports the model adapter) loads,
// so this file passes run ALONE, not only when another file sets the global.
process.env.MODEL = 'stub';
process.env.EMBED_URL ??= 'stub';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FsStore } from '../adapters/store-fs/index.ts';
import { dehydrate, rehydrate, rehydrateRequest, MEDIA_COST, sniff, ingestType, modality, mediaBlock, mediaLabel, parseLabels, stripLabels } from '../core/blob/index.ts';
import { tiktokenMeter } from '../adapters/meter-tiktoken/index.ts';
import { cost as costOf } from '../core/meter/index.ts';
const tokens = (text: any) => tiktokenMeter.tokens(text);
const cost = (content: any) => costOf(tiktokenMeter, content);
import { Machine } from '../machine/index.ts';

const scratch = async () => join(await mkdtemp(join(tmpdir(), 'ratchet-blob-')), 'archive.jsonl');

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64'); // a PNG header as stand-in bytes
const imageBlock = (data = PNG) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } });

const b64 = (hex: string) => Buffer.from(hex, 'hex').toString('base64');

test('modality: one table decides kind, wire block and playability from the media type', () => {
    // kind — the chat/label class
    assert.equal(modality('image/png').kind, 'image');
    assert.equal(modality('audio/mpeg').kind, 'audio');
    assert.equal(modality('video/mp4').kind, 'video');
    assert.equal(modality('application/pdf').kind, 'document'); // not one of the three -> a citable document
    assert.equal(modality('application/octet-stream').kind, 'document');
    assert.equal(modality(undefined).kind, 'document'); // a compacted-away type still resolves
    // wire — how a stored blob renders AT THE REQUEST, or null (dropped
    // there: the provider takes no such block — the label beside it is the
    // model's whole view). This is ONE decision in ONE place, at the
    // seam that owns the provider dialect (rehydrate) — no door
    // consults it, so no predicate can drift.
    assert.equal(modality('image/png').wire, 'image');
    assert.equal(modality('application/pdf').wire, 'document');
    assert.equal(modality('audio/mpeg').wire, null);
    assert.equal(modality('video/mp4').wire, null);
    assert.equal(modality('application/octet-stream').wire, null);
    // play — the chat draws an inline player
    assert.equal(modality('audio/wav').play, true);
    assert.equal(modality('application/pdf').play, false);
    // cost — what the block occupies in the WINDOW: anything a wire MAY
    // carry is priced (a capable route sends the bytes); only what no
    // dialect takes (a generic document) weighs nothing — its label
    // carries the whole weight as ordinary text
    assert.equal(modality('image/png').cost, MEDIA_COST);
    assert.equal(modality('audio/mpeg').cost, MEDIA_COST);
    assert.equal(modality('video/mp4').cost, MEDIA_COST);
    assert.equal(modality('application/octet-stream').cost, 0);
});

test('mediaBlock is TOTAL: every modality lands a ref block; the wire decides perceivability, not the door', () => {
    const ref = 'sha256:' + '0'.repeat(64);
    assert.deepEqual(mediaBlock(ref, 'image/png'), { type: 'image', ref, media_type: 'image/png', cost: MEDIA_COST });
    assert.deepEqual(mediaBlock(ref, 'application/pdf'), { type: 'document', ref, media_type: 'application/pdf', cost: MEDIA_COST });
    // audio/video/other land as structure too — on M, in the journal, in
    // the look back; whether the request carries one is the mounted
    // route's own capability (rehydrate's `carries` — a video-capable
    // model sees the video, the default floor drops it and the label
    // speaks). No door is touched when a route learns a modality.
    assert.deepEqual(mediaBlock(ref, 'audio/mpeg'), { type: 'audio', ref, media_type: 'audio/mpeg', cost: MEDIA_COST });
    assert.deepEqual(mediaBlock(ref, 'video/mp4'), { type: 'video', ref, media_type: 'video/mp4', cost: MEDIA_COST });
    assert.deepEqual(mediaBlock(ref, 'application/octet-stream'), { type: 'document', ref, media_type: 'application/octet-stream', cost: 0 });
});

test('parseLabels: the ONE inverse of mediaLabel — the machine reads its own label, co-located so it cannot drift', () => {
    const ref = 'sha256:' + 'a'.repeat(64);
    const ref2 = 'sha256:' + 'b'.repeat(64);
    // round-trip: every PLAYABLE modality the machine labels is recovered as
    // structure — writer and inverse agree by construction: the machine
    // parses its own text once and ships the result, so no cross-package
    // hand-kept regex can drift.
    for (const mt of ['image/png', 'audio/wav', 'video/mp4']) {
        assert.deepEqual(parseLabels(`saw it ${mediaLabel(modality(mt).kind, ref, mt)} nice`), [{ ref, media_type: mt }]);
    }
    // a document is real but rides as a DOWNLOAD, not an inline player —
    // parseLabels keeps only what the chat plays (the table's `play` column)
    assert.deepEqual(parseLabels(mediaLabel('document', ref, 'application/pdf')), []);
    // many labels in one line: deduped by address, order preserved
    const two = `${mediaLabel('image', ref, 'image/png')} & ${mediaLabel('image', ref2, 'image/jpeg')} & ${mediaLabel('image', ref, 'image/png')}`;
    assert.deepEqual(parseLabels(two), [{ ref, media_type: 'image/png' }, { ref: ref2, media_type: 'image/jpeg' }]);
    // dehydrate's mismatch label ("declared X, the bytes disagreed") still yields ref+type
    assert.deepEqual(parseLabels(`[image ${ref} · image/png — declared image/gif, the bytes disagreed]`), [{ ref, media_type: 'image/png' }]);
    assert.deepEqual(parseLabels('no media here'), []);
    // played: false — the operator's attachment line: a pdf is an
    // attachment to chip, not a mention to skip
    assert.deepEqual(parseLabels(mediaLabel('document', ref, 'application/pdf'), { played: false }), [{ ref, media_type: 'application/pdf' }]);
});

test('the name segment: what the sender called the file rides the label and parses back — old labels read as before', () => {
    const ref = 'sha256:' + 'a'.repeat(64);
    // round-trip: the third segment carries the filename — context the
    // model reads and the window chips; the hash stays the identity
    assert.equal(mediaLabel('video', ref, 'video/mp4', 'cat-demo.mp4'), `[video ${ref} · video/mp4 · "cat-demo.mp4"]`);
    assert.deepEqual(parseLabels(mediaLabel('video', ref, 'video/mp4', 'cat-demo.mp4')), [{ ref, media_type: 'video/mp4', name: 'cat-demo.mp4' }]);
    // a name-less label is byte-identical to the old format, and parses so
    assert.equal(mediaLabel('video', ref, 'video/mp4'), `[video ${ref} · video/mp4]`);
    assert.deepEqual(parseLabels(mediaLabel('video', ref, 'video/mp4')), [{ ref, media_type: 'video/mp4' }]);
    // the writer sanitizes: the label stays ONE bracket and ONE line,
    // whatever the file was called
    assert.equal(mediaLabel('image', ref, 'image/png', 'we"ird]\nname.png'), `[image ${ref} · image/png · "weirdname.png"]`);
    // the mismatch label still parses name-less (its tail is prose, not a name)
    assert.deepEqual(parseLabels(`[image ${ref} · image/png — declared image/gif, the bytes disagreed]`), [{ ref, media_type: 'image/png' }]);
    // the scrub takes the named label whole — no orphaned tail
    assert.equal(stripLabels(`${mediaLabel('video', ref, 'video/mp4', 'cat-demo.mp4')} watch this`), 'watch this');
});

test("rehydrateRequest: the request's media budget — newest first, one fetch per address, the overflow SAID", async () => {
    // two blobs, a budget that fits exactly one: the NEWEST message's
    // media rides (the tail is what the model is being asked about),
    // the older one degrades to an honest note — never a silent hole,
    // never an unbounded request (two videos re-sent
    // whole on every burst would hang the machine for minutes per send).
    const older = 'sha256:' + 'a'.repeat(64);
    const newer = 'sha256:' + 'b'.repeat(64);
    const big = Buffer.alloc(9000).toString('base64'); // ~9 KB each
    const store = {
        fetched: [] as string[],
        async get(ref: string) {
            this.fetched.push(ref);
            return big;
        },
    };
    const messages = [
        { role: 'user', content: [mediaBlock(older, 'image/png'), { type: 'text', text: 'first' }] },
        { role: 'assistant', content: 'noted' },
        { role: 'user', content: [mediaBlock(newer, 'image/png'), mediaBlock(older, 'image/png'), { type: 'text', text: 'second' }] },
    ];
    const wired = await rehydrateRequest(messages, store, { budget: 10_000 });
    // the newest message's blob crossed; the older declined with the note
    const flat = (m: any) => JSON.stringify(m.content);
    assert.match(flat(wired[2]), /"data"/, 'the newest blob rides as bytes');
    assert.match(flat(wired[0]), /left off the wire/, 'the declined blob is said in place');
    assert.match(flat(wired[0]), /media budget/, 'the note names the wall');
    // one fetch per unique address, however many messages cite it
    assert.deepEqual(store.fetched.sort(), [older, newer].map(String).sort());
    // the same declined address in the newest message is declined there too — one verdict per address
    assert.match(flat(wired[2]), /left off the wire/);
    // untouched shapes pass through: plain strings, block-less messages
    assert.equal(wired[1].content, 'noted');
});

test('stripLabels: the display scrub — the third co-located reader; the words stay, the address prose goes', () => {
    const ref = 'sha256:' + 'a'.repeat(64);
    const line = `${mediaLabel('video', ref, 'video/mp4')}\n(see the attachment)`;
    // the played scrub: the label goes, the operator's words stay — the
    // refreshed bubble draws the player off the media field, not the prose
    assert.equal(stripLabels(line), '(see the attachment)');
    // a document label survives the played scrub (it IS that mention's
    // rendering in machine answers) and goes under the attachment scrub
    const doc = `${mediaLabel('document', ref, 'application/pdf')} quarterly report`;
    assert.equal(stripLabels(doc), `${mediaLabel('document', ref, 'application/pdf')} quarterly report`);
    assert.equal(stripLabels(doc, { played: false }), 'quarterly report');
    // a scrub never invents: label-free text passes byte for byte (modulo trim)
    assert.equal(stripLabels('plain words'), 'plain words');
});

test('sniff: the bytes name their own modality — audio and video, not only images', () => {
    // audio
    assert.equal(sniff(b64('494433030000')), 'audio/mpeg'); // "ID3" tag
    assert.equal(sniff(b64('fffb90640000')), 'audio/mpeg'); // MP3 frame sync FF Fx
    assert.equal(sniff(b64('524946460000000057415645')), 'audio/wav'); // RIFF....WAVE
    assert.equal(sniff(b64('4f67675300000000')), 'audio/ogg'); // "OggS"
    assert.equal(sniff(b64('664c614300000000')), 'audio/flac'); // "fLaC"
    // video / iso-bmff: 'ftyp' box, brand tells video from audio
    assert.equal(sniff(b64('0000001c6674797069736f6d')), 'video/mp4'); // ftyp brand "isom"
    assert.equal(sniff(b64('0000001c667479704d344120')), 'audio/mp4'); // ftyp brand "M4A " -> audio
    assert.equal(sniff(b64('1a45dfa300000000')), 'video/webm'); // EBML
    // the RIFF magic still tells WEBP (image) from WAVE (audio)
    assert.equal(sniff(b64('524946460000000057454250')), 'image/webp');
    // unknown bytes -> no opinion (the caller falls back to the declared type)
    assert.equal(sniff(b64('deadbeef0000')), null);
});

test('record by file: a produced media file is lifted onto the plane and shown in the chat by its label', async () => {
    const { drive } = await import('./harness.ts');
    const { HostComputer } = await import('../adapters/computer-host/index.ts');
    const path = await scratch();
    const store = new FsStore(path);
    // produce a file on the computer (RIFF....WAVE — audio the bytes name
    // themselves, so the .bin extension cannot lie), then record it by path
    const dir = await mkdtemp(join(tmpdir(), 'ratchet-madefile-'));
    const made = join(dir, 'made.bin');
    await writeFile(made, Buffer.from('524946460000000057415645' + '00'.repeat(8), 'hex'));
    const { machine } = await drive(Machine, {
        store,
        computer: new HostComputer(),
        input: `stub:record ${JSON.stringify({ name: 'made-audio', file: made })}`,
        lines: ['done'],
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    // the answer carries the media LABEL, so the chat renders the player;
    // the bytes' own magic won over the .bin extension (audio/wav, not octet)
    assert.match(context, /\[audio sha256:[0-9a-f]{64} · audio\/wav\]/);
    // and it is a real media binding whose bytes live on the plane
    const binding = machine.registry.lookup('made-audio');
    assert.equal(binding.media_type, 'audio/wav');
    assert.ok(await store.get(binding.blob), 'the bytes live on the blob plane');
});

test('lookup of a media record: the label renders in chat; audio rides M as structure and the WIRE drops it', async () => {
    const { drive } = await import('./harness.ts');
    const { HostComputer } = await import('../adapters/computer-host/index.ts');
    const store = new FsStore(await scratch());
    const dir = await mkdtemp(join(tmpdir(), 'ratchet-lookmedia-'));
    // an audio record and an image record, both produced on the computer
    const wav = join(dir, 'a.wav');
    await writeFile(wav, Buffer.from('524946460000000057415645' + '00'.repeat(8), 'hex'));
    const png = join(dir, 'b.png');
    await writeFile(png, Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
    const { machine, events } = await drive(Machine, {
        store,
        computer: new HostComputer(),
        input: `stub:record ${JSON.stringify({ name: 'clip', file: wav })}`,
        lines: [`stub:record ${JSON.stringify({ name: 'pic', file: png })}`, 'stub:lookup {"name":"clip"}', 'stub:lookup {"name":"pic"}', 'done'],
    });
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    // both lookups lead with the media label -> the chat draws each player
    assert.match(context, /\[audio sha256:[0-9a-f]{64} · audio\/wav\] — clip@v1/);
    assert.match(context, /\[image sha256:[0-9a-f]{64} · image\/png\] — pic@v1/);
    // BOTH ride back as ref blocks — structure on M for every modality
    // (mediaBlock is total): the journal and the look back see blocks, not
    // only prose
    assert.match(context, /"type":"image","ref":"sha256:/);
    assert.match(context, /"type":"audio","ref":"sha256:/);
    // ...both blocks are priced now (a capable route sends the bytes)
    const blocks = machine.agents.get(machine.fg).m.read().flatMap((m: any) => (Array.isArray(m.content) ? m.content : []));
    assert.ok(blocks.find((b: any) => b.type === 'audio').cost > 0);
    assert.ok(blocks.find((b: any) => b.type === 'image').cost > 0);
    // perceivability is the WIRE's one decision (rehydrate `carries`): the
    // DEFAULT floor drops the audio block at the request — a dialect that
    // takes no such block would 400 the burst — while the image renders
    const wired = await rehydrate(
        [mediaBlock('sha256:' + 'a'.repeat(64), 'audio/wav'), { type: 'text', text: 'label' }],
        { get: async () => PNG },
    );
    assert.deepEqual(wired, [{ type: 'text', text: 'label' }], 'the default floor drops what every dialect cannot take');
    // ...and a CAPABLE route carries the very same block: the adapter's
    // carries predicate, not a frozen table, decides — kind-typed output,
    // the vendor translates to its own dialect (video_url, input_audio…)
    const capable = await rehydrate(
        [mediaBlock('sha256:' + 'a'.repeat(64), 'audio/wav'), { type: 'text', text: 'label' }],
        { get: async () => PNG },
        () => true,
    );
    assert.deepEqual(capable[0], { type: 'audio', source: { type: 'base64', media_type: 'audio/wav', data: PNG } });
    // the WIRE ships the media as STRUCTURE: each lookup's 'op'
    // event carries a media field the window reads off a field, never by
    // re-parsing the machine's label text. Audio is playable, so it rides the
    // op media too (the chat plays it) even though it is no model-wire block.
    const lookups = events.filter((e: any) => e.event === 'op' && e.name === 'lookup');
    const clipOp = lookups.find((e: any) => e.content.includes('clip@v1'));
    const picOp = lookups.find((e: any) => e.content.includes('pic@v1'));
    assert.equal(clipOp.media.length, 1);
    assert.equal(clipOp.media[0].media_type, 'audio/wav');
    assert.equal(picOp.media[0].media_type, 'image/png');
});

test('the blob plane: put is content-addressed, get round-trips, dedup is free', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    const ref = await store.put(PNG, 'image/png');
    assert.match(ref, /^sha256:[0-9a-f]{64}$/);
    assert.equal(await store.get(ref), PNG);
    // identical bytes -> identical ref, and still exactly one file on disk
    assert.equal(await store.put(PNG, 'image/png'), ref);
    const dir = `${path}.blobs`;
    assert.equal(readdirSync(join(dir, ref.slice(7, 9))).length, 1);
    // a missing blob answers null, never throws — the torn plane is the
    // caller's honest degradation
    assert.equal(await store.get('sha256:' + '0'.repeat(64)), null);
});

test('dehydrate: bytes leave, the ref block stays light and pre-costed, the address label follows', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    const content = [{ type: 'text', text: 'look at this' }, imageBlock()];
    const dry = await dehydrate(content, store);
    assert.equal(dry.length, 3);
    assert.equal(dry[0].text, 'look at this'); // non-media rides untouched
    assert.match(dry[1].ref, /^sha256:/);
    assert.equal(dry[1].media_type, 'image/png');
    assert.equal(dry[1].cost, MEDIA_COST);
    assert.equal(dry[1].source, undefined, 'the bytes are gone from the block');
    // the label makes the address citable by the model — the wire shows
    // it pictures, never hashes; this is how bind(name, ref) can happen
    assert.equal(dry[2].type, 'text');
    assert.equal(dry[2].text, `[image ${dry[1].ref} · image/png]`);
});

test('rehydrate: the wire gets the bytes back, byte-identical', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    const dry = await dehydrate([imageBlock()], store);
    const wet = await rehydrate(dry, store);
    assert.equal(wet[0].source.data, PNG);
    assert.equal(wet[0].source.media_type, 'image/png');
    assert.equal(wet[0].ref, undefined);
});

test('a torn blob plane degrades to a text note, never a throw', async () => {
    const path = await scratch();
    const dry = [{ type: 'image', ref: 'sha256:' + 'a'.repeat(64), media_type: 'image/png', cost: MEDIA_COST }];
    const wet = await rehydrate(dry, new FsStore(path)); // fresh plane holds nothing
    assert.equal(wet[0].type, 'text');
    assert.match(wet[0].text, /does not hold/);
});

test('a storeless machine keeps bytes inline — honest degradation, both ways', async () => {
    const content = [imageBlock()];
    assert.equal(await dehydrate(content, undefined), content); // no plane: nothing changes
    const dry = [{ type: 'image', ref: 'sha256:' + 'b'.repeat(64), media_type: 'image/png' }];
    const wet = await rehydrate(dry, undefined);
    assert.equal(wet[0].type, 'text'); // a ref without a plane is honestly unreachable
});

test('a media message crosses the power boundary as a ref and rehydrates on the far side', async () => {
    const path = await scratch();
    const store = new FsStore(path);
    const ref = await store.put(PNG, 'image/png');
    await store.append({
        kind: 'park',
        agent: 1,
        system: 'init',
        episode: 2,
        focused: true,
        messages: [
            {
                role: 'user',
                content: [
                    { type: 'text', text: 'look at this' },
                    { type: 'image', ref, media_type: 'image/png', cost: MEDIA_COST },
                ],
            },
            { role: 'assistant', content: 'a fine png header' },
        ],
        seqs: [1, 2],
    });
    const machine = new Machine({ store: new FsStore(path), policy: {} });
    await machine.restore();
    const context = machine.agents.get(1).m.read();
    assert.equal(context[0].content[1].ref, ref); // the resurrected context weighs a reference, never bytes
    const wire = await rehydrate(context[0].content, new FsStore(path));
    assert.equal(wire[1].source.data, PNG); // and the wire still gets the bytes back, byte-identical
});

test("the rod's block table: refs carry their stamped cost, text is measured, bytes never weighed", () => {
    const dry = [
        { type: 'text', text: 'one two three' },
        { type: 'image', ref: 'sha256:' + 'c'.repeat(64), media_type: 'image/png', cost: MEDIA_COST },
    ];
    assert.equal(cost(dry), tokens('one two three') + MEDIA_COST);
    // an inline media block (storeless machine) falls back to serialized weight
    const inline = [imageBlock()];
    assert.ok(cost(inline) > 0);
});

test('ingest verification: the declared type must survive the magic bytes', async () => {
    const { dehydrate } = await import('../core/blob/index.ts');
    const puts: any[] = [];
    const store = { put: async (_data: any, type: any) => (puts.push(type), 'sha256:' + 'a'.repeat(64)) };
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest')]).toString('base64');
    const out = await dehydrate(
        [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: png } }], // lies: it is a PNG
        store,
    );
    assert.equal(puts[0], 'image/png'); // the bytes outvote the declaration
    assert.match(out[1].text, /declared image\/jpeg, the bytes disagreed/);
});

test('ingestType, the rule whole: magic wins, a specific declaration stands, octet-stream ignorance lifts to text', () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest')]).toString('base64');
    const script = Buffer.from('#!/usr/bin/env node\nconsole.log("hi")\n').toString('base64');
    const binary = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe]).toString('base64');
    // rank 1: the bytes' magic outvotes any declaration
    assert.equal(ingestType('text/plain', png), 'image/png');
    // rank 2: a specific declaration stands when the magic is silent —
    // textness is coarser than text/markdown and never overrides it
    assert.equal(ingestType('text/markdown', script), 'text/markdown');
    assert.equal(ingestType('application/json', script), 'application/json');
    // rank 3: octet-stream is ignorance, not a type — text bytes land as
    // text (a #! server lifted off a disk records RUNNABLE, not opaque)
    assert.equal(ingestType('application/octet-stream', script), 'text/plain');
    assert.equal(ingestType(undefined, script), 'text/plain');
    // and honest ignorance stays: binary bytes with no magic, or nothing
    assert.equal(ingestType('application/octet-stream', binary), 'application/octet-stream');
    assert.equal(ingestType(undefined, ''), 'application/octet-stream');
});

test('record by file: a #! script lands as RUNNABLE text — the octet-stream lift at the door', async () => {
    const { drive } = await import('./harness.ts');
    const { HostComputer } = await import('../adapters/computer-host/index.ts');
    const path = await scratch();
    const store = new FsStore(path);
    // an unknown extension (.cjs is on no MIME map) — before the lift,
    // this landed application/octet-stream: no exec runs it, no connect
    // stands it, and the only way back was re-speaking the whole body
    const dir = await mkdtemp(join(tmpdir(), 'ratchet-madefile-'));
    const made = join(dir, 'stand.cjs');
    await writeFile(made, '#!/usr/bin/env node\nconsole.log("mcp server here")\n');
    const { machine } = await drive(Machine, {
        store,
        computer: new HostComputer(),
        input: `stub:record ${JSON.stringify({ name: 'brainstorm-stand', file: made })}`,
        lines: ['done'],
    });
    const binding = machine.registry.lookup('brainstorm-stand');
    assert.equal(binding.media_type, 'text/plain');
    assert.match(binding.blob, /^sha256:/);
    // the carrier rides: resolve answers the body live, and it IS code
    assert.match(machine.read('brainstorm-stand'), /^#!\/usr\/bin\/env node/);
    const context = JSON.stringify(machine.agents.get(machine.fg).m.read());
    assert.match(context, /text by content address/);
});
