import test from 'node:test';
import assert from 'node:assert/strict';
import { cosine } from '../core/vector/index.ts';
import type { Embedder } from '../core/embed/index.ts';

// The embedder conformance law (CANON §9: a port is a future trait —
// core/embed/port.ts is the crib, this suite its law, the trigram
// reference its proof). An adapter earns the embedder name by passing
// this, never by resembling another adapter. The law asks exactly what
// the machine leans on: an id that names the space (§15), determinism,
// locality, and the settle-per-item embedAll contract (§5 — one refused
// address costs ITS null, never the batch).
export function conform(name: string, open: () => Promise<Embedder>) {
    test(`${name}: the id names the space — a non-empty string (§15: it keys every derived view)`, async () => {
        const embedder = await open();
        assert.equal(typeof embedder.id, 'string');
        assert.ok(embedder.id.length > 0);
    });

    test(`${name}: deterministic — one text, one point (addresses are re-derivable forever)`, async () => {
        const embedder = await open();
        const a = await embedder.embed('the gate code for the garage is 7712');
        const b = await embedder.embed('the gate code for the garage is 7712');
        assert.ok(Array.isArray(a) && a.length > 0);
        assert.ok(a.every(x => typeof x === 'number'));
        assert.deepEqual(a, b);
    });

    test(`${name}: locality — near meanings land nearer than far ones`, async () => {
        const embedder = await open();
        const anchor = await embedder.embed('the gate code for the garage is 7712');
        const near = await embedder.embed('what is the gate code of the garage?');
        const far = await embedder.embed('wombats juggle ferns in silent moonlight');
        assert.ok(cosine(anchor, near) > cosine(anchor, far));
    });

    test(`${name}: embedAll settles per item — a parallel array, order kept, never throws`, async () => {
        const embedder = await open();
        const texts = ['alpha beta gamma delta', 'epsilon zeta eta theta'];
        const out = await embedder.embedAll(texts);
        assert.equal(out.length, texts.length);
        for (let i = 0; i < texts.length; i++) {
            const one = await embedder.embed(texts[i]!);
            assert.deepEqual(out[i], one); // parallel: out[i] answers texts[i]
        }
        assert.deepEqual(await embedder.embedAll([]), []);
    });
}
