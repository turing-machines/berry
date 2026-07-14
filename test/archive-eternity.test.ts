import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FsStore } from '../adapters/store-fs/index.ts';
import { Machine, noteOf, repair } from '../machine/index.ts';
import { bindBody } from '../core/registry/index.ts';

// Every fixture ends with the same oath: after restore, EVERY head the
// registry lists dereferences — no dangling over an intact archive.
// This sweep is what makes §10 mechanics instead of discipline: a
// migration that deletes an aging reader reddens a fixture HERE and
// does not ship (a dialect retired without a pinned fixture lets its
// reader be deleted with its writer, and production heads dangle over
// a WAL that holds every byte).
const resolves = (machine: any) => {
    for (const name of machine.registry.names) {
        const head = machine.registry.lookup(name);
        if (head.blob) continue; // media heads live on the blob plane
        assert.notEqual(machine.read(name), null, `"${name}" must resolve — no dangling over an intact archive`);
    }
};

// The eternity fixture (CANON §10): a BYTE-PINNED journal of the
// earliest dialect — EPISODE carrying messages verbatim, PARK
// carrying the context whole, a bind spoken under its retired
// wire name. This file never changes; every
// future reader must restore it green — a dialect change that reddens
// this test does not ship, it grows a reader instead.
const RELEASE_0_1 = [
    '{"kind":"episode","n":1,"by":1,"episode":[{"role":"user","content":"remember: staging runs on port 7343"},{"role":"assistant","content":[{"type":"tool_use","id":"t1","name":"bind","input":{"name":"staging-port","body":"staging runs on port 7343"}}]},{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"[bound]"}]}],"addresses":[null,null,null],"seqs":[1,2,3]}',
    '{"kind":"bind","name":"staging-port","seq":2}',
    '{"kind":"park","agent":1,"system":"init","episode":2,"focused":true,"messages":[{"role":"assistant","content":"the notes"},{"role":"user","content":"and one live line"}],"seqs":[4,5]}',
].join('\n');

test('the eternity fixture: the earliest dialect restores green, forever', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'ratchet-eternity-')), 'archive.jsonl');
    await writeFile(path, RELEASE_0_1 + '\n');
    const machine = new Machine({ store: new FsStore(path), policy: {} });
    const { episodes, bindings, agents } = await machine.restore();
    assert.equal(episodes, 1);
    assert.equal(bindings, 1);
    assert.equal(agents, 1);
    // memory holds the verbatim episode, addressable by coordinate
    assert.equal(machine.memory.read(1).length, 3);
    assert.equal(machine.memory.find(1).content, 'remember: staging runs on port 7343');
    // the archived call dereferences under its RETIRED wire name
    assert.equal(bindBody(machine.memory.find(2), 'staging-port'), 'staging runs on port 7343');
    assert.equal(machine.registry.lookup('staging-port').seq, 2);
    // the parked context wakes whole, with its coordinates
    const agent = machine.agents.get(1);
    assert.deepEqual(agent.m.seqs(), [4, 5]);
    assert.equal(agent.m.read()[1].content, 'and one live line');
    assert.equal(machine.fg, 1);
    resolves(machine);
});

