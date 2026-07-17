import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../core/memory/index.ts';
import { recallResponse, recallExact, recallQuery, recallRequest, memoryIndex } from '../core/recall/index.ts';
import { MEDIA_COST } from '../core/blob/index.ts';

const call = { id: 'toolu_1', type: 'tool_use', name: 'recall', input: { query: 'q' } };
const message = (text: any) => ({ role: 'user', content: text });
const REF = 'sha256:' + 'a'.repeat(64);
const refBlock = (ref = REF) => ({ type: 'image', ref, media_type: 'image/png', cost: MEDIA_COST });

test('recallRequest and recallQuery read the ask off the burst', () => {
    const burst = { content: [{ type: 'text', text: 'let me check' }, call] };
    assert.equal(recallRequest(burst), call);
    assert.equal(recallRequest({ content: [{ type: 'text', text: 'no ask' }] }), null);
    assert.equal(recallQuery(call), 'q');
    assert.equal(recallQuery({ input: {} }), null); // a cut call: the input never finished
    assert.equal(recallQuery({ input: { query: '' } }), null);
});

test('the failure answers: cut, malformed, empty memory — one tool_result, no riders', () => {
    const memory = new Memory();
    const cut = recallResponse(memory, call, null, null, true);
    assert.equal(cut.length, 1);
    assert.match(cut[0].content, /cut before the query/);
    const malformed = recallResponse(memory, call, null, null, false);
    assert.match(malformed[0].content, /non-empty query is required/);
    const empty = recallResponse(memory, call, 'q', null);
    assert.match(empty[0].content, /memory is empty/);
});

