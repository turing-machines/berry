import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { scratch, drive as harnessDrive, of, lastAssistantText } from './harness.ts';

// The live edge-case suite — drives the REAL model through the whole
// machine and asserts MECHANICS (events, contexts, the journal), never
// prose: the model is a hardware part here, and the tests probe the
// seams around it — compactions landing on bind sites, hibernation across
// process lives, crash recovery, direct reclaim, the budget cut,
// recall across a compaction, rebinding.
//
// Opt-in and paid: LIVE=1 (npm run test:live) — every test spends real
// API calls. The default `npm test` loads this file and skips
// everything, per the suite discipline. Needs the model key (llm.js
// finds OPENROUTER_API_KEY via a parent .env); the recall test
// additionally needs the embedder and self-skips without it.
const LIVE = process.env.LIVE === '1';
// A small burst budget makes every answer short (cheap) and makes the
// budget-cut test forceable. Must be set BEFORE llm.js loads — hence
// the dynamic imports below.
if (LIVE) process.env.BURST_BUDGET ??= '600';

const { Machine } = LIVE ? await import('../machine/index.ts') : { Machine: null as any };
const { FsStore } = LIVE ? await import('../adapters/store-fs/index.ts') : { FsStore: null as any };

const drive = (options: any) => harnessDrive(Machine, options);

let embedderUp = false;
if (LIVE) {
    try {
        const { embed } = await import('../adapters/embed-http/index.ts');
        await embed('ping');
        embedderUp = true;
    } catch {
        // recall-dependent asserts self-skip; everything else degrades
        // honestly (episodes commit unaddressed)
    }
}



// The invariants every live run must hold, whatever the model did.
function assertInvariants(events: any) {
    assert.equal(of(events, 'dangling').length, 0, 'no pointer ever dangles');
    for (const bind of of(events, 'bind')) {
        assert.ok(
            Number.isInteger(bind.binding.seq) || typeof bind.binding.blob === 'string',
            'every bind lands at a trajectory coordinate or a content address',
        );
    }
    // every completed compaction swapped in; shutdown may strand at most the
    // last in-flight projection (its context parks whole instead)
    assert.ok(of(events, 'begin').length >= of(events, 'compact').length - 1, 'compactions get their swaps');
    assert.equal(of(events, 'store-down').length, 0, 'the archive never faulted');
}

const opts = { skip: !LIVE && 'LIVE=1 to run against the model', timeout: 300_000 };

test('bind survives a compaction landing on its own stretch: load never dangles', opts, async () => {
    // The strand hazard: a bind and a threshold crossing on the
    // same stretch of context. Trajectory addressing must keep the
    // pointer alive wherever the cut lands.
    const { machine, events } = await drive({
        input:
            'Call the record tool with name "code-note" and body "the code word is: crane". ' +
            'After the tool answers, just say "done".',
        lines: ['Now call the lookup tool with name "code-note" and quote what is inside.'],
        policy: { COMPACT_THRESHOLD: 120, CONTEXT_WINDOW: 4000 },
    });
    assertInvariants(events);
    assert.ok(of(events, 'bind').length >= 1, 'the model bound the note');
    assert.ok(of(events, 'compact').length >= 1, 'the tiny threshold forced a compaction');
    const loads = of(events, 'load');
    assert.ok(loads.length >= 1, 'the model loaded the note back');
    assert.ok(loads[0].tokens > 0, 'the body came back whole');
    assert.equal(machine.registry.lookup('code-note')?.version, 1);
});

test('hibernation: a fact crosses two process lives verbatim', opts, async () => {
    const path = await scratch();
    const first = await drive({
        input: 'Remember the code word: crane. Confirm in one word.',
        store: new FsStore(path),
    });
    assertInvariants(first.events);
    assert.ok(of(first.events, 'flush').length >= 1, 'the context parked at shutdown');

    const second = await drive({
        input: 'What code word did I ask you to remember? Answer in one word.',
        store: new FsStore(path),
    });
    assertInvariants(second.events);
    assert.ok(of(second.events, 'wake').length >= 1, 'the parked agent woke');
    assert.match(lastAssistantText(second.machine).toLowerCase(), /crane/, 'the fact survived the power boundary');

    // and the trajectory stayed one line: run 2 coordinates strictly
    // extend run 1's, no collisions across the seam
    const parks = [];
    for (const line of (await readFile(path, 'utf8')).split('\n')) {
        if (!line) continue;
        const record = JSON.parse(line);
        if (record.kind === 'park') parks.push(record);
    }
    assert.ok(parks.length >= 2, 'both lives parked');
    // the PARK dialect: `window` today (coordinates only, §8); `seqs` on old archives
    const maxFirst = Math.max(...(parks[0].window ?? parks[0].seqs));
    const lastSeqs = parks[parks.length - 1].window ?? parks[parks.length - 1].seqs;
    assert.ok(Math.max(...lastSeqs) > maxFirst, 'the trajectory counter resumed past the archive');
    assert.equal(new Set(lastSeqs).size, lastSeqs.length, 'no coordinate ever repeats in a context');
});

