import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attach } from '../adapters/attach-fs/index.ts';

// an 8x8 solid-red PNG, generated from struct + zlib — real, decodable
export const RED_PNG =
    'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC';

const dir = await mkdtemp(join(tmpdir(), 'ratchet-attach-'));

test('an image file becomes a caption block plus a base64 source block', async () => {
    const path = join(dir, 'square.png');
    await writeFile(path, Buffer.from(RED_PNG, 'base64'));
    const item: any = await attach(path, 'what color is it?');
    assert.equal(item.length, 2);
    assert.match(item[0].text, /what color is it\? \[file: square\.png\]/);
    assert.equal(item[1].type, 'image');
    assert.equal(item[1].source.media_type, 'image/png');
    assert.equal(item[1].source.data, RED_PNG);
});

test('a text file rides inline — text is the native modality, nothing to dehydrate', async () => {
    const path = join(dir, 'notes.md');
    await writeFile(path, '# hello\nworld\n');
    const item: any = await attach(path);
    assert.equal(item.length, 1);
    assert.match(item[0].text, /\[file: notes\.md\]/);
    assert.match(item[0].text, /# hello/);
});

test('an unknown kind is refused with the reason, nothing reaches the machine', async () => {
    const path = join(dir, 'blob.bin');
    await writeFile(path, Buffer.from([0, 1, 2]));
    await assert.rejects(() => attach(path), /unknown kind "\.bin"/);
});