// The 2026-07 dialects, byte-pinned the day they retired (the eternity
// law's second fixture — one per retired dialect, forever):
//   - the PROSE-CARRIER edit: the binding addressed the RESULT message,
//     the merged body rode verbatim after the machine's "[edited …]"
//     header (with @vN and without) — the current reader derives edits
//     from the model's tool_use instead, and the prose parser survives
//     only as bindBody's aging reader;
//   - the SUFFIX seed: the swap stamped "(episode N committed whole to
//     memory)" into the seed's text and no meta note rode the message —
//     noteOf's regex classifier is that dialect's aging reader.
const RELEASE_2026_07 = [
    '{"kind":"episode","n":1,"by":1,"episode":[{"role":"assistant","content":[{"type":"tool_use","id":"r1","name":"record","input":{"name":"weather","body":"#!node\\nforecast v1"}}]},{"role":"user","content":[{"type":"tool_result","tool_use_id":"r1","content":"[recorded weather@v1 — code: call(name) executes it]"}]},{"role":"assistant","content":[{"type":"tool_use","id":"e1","name":"edit","input":{"name":"weather","edits":[{"old_string":"v1","new_string":"v2"}]}}]},{"role":"user","content":[{"type":"tool_result","tool_use_id":"e1","content":"[edited weather@v2 — replaced 1 occurrence; the body below is the new version, what lookup(\\"weather\\") now answers.]\\n#!node\\nforecast v2"}]},{"role":"assistant","content":[{"type":"tool_use","id":"e2","name":"edit","input":{"name":"notes","edits":[{"old_string":"a","new_string":"b"}]}}]},{"role":"user","content":[{"type":"tool_result","tool_use_id":"e2","content":"[edited notes — replaced 1 occurrence; the body below is the new version, what lookup(\\"notes\\") now answers.]\\nplain b text"}]}],"addresses":[null,null,null,null,null,null],"seqs":[10,11,12,13,14,15]}',
    '{"kind":"bind","name":"weather","seq":10}',
    '{"kind":"bind","name":"weather","seq":13}',
    '{"kind":"bind","name":"notes","seq":15}',
    '{"kind":"park","agent":1,"system":"init","episode":2,"focused":true,"messages":[{"role":"assistant","content":"working notes on the stretch so far\\n\\n(episode 1 committed whole to memory)"},{"role":"user","content":"carry on"}],"seqs":[16,17]}',
].join('\n');

test('the 2026-07 dialects: the prose-carrier edit and the suffix seed restore green, forever', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'ratchet-eternity-')), 'archive.jsonl');
    await writeFile(path, RELEASE_2026_07 + '\n');
    const machine = new Machine({ store: new FsStore(path), policy: {} });
    const { episodes, bindings, agents } = await machine.restore();
    assert.equal(episodes, 1);
    assert.equal(bindings, 3);
    assert.equal(agents, 1);
    // the retired edit dialect dereferences from its prose carrier —
    // the versioned header and the version-less one alike
    assert.equal(machine.read('weather'), '#!node\nforecast v2');
    assert.equal(machine.read('notes'), 'plain b text');
    // the wall-era record still answers its version pin
    assert.equal(machine.read('weather', 1), '#!node\nforecast v1');
    // the suffix seed classifies as a note off its prose — the aging
    // classifier (noteOf), since no meta rode that dialect's messages
    const seed = machine.agents.get(1).m.read()[0];
    assert.deepEqual(noteOf(seed.content), { kind: 'seed', episode: 1 });
    resolves(machine);
});

// The MEANING-PLANE fixture (CANON §15) — the eternity law on the one
// plane whose resolver is learned and WILL be swapped. Its acceptance
// semantics, executable: the address is the ASK, never the vector —
// after an embedder swap, degrade-and-repair must answer every pinned
// ask with the episode it answered in the archive's home space. A
// resolver change that reddens this fixture does not ship; it grows a
// re-addressing.
//
// Two spaces over one corpus, axes PERMUTED between them: each resolver
// separates the three topics, and a vector carried ACROSS spaces scores
// a perfect hit on the wrong topic — the exact silent lie sameSpace's
// fail-closed rule refuses (core/store).
const keyword = (dims: any) => (text: any) => dims.map((word: any) => (text.includes(word) ? 1 : 0));
const spaceA = keyword(['staging', 'kitten', 'certificate']); // the archive's home space
const spaceB = keyword(['certificate', 'staging', 'kitten']); // the swapped-in resolver
const embedderOf = (id: any, space: any) => ({
    id,
    embed: async (text: any) => space(text),
    embedAll: async (texts: any) => texts.map(space),
});

// The pinned ask-set: what "the answers were preserved" MEANS.
const ASKS = [
    { ask: 'which port does the staging server use', episode: 1 },
    { ask: 'where does the kitten sleep', episode: 2 },
    { ask: 'when does the certificate renew', episode: 3 },
];

