import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory, messageText, episodeText } from '../core/memory/index.ts';

const message = (text: any) => ({ role: 'user', content: text });

test('commit asserts addresses parallel to messages', () => {
    const memory = new Memory();
    assert.throws(() => memory.commit(1, [message('a'), message('b')], [[1, 0]]), /commit: 2 messages but 1 addresses/);
});

test('read is the physical fetch by episode number', () => {
    const memory = new Memory();
    const episode = [message('hello')];
    memory.commit(7, episode, [[1, 0]]);
    assert.equal(memory.read(7)[0].content, 'hello');
    assert.equal(memory.read(8), undefined);
    assert.equal(memory.count, 1);
});

test('find is the physical fetch by trajectory coordinate', () => {
    const memory = new Memory();
    memory.commit(1, [message('one'), message('two')], [null, null], 1, [4, 5]);
    memory.commit(2, [message('three')], [null], 1, [9]);
    assert.equal(memory.find(5).content, 'two');
    assert.equal(memory.find(9).content, 'three');
    assert.equal(memory.find(6), null); // between segments: no carrier
    assert.equal(memory.find(null), null);
});

test('list is the table of contents: number, size, first line as a label', () => {
    const memory = new Memory();
    memory.commit(1, [message('a  long\n\nfirst   question about git'), message('answer')], [null, null]);
    memory.commit(3, [{ role: 'assistant', content: [{ type: 'text', text: 'the notes' }] }], [null]);
    const index = memory.list();
    assert.equal(index.length, 2);
    assert.equal(index[0]!.n, 1);
    assert.equal(index[0]!.messages, 2);
    assert.equal(index[0]!.first, 'a long first question about git'); // whitespace collapsed
    assert.equal(index[1]!.first, 'the notes'); // blocks: the first text block speaks
});

test('commit asserts seqs parallel to messages; seqless commits stay findless, not broken', () => {
    const memory = new Memory();
    assert.throws(() => memory.commit(1, [message('a'), message('b')], [null, null], 1, [4]), /2 messages but 1 seqs/);
    memory.commit(2, [message('bare')], [null]); // the two-floor demo: no registry, no seqs
    assert.equal(memory.read(2)[0].content, 'bare');
    assert.equal(memory.find(1), null);
});

test('nearest translates meaning to moment: sharpest message wins', () => {
    const memory = new Memory();
    memory.commit(1, [message('about cats'), message('about dogs')], [
        [1, 0],
        [0, 1],
    ]);
    memory.commit(2, [message('about ships')], [[-1, 0]]);
    const hit = memory.nearest([0, 1]);
    assert.equal(hit!.n, 1);
    assert.equal(hit!.message, 2); // 1-based, provenance for the window
    assert.ok(hit!.score > 0.99);
});

test('scores opens the translation per-message for one episode: parallel, nulls kept, unknown answers null', () => {
    const memory = new Memory();
    memory.commit(1, [message('about cats'), message('about dogs'), message('unaddressed')], [
        [1, 0],
        [0, 1],
        null, // committed while the embedder was down
    ]);
    const scores = memory.scores(1, [0, 1])!;
    assert.equal(scores.length, 3); // parallel to the episode's messages
    assert.ok(scores[1]! > 0.99);
    assert.ok(scores[0]! < 0.01);
    assert.equal(scores[2], null); // the gap stays a gap, never a guess
    assert.equal(memory.scores(9, [0, 1]), null); // an unknown episode scores nothing
});

test('the bundle answers overview queries: whole-episode hit has message null', () => {
    const memory = new Memory();
    memory.commit(1, [message('a'), message('b')], [
        [1, 0],
        [0, 1],
    ]);
    const hit = memory.nearest([1, 1]); // equally about both — the sum wins
    assert.equal(hit!.n, 1);
    assert.equal(hit!.message, null);
});

test('nearest with a tie window: the newest episode wins where meaning cannot tell', () => {
    const memory = new Memory();
    // The stale original scores fractionally HIGHER than its update —
    // the corpus v2 shape: an update reads almost identical to the line
    // it superseded.
    memory.commit(1, [message('handover is on Friday')], [[1, 0]]);
    memory.commit(2, [message('handover moved to Monday')], [[0.999, 0.01]]);
    const pure = memory.nearest([1, 0]);
    assert.equal(pure!.n, 1); // pure nearest: the stale line, honestly
    const pinned = memory.nearest([1, 0], 0.05);
    assert.equal(pinned!.n, 2); // within the window, the present wins
    assert.ok(pinned!.score < pure!.score); // the pick keeps its OWN score
    // A genuinely better old hit is NOT displaced: outside the window
    // recency has no vote.
    memory.commit(3, [message('unrelated')], [[0, 1]]);
    assert.equal(memory!.nearest([1, 0], 0.05)!.n, 2);
});