test('a text-only episode answers with exactly one tool_result and the index', () => {
    const memory = new Memory();
    memory.commit(1, [message('about cats'), message('about dogs')], [null, null]);
    const answer = recallResponse(memory, call, 'q', { n: 1, message: 1, score: 0.9 });
    assert.equal(answer.length, 1);
    assert.equal(answer[0].tool_use_id, 'toolu_1');
    assert.match(answer[0].content, /--- recall: episode 1, similarity 0\.90 ---/);
    assert.match(answer[0].content, /about cats/);
    assert.match(answer[0].content, /\[memory holds:/); // the table of contents rides every hit
    assert.ok(!answer[0].content.includes('media item'), 'no media, no rider note');
});

test('a media episode rides its ref blocks after the tool_result, address labels alongside', () => {
    const memory = new Memory();
    const episode = [
        {
            role: 'user',
            content: [{ type: 'text', text: 'look at this' }, refBlock(), { type: 'text', text: `[image ${REF} · image/png]` }],
        },
        { role: 'assistant', content: 'a red square' },
    ];
    memory.commit(2, episode, [null, null]);
    const answer = recallResponse(memory, call, 'q', { n: 2, message: 1, score: 0.8 });
    assert.equal(answer.length, 3); // tool_result, the ref block, its label
    assert.equal(answer[0].type, 'tool_result');
    assert.match(answer[0].content, /\[image sha256:a{64}\]/); // the shadow stays in the text, provenance in place
    assert.match(answer[0].content, /1 media item\(s\) ride after this result/);
    assert.equal(answer[1].ref, REF);
    assert.equal(answer[1].cost, MEDIA_COST, 'the rider keeps its stamped cost — recalled weight = original weight');
    assert.equal(answer[2].type, 'text');
    assert.equal(answer[2].text, `[image ${REF} · image/png]`); // citable again: bind(name, ref) works off a recall
});

test('riders dedup by address: a blob is content, not position', () => {
    const memory = new Memory();
    const other = 'sha256:' + 'b'.repeat(64);
    const episode = [
        { role: 'user', content: [refBlock(), refBlock(), refBlock(other)] },
        { role: 'user', content: [refBlock()] }, // the same bytes, a later message
    ];
    memory.commit(3, episode, [null, null]);
    const answer = recallResponse(memory, call, 'q', { n: 3, message: 1, score: 0.7 });
    const riders = answer.slice(1).filter(block => block.ref);
    assert.deepEqual(
        riders.map(block => block.ref),
        [REF, other],
    ); // two addresses, first-appearance order — four blocks folded to two riders
    assert.match(answer[0].content, /2 media item\(s\)/);
});

test('an unsearchable memory never answers as an empty one (§7): the gap is named, with the index', () => {
    const memory = new Memory();
    memory.commit(1, [message('the port is 7343')], [null]); // committed while the embedder was down
    const answer = recallResponse(memory, call, 'q', null); // the translation found no candidates
    assert.equal(answer.length, 1);
    assert.ok(!answer[0].content.includes('memory is empty'), 'the empty-memory answer would be a lie here');
    assert.match(answer[0].content, /recall searched nothing/);
    assert.match(answer[0].content, /committed while the embedder was down/);
    assert.match(answer[0].content, /\[memory holds:/); // the index still lists what exists
    assert.match(answer[0].content, /unaddressed — invisible to meaning search/);
});

// The test rod: characters as tokens — deterministic, and clip is a slice.
const meter = {
    id: 'test-meter/1',
    tokens: (text: any) => text.length,
    clip: (text: any, budget: any) => (text.length <= budget ? null : text.slice(0, budget)),
};

test('the delivery wall: an episode that fits the budget rides whole, no trim note', () => {
    const memory = new Memory();
    memory.commit(1, [message('working notes'), message('the port is 7343')], [null, null]);
    const answer = recallResponse(memory, call, 'q', { n: 1, message: 2, score: 0.9 }, false, { meter, budget: 10000, scores: [0.1, 0.9] });
    assert.equal(answer.length, 1);
    assert.match(answer[0].content, /working notes/);
    assert.match(answer[0].content, /the port is 7343/);
    assert.ok(!answer[0].content.includes('elided'), 'a whole delivery has no gaps to name');
    assert.ok(!answer[0].content.includes('over this delivery'), 'a whole delivery carries no trim note');
});

test('the budget is spent by meaning: the notes head, the islands around the best scores, every gap named', () => {
    const memory = new Memory();
    const episode = Array.from({ length: 9 }, (_, i) => message(`m${i + 1} ${'x'.repeat(40)}`));
    memory.commit(1, episode, new Array(9).fill(null));
    // best matches at messages 6 and 9 (0-based 5 and 8); the head rides regardless
    const scores = [0.1, 0.1, 0.1, 0.1, 0.1, 0.9, 0.1, 0.1, 0.8];
    const answer = recallResponse(memory, call, 'q', { n: 1, message: 6, score: 0.9 }, false, { meter, budget: 320, scores });
    const text = answer[0].content;
    assert.match(text, /over this delivery's 320 tok budget/);
    assert.match(text, /delivered by meaning/);
    assert.match(text, /\[messages 1–\d of 9\]/); // the working-notes head (leftover budget mops up its neighbors)
    assert.match(text, /\[messages 5–7 of 9\]/); // the island around the best match
    assert.match(text, /m6 /);
    assert.ok(!text.includes('m4 '), 'a message between islands stays elided');
    assert.match(text, /message\(s\) \(\d+ tok\) elided — recall\(episode: 1, from: 4\)/); // the gap, its exact read named
    assert.match(text, /\[memory holds:/); // the index still rides
});

test("an island holds its tool exchange whole: a result never parts from its call at the island's edge", () => {
    const memory = new Memory();
    const episode = [
        message('notes'),
        message('filler one'),
        message('filler two'),
        message('filler three'),
        { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'exec', input: { command: 'ls' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'the listing' }] },
        message('the answer riding the listing'),
        message('filler four'),
    ];
    memory.commit(1, episode, new Array(8).fill(null));
    const scores = [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.9, 0.1]; // the hit lands past the exchange
    const answer = recallResponse(memory, call, 'q', { n: 1, message: 7, score: 0.9 }, false, { meter, budget: 400, scores });
    const text = answer[0].content;
    assert.match(text, /\[tool_use exec/); // the call rode in — integrity, not adjacency
    assert.match(text, /the listing/);
    assert.match(text, /the answer riding the listing/);
});

test('the exact read pages by from: the leading gap and the remainder both name their reads', () => {
    const memory = new Memory();
    const episode = Array.from({ length: 9 }, (_, i) => message(`m${i + 1} ${'x'.repeat(40)}`));
    memory.commit(1, episode, new Array(9).fill(null));
    const answer = recallExact(memory, call, 1, { meter, budget: 160, from: 4 });
    const text = answer[0].content;
    assert.match(text, /exact read/);
    assert.match(text, /3 message\(s\) \(\d+ tok\) elided — recall\(episode: 1, from: 1\)/); // what precedes the page
    assert.match(text, /\[messages 4–\d of 9\]/);
    assert.match(text, /m4 /);
    assert.ok(!text.includes('[user]\nm1 '), 'the page starts where asked — m1 survives only as the index snippet');
    assert.match(text, /recall\(episode: 1, from: \d+\) reads on/); // the remainder names the next page
});

test('a message outweighing the whole budget rides clipped, never silently dropped', () => {
    const memory = new Memory();
    const episode = [message('notes'), message('HEAD-FACT ' + 'y'.repeat(3000))];
    memory.commit(1, episode, [null, null]);
    const answer = recallResponse(memory, call, 'q', { n: 1, message: 2, score: 0.9 }, false, { meter, budget: 300, scores: [0.1, 0.9] });
    const text = answer[0].content;
    assert.match(text, /HEAD-FACT/); // the best match is present…
    assert.match(text, /clipped to the delivery budget/); // …and the clip is said
    assert.match(text, /recall\(episode: 1, from: 2\) reads it whole/);
});

test('law 3: a past recall delivery inside an episode re-renders as its address, never its bulk', () => {
    const memory = new Memory();
    const dump = `--- recall: episode 2, similarity 0.90 ---\n[user]\nINNER-BULK ${'z'.repeat(500)}\n--- end of episode 2 ---`;
    const episode = [
        message('notes'),
        { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'recall', input: { query: 'old' } }] },
        {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 't1', content: dump }, refBlock()], // the rider that rode with the old delivery
        },
        message('the living reply'),
    ];
    memory.commit(3, episode, new Array(4).fill(null));
    const answer = recallResponse(memory, call, 'q', { n: 3, message: 4, score: 0.9 }, false, { meter, budget: 10000, scores: [0.1, 0.1, 0.1, 0.9] });
    const text = answer[0].content;
    assert.match(text, /a past recall of episode 2 \(\d+ tok\), elided — memory holds it once; recall\(episode: 2\) reads it/);
    assert.ok(!text.includes('INNER-BULK'), 'the nested bulk never rides transport twice');
    assert.equal(answer.length, 1, "the old delivery's riders do not re-ride either");
    // and the shadow works without a meter too — old callers, storeless machines
    const bare = recallResponse(memory, call, 'q', { n: 3, message: 4, score: 0.9 });
    assert.ok(!bare[0].content.includes('INNER-BULK'));
});

