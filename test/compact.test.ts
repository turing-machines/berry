import test from 'node:test';
import assert from 'node:assert/strict';
import { cut, PROJECTION } from '../machine/index.ts';

// Shorthand message constructors — roles and block shapes only; the cut
// rule never reads content beyond block types.
const u = (text?: any) => ({ role: 'user', content: text ?? 'input' });
const a = (text?: any) => ({ role: 'assistant', content: text ?? 'burst' });
const calls = () => ({
    role: 'assistant',
    content: [
        { type: 'text', text: 'asking' },
        { type: 'tool_use', id: 't1', name: 'load', input: { name: 'x' } },
    ],
});
const results = () => ({
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 't1', content: 'body' }],
});

test('a quiescent context cuts whole: the tail is empty', () => {
    assert.equal(cut([u(), a()]), 2);
    assert.equal(cut([u(), calls(), results(), a()]), 4);
});

test('an empty context and a lone input are not compactable', () => {
    assert.equal(cut([]), 0);
    assert.equal(cut([u()]), 0);
});

test('rule (a): trailing mail is never compacted away unread', () => {
    // [u, a, mail] — the mail is unanswered; it rides the tail.
    assert.equal(cut([u(), a(), u('mail')]), 2);
});

test('rule (a): a run of unanswered user messages stays whole', () => {
    // deliveries then mail, nothing answered them yet
    assert.equal(cut([u(), a(), u('mail one'), u('mail two')]), 2);
});

test('rule (b): results never part from their calls', () => {
    // [u, calls, results] — the open exchange recedes to before the calls.
    assert.equal(cut([u(), calls(), results()]), 1);
});

test('a chained open exchange recedes only past the OPEN link', () => {
    // [u, calls, results, calls, results] — the first exchange was consumed
    // by the second burst; only the second is open.
    assert.equal(cut([u(), calls(), results(), calls(), results()]), 3);
});

test('an answered exchange under a quiet end compacts whole', () => {
    // results were consumed by the closing burst — nothing is open.
    assert.equal(cut([u(), calls(), results(), calls(), results(), a()]), 6);
});

test('consecutive assistant bursts may part: the seam merges same-author neighbours', () => {
    assert.equal(cut([u(), a(), a()]), 3);
});

test('answered mail compacts; the answering burst may start the tail', () => {
    // [u, a, mail, a] — everything is closed; cut lands at the end.
    assert.equal(cut([u(), a(), u('mail'), a()]), 4);
});

test('the projection asks for a summary, never for action', () => {
    // The seed's zero illocutionary force is mechanics plus wording; the
    // wording half is pinned here: no directive toward "the immediate
    // next step" — its negation stands in the projection instead.
    assert.doesNotMatch(PROJECTION, /immediate next step/i);
    assert.match(PROJECTION, /no plans, no next steps/);
    assert.match(PROJECTION, /Past tense, description only/); // wording pinned, line breaks free — the ledger (PROJECTION_ID) owns text identity
});

test('seedValues: digit-bearing tokens only, machine suffixes stripped', async () => {
    const { seedValues } = await import('../machine/index.ts');
    const seed = [
        '## Notes',
        "- codename 'amber-lynx-52', staging port 6121, SLA 350 ms",
        '- account manager: Beatrix Oduya', // a pure name — invisible by design
        '(episode 12 committed whole to memory)',
    ].join('\n');
    const values = seedValues(seed);
    assert.ok(values.has('amber-lynx-52'));
    assert.ok(values.has('6121'));
    assert.ok(values.has('350'));
    assert.ok(!values.has('12')); // the suffix's episode number is bookkeeping, not a fact
    assert.ok(![...values].some((v: any) => v.includes('oduya')));
});

test('seedValues: pure one-or-two-digit integers are counting dust, never watched values', async () => {
    // Measured live: a crossing note rode "38, 41" (episode numbers,
    // list indexes) beside real values — dust beside the one warning
    // built to be read is how the warning stops being read.
    const { seedValues } = await import('../machine/index.ts');
    const values = seedValues('retried 38 times over 41 items; port 6121, SLA 350 ms, python 3.10');
    assert.ok(!values.has('38'));
    assert.ok(!values.has('41'));
    assert.ok(values.has('6121')); // real values keep their watch
    assert.ok(values.has('350'));
    assert.ok(values.has('3.10')); // a dotted version is a value, not a count
});

test('lostValues: a value still standing in the verbatim tail is NOT lost — the window is seed plus tail (§5)', async () => {
    // Measured live: a crossing note listed URL fragments and format
    // tags the context still held — a false alarm over an intact value.
    const { lostValues } = await import('../machine/index.ts');
    const prior = 'the endpoint is api.fish.audio/v1/tts; output format mp3-128; deadline 17:00';
    const seed = 'notes: the deadline moved to 10:00';
    const tail = 'call: curl api.fish.audio/v1/tts -d format=mp3-128';
    const lost = lostValues(prior, `${seed}\n${tail}`);
    assert.ok(!lost.includes('api.fish.audio/v1/tts'), 'carried by the tail — not lost');
    assert.ok(!lost.includes('mp3-128'), 'carried by the tail — not lost');
    assert.ok(lost.includes('17:00'), 'the superseded value IS named — honest noise, capped');
    // and with an empty tail the same value IS lost
    assert.ok(lostValues(prior, seed).includes('mp3-128'));
});