// Byte-pinned like every eternity fixture: a current-dialect archive
// whose EPISODE rows cache addresses under the home space's stamp.
const MEANING_2026_07 = [
    '{"kind":"message","agent":1,"seq":1,"role":"user","content":"the staging server listens on port 7343"}',
    '{"kind":"episode","n":1,"by":1,"seqs":[1],"addresses":[[1,0,0]],"embedder":"fixture-a/1"}',
    '{"kind":"message","agent":1,"seq":2,"role":"user","content":"the kitten sleeps on the warm windowsill"}',
    '{"kind":"episode","n":2,"by":1,"seqs":[2],"addresses":[[0,1,0]],"embedder":"fixture-a/1"}',
    '{"kind":"message","agent":1,"seq":3,"role":"user","content":"the tls certificate renews every ninety days"}',
    '{"kind":"episode","n":3,"by":1,"seqs":[3],"addresses":[[0,0,1]],"embedder":"fixture-a/1"}',
].join('\n');

test('the meaning plane: an embedder swap degrades loudly, repair re-addresses, and every pinned ask answers the same episode (§15)', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'ratchet-eternity-')), 'archive.jsonl');
    await writeFile(path, MEANING_2026_07 + '\n');

    // Home space: the cached addresses serve as written — the baseline
    // the swap must preserve.
    const home = new Machine({ store: new FsStore(path), embedder: embedderOf('fixture-a/1', spaceA), policy: {} });
    await home.restore();
    for (const { ask, episode } of ASKS) assert.equal(home.memory.nearest(spaceA(ask))?.n, episode, `home space: "${ask}"`);

    // The counterfactual the law exists for, pinned: home vectors READ
    // AS CURRENT under the swapped axes answer the STAGING episode to a
    // CERTIFICATE ask — a perfect-score wrong answer, silent forever.
    assert.equal(home.memory.nearest(spaceB('when does the certificate renew'))?.n, 1, 'foreign vectors served as current lie with full confidence');

    // The swap: every cached vector is foreign — degraded LOUDLY, named
    // per row, and the meaning search serves NOTHING rather than that lie.
    const events: any[] = [];
    const swapped = new Machine({
        store: new FsStore(path),
        embedder: embedderOf('fixture-b/1', spaceB),
        policy: {},
        on: (event: any, data: any) => events.push({ event, ...data }),
    });
    await swapped.restore();
    assert.deepEqual(
        events.filter((entry: any) => entry.event === 'foreign-addresses').map((entry: any) => entry.n),
        [1, 2, 3],
        'every degraded row is named on the glass',
    );
    for (const { ask } of ASKS) assert.equal(swapped.memory.nearest(spaceB(ask)), null, 'fail-closed: no answer over a foreign space, never a wrong one');
    assert.deepEqual(swapped.memory.gaps().map((gap: any) => gap.n), [1, 2, 3], 'the debt is named in full');

    // The first proven contact pays the debt — the same door a pin or a
    // recall opens (machine/compacting.ts repair) — and the ADDRESS
    // amendment lands on the journal, stamped with today's space.
    const amendments = new FsStore(path);
    await repair({
        embedder: embedderOf('fixture-b/1', spaceB),
        memory: swapped.memory,
        journal: (record: any) => amendments.append(record),
        on: () => {},
        down: () => false,
        repairing: null,
    });
    await amendments.flush();
    assert.deepEqual(swapped.memory.gaps(), [], 'the debt is paid');
    for (const { ask, episode } of ASKS) assert.equal(swapped.memory.nearest(spaceB(ask))?.n, episode, `repaired: "${ask}" answers the episode it always did`);

    // The amendments survive the power boundary: the next boot serves
    // immediately — no debt, same answers, the fixture's oath intact.
    const rebooted = new Machine({ store: new FsStore(path), embedder: embedderOf('fixture-b/1', spaceB), policy: {} });
    await rebooted.restore();
    assert.deepEqual(rebooted.memory.gaps(), [], 'the amendment replayed — no debt at boot');
    for (const { ask, episode } of ASKS) assert.equal(rebooted.memory.nearest(spaceB(ask))?.n, episode, `rebooted: "${ask}"`);
    resolves(rebooted);
});