test('the invariant: a bounded delivery lands under its budget plus the dress, whatever the episode weighs', () => {
    const memory = new Memory();
    const episode = Array.from({ length: 60 }, (_, i) => message(`m${i + 1} ${'w'.repeat(120)}`));
    memory.commit(1, episode, new Array(60).fill(null));
    const scores = episode.map((_, i) => (i % 7 === 0 ? 0.9 : 0.1));
    const budget = 500;
    const answer = recallResponse(memory, call, 'q', { n: 1, message: 8, score: 0.9 }, false, { meter, budget, scores });
    const whole = recallResponse(memory, call, 'q', { n: 1, message: 8, score: 0.9 });
    assert.ok(meter.tokens(answer[0].content) < meter.tokens(whole[0].content) / 4, 'the wall held');
    // the dress: header, trim note, gap notes, the index — bounded overhead, not body
    assert.ok(meter.tokens(answer[0].content) < budget + 1200, `delivered ${meter.tokens(answer[0].content)} against budget ${budget}`);
});

test('the index marks unaddressed entries — full and partial — where the listing is read', () => {
    const memory = new Memory();
    memory.commit(1, [message('dark'), message('darker')], [null, null]);
    memory.commit(2, [message('half'), message('lit')], [null, [1, 0]]);
    memory.commit(3, [message('fine')], [[0, 1]]);
    const index = memoryIndex(memory);
    assert.match(index, /episode 1 \(2 messages, unaddressed — invisible to meaning search until re-addressed\)/);
    assert.match(index, /episode 2 \(2 messages, 1 unaddressed — invisible to meaning search until re-addressed\)/);
    assert.match(index, /episode 3 \(1 messages\): fine/);
});
