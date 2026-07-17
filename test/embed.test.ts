import test from 'node:test';
import assert from 'node:assert/strict';
import { conform } from './embed-conformance.ts';
import { trigramEmbedder } from '../core/embed/index.ts';

// The embedder port's law, run over both shipped forms: the pure core
// reference (the proof) and the http adapter in its offline stub form
// (the adapter's surface conforms without a server; the wire form is
// exercised by the LIVE suites against a real TEI). EMBED_URL is set
// before the adapter loads — it reads the env at its module head, so
// the adapter import stays dynamic.
process.env.EMBED_URL = 'stub';
const { openEmbedder } = await import('../adapters/embed-http/index.ts');

conform('embed reference (core/embed trigram)', async () => trigramEmbedder);
conform('embed-http (stub form)', () => openEmbedder());

test('the stub form and the reference are ONE space — same id, same geometry', async () => {
    // shared on purpose: archives addressed offline stay one space
    const stub = await openEmbedder();
    assert.equal(stub.id, trigramEmbedder.id);
    assert.deepEqual(await stub.embed('one space, one id'), await trigramEmbedder.embed('one space, one id'));
});