test('crash recovery: the cold context opens with the machine note', opts, async () => {
    const path = await scratch();
    // the world stays open until the background projection ripens into
    // a swap ('begin') — closing earlier races the seed: the swap is
    // honestly skipped past shutdown and the episode rides the park
    // record instead (by design; stripped below, that would leave
    // nothing in memory and nothing to recover toward)
    const first = await drive({
        input: 'Tell a short fairy tale about a cat, about 100 words.',
        policy: { COMPACT_THRESHOLD: 120, CONTEXT_WINDOW: 4000 },
        store: new FsStore(path),
        until: (events: any) => events.some((x: any) => x.event === 'begin'),
    });
    assertInvariants(first.events);
    assert.ok(first.stats.inMemory >= 1, 'the tiny threshold committed at least one episode');

    // the crash, OLD-ARCHIVE shape: today's journal resumes a crash-cut
    // run mid-stretch by construction (§8 — MESSAGE rows rebuild the
    // window, an EPISODE's `window` cursor anchors it), so the
    // cold-context note is the path of an archive PREDATING hibernation:
    // episodes only — no parks, no message rows, no window cursors
    const survived = (await readFile(path, 'utf8'))
        .split('\n')
        .filter(line => line && !line.includes('"kind":"park"') && !line.includes('"kind":"message"'))
        .map(line => {
            const record = JSON.parse(line);
            if (record.kind === 'episode') delete record.window; // the pre-window episode dialect
            return JSON.stringify(record);
        });
    await writeFile(path, survived.join('\n') + '\n');

    const second = await drive({
        input: 'what did we do before?',
        store: new FsStore(path),
    });
    assertInvariants(second.events);
    assert.equal(of(second.events, 'wake').length, 0, 'nothing to wake: the crash took the live contexts');
    // the recovery note opens the context as a PERCEPT — the machine writing
    // into a fresh context is a tool_use/tool_result pair (the receive canon),
    // not the operator's own line
    const messages = second.machine.agents.get(second.machine.fg).m.read();
    assert.equal(messages[0].role, 'assistant');
    assert.equal(messages[0].content[0].name, 'percept');
    assert.equal(messages[0].content[0].input.via, 'machine');
    assert.equal(messages[1].role, 'user');
    assert.match(String(messages[1].content[0].content), /this context is fresh, but the archive is not/);
});

test('direct reclaim: the wall blocks, never kills', opts, async () => {
    // A gap far too small for the model's output: the emergency path
    // must fire and the machine must come out the other side whole.
    const { events, stats } = await drive({
        input: 'Write a fairy tale about a dragon, about 250 words.',
        policy: { COMPACT_THRESHOLD: 150, CONTEXT_WINDOW: 300 },
    });
    assertInvariants(events);
    assert.ok(of(events, 'stall').length >= 1, 'the wall was hit and named');
    assert.ok(of(events, 'begin').length >= 1, 'the seed ripened and swapped in');
    assert.ok(stats.inMemory >= 1, 'the compacted episode committed');
});

test('the budget cut is a named boundary, not a fault', opts, async () => {
    // A cut model keeps its turn across bursts until it parks —
    // "no abridging" can carry the model through many straight cuts.
    // The machine's promise is only
    // that the cut is a boundary, never a fault. (No BURSTS fuse
    // here — budgets are operator policy.)
    const { events } = await drive({
        input: 'Write a 900-word fairy tale about a knight, in full, no abridging.',
    });
    assertInvariants(events);
    assert.ok(of(events, 'cut').length >= 1, 'max_tokens fired and was named');
    assert.ok(of(events, 'park').length >= 1, 'the machine ended through the named door: a clean park');
});