test('unaddressed commits (embedder down) stay readable but invisible to search', () => {
    const memory = new Memory();
    memory.commit(1, [message('dark')], [null]);
    assert.equal(memory.read(1)[0].content, 'dark');
    assert.equal(memory.nearest([1, 0]), null); // nothing addressable yet
    memory.commit(2, [message('lit')], [[1, 0]]);
    assert.equal(memory!.nearest([1, 0])!.n, 2);
});

test('list counts the unaddressed; gaps names the debt exactly (§5/§7)', () => {
    const memory = new Memory();
    memory.commit(1, [message('a'), message('b'), message('c')], [[1, 0], null, null]);
    memory.commit(2, [message('d')], [[0, 1]]);
    assert.equal(memory!.list()[0]!.unaddressed, 2);
    assert.equal(memory!.list()[1]!.unaddressed, 0);
    assert.deepEqual(memory.gaps(), [{ n: 1, missing: [1, 2] }]);
});

test('readdress fills gaps only: a live address is never overwritten, the bundle re-derives', () => {
    const memory = new Memory();
    memory.commit(1, [message('a'), message('b')], [[1, 0], null]);
    assert.equal(memory!.nearest([0, 1])!.message, 1); // only the addressed message answers
    const { repaired, addresses } = memory.readdress(1, [[9, 9], [0, 1]]);
    assert.equal(repaired, 1);
    // the live address held against the overwrite — answered in its
    // STORED int8 form (replay's merge is fill-only, the column is
    // inert on the ADDRESS record); the fresh fill rides as the
    // embedder's own floats — full fidelity at rest
    assert.deepEqual([...(addresses as any[])[0]], [127, 0]);
    assert.deepEqual([...(addresses as any[])[1]], [0, 1]);
    assert.equal(memory!.nearest([0, 1])!.message, 2); // the repaired message answers now
    assert.equal(memory!.nearest([1, 1])!.message, null); // the bundle re-derived over both
    assert.deepEqual(memory.gaps(), []);
    assert.equal(memory!.list()[0]!.unaddressed, 0);
});

test('readdress pays nothing for an unknown episode or a null-only amendment', () => {
    const memory = new Memory();
    memory.commit(1, [message('a')], [null]);
    assert.deepEqual(memory.readdress(9, [[1, 0]]), { repaired: 0, addresses: null });
    assert.equal(memory.readdress(1, [null]).repaired, 0);
    assert.deepEqual(memory.gaps(), [{ n: 1, missing: [0] }]); // the debt stands
});

test('messageText and episodeText render author-tagged documents', () => {
    const episode = [
        message('plain'),
        {
            role: 'assistant',
            content: [
                { type: 'text', text: 'spoken' },
                { type: 'tool_use', name: 'recall', input: { query: 'q' } },
                { type: 'tool_result', content: 'answered' },
            ],
        },
    ];
    assert.equal(messageText(episode[0]), '[user]\nplain');
    const rendered = episodeText(episode);
    assert.match(rendered, /\[assistant\]\nspoken/);
    assert.match(rendered, /\[tool_use recall\({"query":"q"}\)\]/);
    assert.match(rendered, /\[tool_result\]\nanswered/);
});

test('near ranks k candidates; the tie window sends the present to the head', () => {
    const memory = new Memory();
    memory.commit(1, [message('handover on Friday')], [[1, 0]]);
    memory.commit(2, [message('handover moved to Monday')], [[0.999, 0.01]]);
    memory.commit(3, [message('unrelated')], [[0, 1]]);
    // Each episode contributes its message AND its bundle — near ranks
    // candidates, not episodes; the pin's text-dedup collapses twins.
    const ranked = memory.near([1, 0], 4, 0.05);
    assert.equal(ranked.length, 4);
    assert.equal(ranked[0]!.n, 2); // within the window: newest first
    assert.equal(ranked[2]!.n, 1); // the stale original rides beside it
    assert.equal(ranked[3]!.n, 1);
    assert.ok(memory.near([1, 0], 6, 0.05).some(h => h.n === 3)); // outside the window: pure rank, still reachable
    assert.deepEqual(memory.near([1, 0], 2, 0).map(h => h.n), [1, 1]); // tie=0: pure score order — the stale line tops
    assert.deepEqual(memory.near([1, 0], 0), []); // k=0 asks for nothing
});
