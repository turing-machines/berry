import test from 'node:test';
import assert from 'node:assert/strict';
import { cosine, sum, quantize, pack, unpack } from '../core/vector/index.ts';

// The meaning-space algebra (core/vector) — the ONE cosine every organ
// ranks by (memory, the board) and the ONE bundling sum. A similarity
// written twice is a ranking that drifts; this file pins the one that
// exists.

test('cosine: direction, not magnitude — aboutness never outvoted by length', () => {
    assert.equal(cosine([1, 0], [1, 0]), 1);
    assert.equal(cosine([2, 0], [8, 0]), 1); // scale-invariant
    assert.equal(cosine([1, 0], [0, 1]), 0); // orthogonal
    assert.equal(cosine([1, 0], [-1, 0]), -1); // opposite
    const skew = cosine([1, 1], [1, 0]);
    assert.ok(Math.abs(skew - Math.SQRT1_2) < 1e-12);
});

test('cosine: a zero vector never ranks — NaN fails every threshold', () => {
    // texts too short to carry a trigram address to a zero vector; the
    // similarity is NaN and NaN >= threshold is false, so the hit is a
    // miss, never a confident wrong answer (fail-closed by arithmetic)
    const dead = cosine([0, 0], [1, 0]);
    assert.ok(Number.isNaN(dead));
    assert.equal(dead >= 0.25, false);
});

test('sum: element-wise bundling — the address of the whole from its parts', () => {
    assert.deepEqual(sum([[1, 2], [3, 4]]), [4, 6]);
    assert.deepEqual(sum([[1, 2]]), [1, 2]);
});

test('sum: unaddressed parts (null) do not contribute; an empty span has no address', () => {
    assert.deepEqual(sum([[1, 2], null]), [1, 2]); // the embedder was down for one part
    assert.equal(sum([null, null]), null);
    assert.equal(sum([]), null);
});

test('quantize: int8 max-abs — ranking survives because cosine is scale-invariant', () => {
    const q = quantize([0.5, -0.25, 0.125])!;
    assert.ok(q instanceof Int8Array);
    assert.deepEqual(Array.from(q), [127, -63, 32]); // Math.round: -63.5 rounds toward +∞
    // the direction is the meaning: quantized and raw rank identically
    const query = [0.4, -0.3, 0.2];
    assert.ok(Math.abs(cosine(query, q) - cosine(query, [0.5, -0.25, 0.125])) < 0.01);
    assert.equal(quantize(null), null);
    assert.equal(quantize(q), q, 'already-quantized passes through — replay re-quantizes for free');
    const dead = quantize([0, 0])!;
    assert.ok(Number.isNaN(cosine(dead, [1, 0])), 'a zero vector still never ranks');
});

test('pack/unpack: the journal form — int8 in base64, ~7x lighter than float JSON, every dialect readable', () => {
    const vector = Array.from({ length: 1024 }, (_, i) => Math.sin(i / 7) * 0.03);
    const packed = pack(vector)!;
    assert.ok(packed.startsWith('i8:'));
    // the weight claim, pinned: a packed 1024-dim address vs its float JSON
    assert.ok(packed.length < 1400, `packed spells ${packed.length} chars`);
    assert.ok(JSON.stringify(vector).length > 7 * packed.length, 'the floats were the journal weight');
    // the round trip preserves the RANKING exactly (bytes identical)
    const back = unpack(packed);
    assert.ok(back instanceof Int8Array);
    assert.deepEqual(Array.from(back), Array.from(quantize(vector)!));
    // every dialect the journal ever spoke still reads
    assert.deepEqual(unpack([0.5, -0.25]), [0.5, -0.25], 'the float era keeps replaying');
    assert.equal(unpack(null), null);
    assert.equal(unpack(undefined), null);
    // a held int8 column re-packs losslessly — its max is ±127 by construction
    const held = quantize([0.5, -0.25, 0.125])!;
    assert.deepEqual(Array.from(unpack(pack(Array.from(held)))!), Array.from(held));
    assert.equal(pack(null), null);
});