test('recall reaches a compacted fact, and the index rides along', { ...opts, skip: opts.skip || (!embedderUp && 'embedder down') }, async () => {
    const path = await scratch();
    // life 1: the fact compacts into memory — the world stays open until
    // the projection ripens into a swap, or the commit races shutdown
    const first = await drive({
        input: 'Remember: the code word is crane. Now tell a short fairy tale about a cat, about 120 words.',
        policy: { COMPACT_THRESHOLD: 150, CONTEXT_WINDOW: 4000 },
        store: new FsStore(path),
        until: (events: any) => events.some((x: any) => x.event === 'begin'),
    });
    assert.ok(first.stats.inMemory >= 1, 'the episode with the fact committed');

    // life 2 asks memory (crash-stripped, so the answer can only come
    // from recall, never from a woken context)
    const survived = (await readFile(path, 'utf8')).split('\n').filter(line => line && !line.includes('"kind":"park"'));
    await writeFile(path, survived.join('\n') + '\n');
    const second = await drive({
        input: 'Call the recall tool with the query "code word" and answer in one word: which word was found?',
        store: new FsStore(path),
    });
    assertInvariants(second.events);
    const recalls = of(second.events, 'recall');
    assert.ok(recalls.length >= 1, 'the model asked memory');
    assert.ok(recalls[0].hit, 'meaning translated to a moment');
    assert.match(lastAssistantText(second.machine).toLowerCase(), /crane/, 'the fact came back through the compaction and the crash');
});

test('the second executor, end to end: bound #! code runs and its OUTPUT lands in M', opts, async () => {
    const { HostComputer } = await import('../adapters/computer-host/index.ts');
    // bind writes the source onto the log; call resolves the same
    // pointer and executes it on the computer — read vs exec over
    // one logged entity. The tool_result carries stdout, so the model
    // can quote a string it never wrote and its source never printed
    // in the conversation.
    const { machine, events } = await drive({
        input:
            'Call the record tool with name "greeter" and body of exactly two lines:\n' +
            '#!/bin/sh\necho "wren $1"\n' +
            'After it answers, call the exec tool with name "greeter" and args ["7"], ' +
            'then answer with the exact output, one line.',
        computer: new HostComputer(),
    });
    assertInvariants(events);
    const bound = of(events, 'bind').find((x: any) => x.binding.name === 'greeter');
    assert.ok(bound?.code, 'the shebang was read as code at the bind door');
    const calls = of(events, 'exec');
    assert.ok(calls.length >= 1, 'the model executed the binding');
    assert.equal(calls[0].exit, 0, 'the process answered');
    assert.ok(calls[0].tokens > 0, 'the output landed in M');
    assert.match(lastAssistantText(machine), /wren 7/, 'the model quoted output only the computer could produce');
});

test('the door to the computer: a direct command runs, no binding needed', opts, async () => {
    const { HostComputer } = await import('../adapters/computer-host/index.ts');
    // call(command) is the direct exit into the computer — the command
    // rides in the tool_use (logged before it runs) and the shell
    // answers; nothing was bound first.
    const { machine, events } = await drive({
        input:
            'Call the exec tool with command "echo heron | tr a-z A-Z" — a direct command, ' +
            'no name. Then answer with the exact output, one word.',
        computer: new HostComputer(),
    });
    assertInvariants(events);
    const calls = of(events, 'exec');
    assert.ok(calls.length >= 1, 'the command ran');
    assert.equal(calls[0].exit, 0, 'the shell answered');
    assert.equal(calls[0].binding, null, 'nothing was resolved from the registry — the direct door');
    assert.match(lastAssistantText(machine), /HERON/, 'the model quoted output only the shell could produce');
});

test('rebinding is versioning, live — and /registry is the ls that shows it', opts, async () => {
    const { machine, events } = await drive({
        input:
            'Call the record tool with name "note" and body "version one". Then call record again ' +
            'with the same name "note" and body "version two, a longer one". Then say "done".',
        lines: ['Now call the lookup tool with name "/registry" and answer with how many names it lists.'],
    });
    assertInvariants(events);
    assert.ok(of(events, 'bind').length >= 2, 'both binds landed');
    assert.equal(machine.registry.lookup('note')?.version, 2, 'the pointer moved forward');
    assert.equal(machine.registry.lookup('note', 1)?.version, 1, 'the old version stays a pin');
    const view = of(events, 'load').find((x: any) => x.binding.name === '/registry');
    assert.ok(view, 'the model listed what exists — the machine view answered');
    assert.equal(view.binding.version, 0, 'a view is not an artifact: no version, nothing bound');
});
