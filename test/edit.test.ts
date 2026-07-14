import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The edit door — record's surgical sibling: the model speaks only the
// change, the machine merges and the merged body binds as the next
// version, carried WHOLE in the door's own answer (the bind site — the
// invariant "only logged text executes" holds verbatim). These tests
// pin the merge, the walls (exact match, uniqueness), the ratchet
// (old pins keep answering) and the resurrection (bindBody reads the
// answer's frame back off the replayed journal).
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { openSession } = await import('../actors/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const { FsStore } = await import('../adapters/store-fs/index.ts');
const hardware = { model, embedder: await openEmbedder() };
const settle = (ms: any) => new Promise(resolve => setTimeout(resolve, ms));

test('edit: the surgical change — a new version binds, the untouched text survives byte for byte', async () => {
    const session = openSession({ ...hardware, policy: { BURSTS: 30 } });
    const glass: any[] = [];
    session.stream((f: any) => f.type === 'event' && glass.push(f));
    try {
        session.send('stub:record {"name":"note","body":"alpha keeps the peace\\nbeta holds the door\\ngamma waits"}');
        await settle(300);
        session.send('stub:edit {"name":"note","edits":[{"old_string":"beta holds the door","new_string":"beta guards the gate"}]}');
        await settle(300);

        assert.deepEqual(await session.artifact('note'), {
            name: 'note',
            version: 2,
            body: 'alpha keeps the peace\nbeta guards the gate\ngamma waits',
        });
        // the ratchet: the previous version keeps answering its pin
        assert.equal((await session.artifact('note', 1)).body, 'alpha keeps the peace\nbeta holds the door\ngamma waits');
        // the op event carried the pair RAW — the tool name and the result
        // content, no per-door parsing: the count and the record name ride
        // in the words themselves
        assert.ok(glass.some(f => f.event === 'op' && f.name === 'edit' && f.content.includes('[edited note@v2 — replaced 1 occurrence')));
        assert.ok(glass.some(f => f.event === 'bind' && f.binding?.name === 'note' && f.binding?.version === 2));
    } finally {
        await session.close();
    }
});

test('edit: the walls — ambiguity refuses without replace_all, absence teaches, unknown names teach', async () => {
    const session = openSession({ ...hardware, policy: { BURSTS: 40 } });
    const glass: any[] = [];
    session.stream((f: any) => f.type === 'event' && glass.push(f));
    try {
        session.send('stub:record {"name":"chant","body":"om and om and om"}');
        await settle(300);
        // ambiguous: three matches, no replace_all — refused, nothing binds
        session.send('stub:edit {"name":"chant","edits":[{"old_string":"om","new_string":"aum"}]}');
        await settle(300);
        assert.equal((await session.artifact('chant')).version, 1, 'an ambiguous edit binds nothing');
        // absent: old_string not in the body — refused, nothing binds
        session.send('stub:edit {"name":"chant","edits":[{"old_string":"silence","new_string":"aum"}]}');
        await settle(300);
        assert.equal((await session.artifact('chant')).version, 1);
        // unknown name — taught, not thrown
        session.send('stub:edit {"name":"nothing-here","edits":[{"old_string":"a","new_string":"b"}]}');
        await settle(300);
        assert.equal(await session.artifact('nothing-here'), null);
        assert.ok(glass.filter(f => f.event === 'bind-refused').length >= 3, 'every wall spoke through the glass');
        // replace_all: every match, one new version
        session.send('stub:edit {"name":"chant","edits":[{"old_string":"om","new_string":"aum","replace_all":true}]}');
        await settle(300);
        assert.deepEqual(await session.artifact('chant'), { name: 'chant', version: 2, body: 'aum and aum and aum' });
    } finally {
        await session.close();
    }
});

test('edit: a miss answers with the nearest verbatim region, an ambiguity with its line numbers — the recovery overlay', async () => {
    const session = openSession({ ...hardware, policy: { BURSTS: 40 } });
    const glass: any[] = [];
    session.stream((f: any) => f.type === 'event' && glass.push(f));
    const lastEditOp = () => glass.filter(f => f.event === 'op' && f.name === 'edit').pop();
    try {
        session.send('stub:record {"name":"fetcher","body":"def get(url):\\n    with open(url) as r:\\n        return r.read()\\n"}');
        await settle(300);
        // the classic miss: the model quotes its own code from
        // the CONVERSATION, where the glass re-renders indentation —
        // the inner line arrives two-space while the body holds four
        session.send(
            'stub:edit {"name":"fetcher","edits":[{"old_string":"def get(url):\\n  with open(url) as r:","new_string":"def get(url):\\n  with fetch(url) as r:"}]}',
        );
        await settle(300);
        assert.equal((await session.artifact('fetcher')).version, 1, 'the exact-match wall still refuses — nothing bound');
        const miss = lastEditOp();
        assert.ok(miss.content.includes('not found'), 'the refusal names the miss');
        assert.ok(miss.content.includes('2│    with open(url) as r:'), 'the overlay quotes the body VERBATIM, line-numbered');
        assert.ok(miss.content.includes('display overlay'), 'the numbers are said to be display, never body');
        // copying the anchor from the overlay lands the retry in one shot
        session.send(
            'stub:edit {"name":"fetcher","edits":[{"old_string":"def get(url):\\n    with open(url) as r:","new_string":"def get(url):\\n    with fetch(url) as r:"}]}',
        );
        await settle(300);
        assert.equal((await session.artifact('fetcher')).version, 2, 'the overlay-guided retry binds');
        // nothing resembles the quote at all — no overlay, the plain refusal
        session.send('stub:edit {"name":"fetcher","edits":[{"old_string":"zzz never was here zzz","new_string":"x"}]}');
        await settle(300);
        assert.ok(!lastEditOp().content.includes('│'), 'no near region — no overlay, no noise');
        // ambiguity now carries coordinates
        session.send('stub:record {"name":"config","body":"retries = 3\\nname = a\\nretries = 3"}');
        await settle(300);
        session.send('stub:edit {"name":"config","edits":[{"old_string":"retries = 3","new_string":"retries = 5"}]}');
        await settle(300);
        assert.ok(lastEditOp().content.includes('at lines 1, 3'), 'the matches are named by line');
    } finally {
        await session.close();
    }
});

test('parallel writes of one name land in emission order — each version dereferences its own block', async () => {
    // The block-grained address (registry `use`): every bind names the
    // exact tool_use that spoke it, so two writes of one name in one
    // burst are two VERSIONS, not a race. (A message-grained
    // address could not tell them apart: the second edit would match
    // the pre-round body and its bind bury the first merge — the
    // block-grained address makes that class unrepresentable, so no
    // compensating wall is needed.)
    const session = openSession({ ...hardware, policy: { BURSTS: 40 } });
    try {
        session.send('stub:record {"name":"tool","body":"alpha\\nbeta\\ngamma"}');
        await settle(300);
        // two PARALLEL edits of one name in one burst, aimed at
        // DIFFERENT lines: both land, in emission order, each applied
        // over the result of the previous
        session.send(
            'stub:edit {"name":"tool","edits":[{"old_string":"alpha","new_string":"ALPHA"}]}\n' +
                'stub:edit {"name":"tool","edits":[{"old_string":"gamma","new_string":"GAMMA"}]}',
        );
        await settle(300);
        assert.deepEqual(
            await session.artifact('tool'),
            { name: 'tool', version: 3, body: 'ALPHA\nbeta\nGAMMA' },
            'both merges landed, in emission order',
        );
        // the ratchet: the intermediate version answers its pin — the two
        // writes share one MESSAGE but each dereferences its OWN block
        assert.equal((await session.artifact('tool', 2)).body, 'ALPHA\nbeta\ngamma');
        // record then edit in ONE round: the edit reads the version the
        // record just bound — dispatch is sequential in emission order
        // and each write carries its own address, so the round is
        // coherent without a special case
        session.send(
            'stub:record {"name":"fresh","body":"x y z"}\n' +
                'stub:edit {"name":"fresh","edits":[{"old_string":"y","new_string":"q"}]}',
        );
        await settle(300);
        assert.deepEqual(await session.artifact('fresh'), { name: 'fresh', version: 2, body: 'x q z' });
        assert.equal((await session.artifact('fresh', 1)).body, 'x y z');
    } finally {
        await session.close();
    }
});

test('edit: a batch is one call, one version — in order, all-or-nothing', async () => {
    const session = openSession({ ...hardware, policy: { BURSTS: 40 } });
    const glass: any[] = [];
    session.stream((f: any) => f.type === 'event' && glass.push(f));
    try {
        session.send('stub:record {"name":"plan","body":"step one: dig\\nstep two: pour\\nstep three: wait"}');
        await settle(300);
        // three changes, ONE new version — not three
        session.send(
            'stub:edit {"name":"plan","edits":[' +
                '{"old_string":"step one: dig","new_string":"step one: survey"},' +
                '{"old_string":"step two: pour","new_string":"step two: dig and pour"},' +
                '{"old_string":"wait","new_string":"cure for a week"}]}',
        );
        await settle(300);
        assert.deepEqual(await session.artifact('plan'), {
            name: 'plan',
            version: 2,
            body: 'step one: survey\nstep two: dig and pour\nstep three: cure for a week',
        });
        assert.ok(glass.some(f => f.event === 'op' && f.name === 'edit' && f.content.includes('replaced 3 occurrences across 3 edits')));

        // all-or-nothing: a missing old_string in the MIDDLE refuses the
        // whole call — nothing binds, the body stays whole
        session.send(
            'stub:edit {"name":"plan","edits":[' +
                '{"old_string":"survey","new_string":"scout"},' +
                '{"old_string":"no such step","new_string":"x"}]}',
        );
        await settle(300);
        assert.equal((await session.artifact('plan')).version, 2, 'a half-applied batch never binds');
        assert.equal((await session.artifact('plan')).body.includes('survey'), true, 'the first edit did not leak through');

        // the self-reference guard: an old_string inside an earlier
        // new_string would re-edit the edit, not the body
        session.send(
            'stub:edit {"name":"plan","edits":[' +
                '{"old_string":"step three","new_string":"final step"},' +
                '{"old_string":"final","new_string":"closing"}]}',
        );
        await settle(300);
        assert.equal((await session.artifact('plan')).version, 2, 'the self-referential batch refused whole');
    } finally {
        await session.close();
    }
});

test('edit: the merged body survives the power boundary — bindBody reads the frame off the replayed journal', async () => {
    const journal = join(mkdtempSync(join(tmpdir(), 'edit-')), 'archive.jsonl');
    const first = openSession({ ...hardware, store: new FsStore(journal), policy: { BURSTS: 30 } });
    first.send('stub:record {"name":"creed","body":"the machine forgets nothing"}');
    await settle(300);
    first.send('stub:edit {"name":"creed","edits":[{"old_string":"forgets nothing","new_string":"loses nothing it was told"}]}');
    await settle(300);
    await first.close(); // power-off

    const second = openSession({ ...hardware, store: new FsStore(journal), policy: { BURSTS: 30 } });
    try {
        assert.deepEqual(await second.artifact('creed'), {
            name: 'creed',
            version: 2,
            body: 'the machine loses nothing it was told',
        });
        assert.equal((await second.artifact('creed', 1)).body, 'the machine forgets nothing');
        // the look back draws the same pair the live window saw — raw name +
        // content, the record named in the words
        const past = await second.backlog();
        assert.ok(past.some((f: any) => f.role === 'op' && f.name === 'edit' && f.content.includes('[edited creed@v2 — ')));
    } finally {
        await second.close();
    }
});

test('edit: the body derives across the compaction seam — resolvePrior reaches the base once it lives in memory', async () => {
    // The load-bearing path of the derivation: the edited version's body is
    // recomputed from the version it edited, and that base can sit in a
    // COMMITTED episode, not a live context. A compaction commits the
    // record+edit carriers to memory; resolution then reaches the base
    // through memory.find — the same one lookup before and after the seam,
    // no stored merged prose to carry across it.
    const session = openSession({ ...hardware, policy: { COMPACT_THRESHOLD: 150, BURSTS: 40 } });
    const glass: any[] = [];
    session.stream((f: any) => f.type === 'event' && glass.push(f));
    try {
        session.send('stub:record {"name":"law","body":"the base holds"}');
        await settle(300);
        session.send('stub:edit {"name":"law","edits":[{"old_string":"holds","new_string":"holds fast"}]}');
        await settle(300);
        // grow the context past the threshold so the carriers commit into
        // an episode (the base leaves the live context for memory)
        session.send('stub:pad 200');
        await settle(300);
        session.send('stub:pad 200');
        await settle(400);
        assert.ok(
            glass.some(f => f.event === 'begin'),
            'a compaction committed — the base carrier is in memory now',
        );
        // v2 still resolves: its edit carrier recomputes the merged body
        // from v1, found in the committed episode
        assert.deepEqual(await session.artifact('law'), {
            name: 'law',
            version: 2,
            body: 'the base holds fast',
        });
        assert.equal((await session.artifact('law', 1)).body, 'the base holds');
    } finally {
        await session.close();
    }
});
