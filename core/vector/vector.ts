// Vector algebra — the domain-neutral primitives meaning-space is built
// on. Memory addresses episodes and the board matches interests in the
// SAME embedder's space, and both reach for cosine — a domain borrowing
// it from another domain would be arithmetic leaning on a module that
// does not own it. The algebra IS the space
// itself, hoisted so every organ that thinks in vectors draws ONE cosine
// (a similarity written twice is a ranking that drifts) and ONE bundling
// sum. Pure: no clock, no env, no allocation past the sum's accumulator.

// Cosine similarity — the direction two vectors share, in [-1, 1]. The
// recall default: meaning is an angle, not a
// distance, so magnitude — how much text an address carries — never
// outvotes aboutness.
export function cosine(a: any, b: any) {
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    return dot / Math.sqrt(na * nb);
}

// Quantization — the RAM form of an address: int8, max-abs scaled.
// Cosine is scale-invariant, so the RANKING survives the shrink whole;
// one byte a dimension instead of a float64 slot keeps a 10k-message
// machine's working set in megabytes. A derived, in-RAM shape only —
// the journal keeps the embedder's own floats (the archive outlives
// every derived form). A zero vector stays zero: cosine reads NaN and
// NaN fails every threshold — it never ranks, exactly as unquantized.
// NOT frozen: typed arrays refuse Object.freeze — immutability here is
// the same discipline the bodies ride on.
export function quantize(vector: any): Int8Array | null {
    if (vector === null || vector === undefined) return null;
    if (vector instanceof Int8Array) return vector;
    let max = 0;
    for (let i = 0; i < vector.length; i++) {
        const held = Math.abs(vector[i]);
        if (held > max) max = held;
    }
    const out = new Int8Array(vector.length);
    if (max === 0) return out;
    const scale = 127 / max;
    for (let i = 0; i < vector.length; i++) out[i] = Math.round(vector[i] * scale);
    return out;
}

// The journal form of an address — int8 packed as base64 behind an
// 'i8:' tag, ~1.4 KB a 1024-dim vector where the raw floats spelled
// ~9.5 KB of JSON. The address plane is the journal's dominant weight
// (a 20k-message archive carried ~190 MB of floats before this form),
// and cosine is scale-invariant, so what recall ranks over survives
// the shrink whole — the journal rests in exactly the shape RAM
// serves. A vector whose largest element is already ±127 re-packs
// losslessly (quantize maps the max there by construction), so held
// columns round-trip exact.
export function pack(vector: any): string | null {
    const held = quantize(vector);
    if (held === null) return null;
    return `i8:${Buffer.from(held.buffer, held.byteOffset, held.byteLength).toString('base64')}`;
}

// unpack reads every dialect the journal ever spoke: packed strings,
// plain number arrays (the float era, and readdress's held columns —
// both keep replaying forever), and null. The archive-eternity law:
// a reader is never dropped.
export function unpack(value: any): any {
    if (typeof value === 'string' && value.startsWith('i8:')) {
        const bytes = Buffer.from(value.slice(3), 'base64');
        return new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
    return value ?? null;
}

// Bundling: element-wise sum — the address of the whole from the
// addresses of its parts. Null for an empty span; unaddressed parts
// (null — the embedder was down) do not contribute.
export function sum(all: any) {
    const vectors = all.filter((v: any) => v !== null);
    if (vectors.length === 0) return null;
    const out = new Array(vectors[0].length).fill(0);
    for (const v of vectors) {
        for (let i = 0; i < v.length; i++) out[i] += v[i];
    }
    return out;
}
