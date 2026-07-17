import test from 'node:test';
import assert from 'node:assert/strict';
import { lineDecoder } from '../core/computer/index.ts';

// The shared line framer (core/computer/frames.ts) — the ONE byte→line
// decode both Transport adapters ride. The failure class it kills:
// per-chunk decoding (`String(buf)`) rots a multibyte character split by
// a chunk boundary into replacement bytes. These tests pin the two
// truths — a held multibyte seam, CRLF lines — and the overflow gauge.
const enc = (s: string) => new TextEncoder().encode(s);

test('lineDecoder splits on \\n and trims a trailing \\r (CRLF)', () => {
    const d = lineDecoder();
    assert.deepEqual(d.push(enc('a\nb\r\nc\n')), ['a', 'b', 'c']);
});

test('lineDecoder holds an unterminated line until its newline arrives', () => {
    const d = lineDecoder();
    assert.deepEqual(d.push(enc('hel')), []);
    assert.deepEqual(d.push(enc('lo\nwor')), ['hello']);
    assert.deepEqual(d.push(enc('ld\n')), ['world']);
});

test('lineDecoder emits empty lines — the SSE dispatch boundary', () => {
    const d = lineDecoder();
    assert.deepEqual(d.push(enc('data: x\n\n')), ['data: x', '']);
});

test('lineDecoder holds a multibyte char split across chunks — no corruption', () => {
    const d = lineDecoder();
    // CJK (3-byte chars) + an emoji (4-byte); cut the buffer INSIDE a
    // 3-byte character — the seam a per-chunk decode rots to U+FFFD.
    const buf = Buffer.from('你好 🐾 世界\n', 'utf8');
    const at = buf.indexOf(Buffer.from('世', 'utf8')) + 1; // 1 byte into the 3-byte '世'
    const out = [...d.push(buf.subarray(0, at)), ...d.push(buf.subarray(at))];
    assert.deepEqual(out, ['你好 🐾 世界']);
    assert.ok(!out.join('').includes('�'), 'no U+FFFD replacement char leaked');
});

test('lineDecoder.reset drops an overrun unterminated frame', () => {
    const d = lineDecoder();
    d.push(enc('x'.repeat(100))); // no newline — all held pending
    assert.equal(d.pending, 100);
    d.reset();
    assert.equal(d.pending, 0);
    assert.deepEqual(d.push(enc('y\n')), ['y']); // clean after the reset
});
