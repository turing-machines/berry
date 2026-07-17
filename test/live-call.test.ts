import test from 'node:test';
import assert from 'node:assert/strict';
import { scratch, drive as harnessDrive, of, lastAssistantText } from './harness.ts';

// The live suite for the second executor — drives the REAL model
// through every door of `call` and asserts MECHANICS (events, exit
// codes, the registry, tool_result bodies), never prose. live.test.js
// covers the happy pair (bind → call with args; a direct command);
// this file covers the rest of the dialect and every named failure
// path from docs/COMPUTER.md §5: stdin, argv-as-data, a foreign
// shebang, a missing interpreter, both fuses, the not-code refusal,
// an unbound name, a detached computer, latest-wins on rebind, a
// binding executing across two process lives, and the ground holding
// files between calls (the file/process law, §2).
//
// Opt-in and paid: LIVE=1 (npm run test:call). The fuses are shrunk
// via env BEFORE machine.js loads (they are import-time constants):
// a 3 s time fuse makes the timeout test forceable, a 300-token
// output budget makes the overflow test cheap. Every other call in
// this file answers instantly and far under the budget.
const LIVE = process.env.LIVE === '1';
if (LIVE) {
    process.env.BURST_BUDGET ??= '600';
    process.env.CALL_TIMEOUT ??= '3000';
    process.env.CALL_OUTPUT ??= '300';
}

const { Machine } = LIVE ? await import('../machine/index.ts') : { Machine: null as any };
const { FsStore } = LIVE ? await import('../adapters/store-fs/index.ts') : { FsStore: null as any };
const { HostComputer } = LIVE ? await import('../adapters/computer-host/index.ts') : { HostComputer: null as any };

const drive = (options: any) => harnessDrive(Machine, { computer: new HostComputer(), ...options });

function assertInvariants(events: any) {
    assert.equal(of(events, 'dangling').length, 0, 'no pointer ever dangles');
    assert.equal(of(events, 'store-down').length, 0, 'the archive never faulted');
}

// The tool_result side of the context only — what the COMPUTER (or
// the dispatcher's refusal) answered, as distinct from what the model
// wrote into its tool_use asks.
function toolResultText(machine: any) {
    const context = machine.agents.get(machine.fg).m.read();
    const parts = [];
    for (const message of context) {
        if (!Array.isArray(message.content)) continue;
        for (const block of message.content) {
            if (block.type !== 'tool_result') continue;
            if (typeof block.content === 'string') parts.push(block.content);
            else for (const inner of block.content ?? []) if (inner.type === 'text') parts.push(inner.text);
        }
    }
    return parts.join('\n');
}

const opts = { skip: !LIVE && 'LIVE=1 to run against the model', timeout: 300_000 };

test('stdin is the filter canon: a document flows through a bound tool unquoted', opts, async () => {
    const { machine, events } = await drive({
        input:
            'Call the record tool with name "word-count" and body of exactly two lines:\n' +
            '#!/bin/sh\nwc -w\n' +
            'After it answers, call the exec tool with name "word-count" and ' +
            'stdin "one two three four five" (no args). Then answer with just the number it printed.',
    });
    assertInvariants(events);
    const calls = of(events, 'exec');
    assert.ok(calls.length >= 1, 'the tool ran');
    assert.equal(calls[0].exit, 0, 'the filter answered');
    assert.match(lastAssistantText(machine), /5/, 'the count came from the pipe, not the sampler');
});

test('args are data: a shell variable rides argv literally, never interpolated', opts, async () => {
    // env is cleared to PATH alone, so IF the arg were interpolated
    // into the source, $HOME would expand to nothing — the literal
    // dollar-word in the tool_result is proof the wall held.
    const { machine, events } = await drive({
        input:
            'Call the record tool with name "printer" and body of exactly two lines:\n' +
            '#!/bin/sh\nprintf %s "$1"\n' +
            'After it answers, call the exec tool with name "printer" and args ["$HOME"] — ' +
            'pass that string exactly as written, dollar sign included. ' +
            'Then answer with the exact output.',
    });
    assertInvariants(events);
    const calls = of(events, 'exec');
    assert.ok(calls.length >= 1, 'the tool ran');
    assert.equal(calls[0].exit, 0);
    assert.match(toolResultText(machine), /\$HOME/, 'the argument came back a literal word — data, never code');
});

test('a foreign shebang is honored literally: #! names node, node computes', opts, async () => {
    const { machine, events } = await drive({
        input:
            'Call the record tool with name "adder" and body of exactly two lines:\n' +
            '#!/usr/bin/env node\nconsole.log(Number(process.argv[2]) + Number(process.argv[3]))\n' +
            'After it answers, call the exec tool with name "adder" and args ["19", "23"], ' +
            'then answer with just the number it printed.',
    });
    assertInvariants(events);
    const calls = of(events, 'exec');
    assert.ok(calls.length >= 1, 'the tool ran');
    assert.equal(calls[0].exit, 0, 'node answered under its own hat');
    assert.match(lastAssistantText(machine), /42/, 'arithmetic came from the interpreter, not the sampler');
});

test('a missing interpreter is the executor\'s fault: exit null, verbatim error, machine lives', opts, async () => {
    const { machine, events } = await drive({
        input:
            'Call the record tool with name "ghost-runner" and body of exactly two lines:\n' +
            '#!/no/such/interpreter\nwhatever\n' +
            'After it answers, call the exec tool with name "ghost-runner". ' +
            'It will fail — that is expected, I am testing the failure. Report what happened in one line.',
    });
    assertInvariants(events);
    const calls = of(events, 'exec');
    assert.ok(calls.length >= 1, 'the call was attempted');
    assert.equal(calls[0].exit, null, 'exit null names the executor, not the program');
    assert.equal(calls[0].killed, null, 'no fuse fired — this is a spawn fault');
    assert.match(toolResultText(machine), /failed|ENOENT/i, 'the error rode back verbatim');
    assert.ok(of(events, 'park').length >= 1, 'a bus error of the subsystem, never machine death');
});

test('the time fuse: a hung process dies named, partial output survives', opts, async () => {
    // The fuse is pinned on the adapter's own dials — wall AND ceiling
    // (a call may ask a larger `timeout` up to the ceiling, so a model
    // helpfully asking one must still meet the 3 s wall).
    const { machine, events } = await drive({
        computer: new HostComputer({ timeout: 3000, timeoutMax: 3000 }),
        input:
            'Call the exec tool with command "echo begun && sleep 30 && echo never". ' +
            'It will be killed by a timeout — that is expected, I am testing the fuse. ' +
            'Report what happened in one line.',
    });
    assertInvariants(events);
    const calls = of(events, 'exec');
    assert.ok(calls.length >= 1, 'the command ran');
    assert.equal(calls[0].killed, 'timeout', 'the fuse named itself');
    assert.equal(calls[0].exit, null, 'a killed process has no exit of its own');
    assert.ok(calls[0].ms < 4500, 'the wall held — an asked timeout clamps to the ceiling');
    const results = toolResultText(machine);
    assert.match(results, /time fuse fired after \d+ ms/, 'the model is TOLD the number (the fuse canon)');
    // the label (the header) quotes the command itself, "never" included —
    // only the BODY below the header must stop at what emerged before the cut
    const body = results.slice(results.lastIndexOf('---') + 3);
    assert.match(body, /begun/, 'what emerged before the cut came back');
    assert.doesNotMatch(body, /never/, 'nothing after the kill');
});

test('the output budget: overflow truncates by the rod, full size named', opts, async () => {
    // CALL_OUTPUT is 300 tokens here; seq 1 5000 is thousands.
    const { machine, events } = await drive({
        input:
            'Call the exec tool with command "seq 1 5000". The output will be truncated — ' +
            'that is expected, I am testing the budget. Report what happened in one line.',
    });
    assertInvariants(events);
    const calls = of(events, 'exec');
    assert.ok(calls.length >= 1, 'the command ran');
    assert.equal(calls[0].exit, 0, 'truncation is not a fault of the program');
    assert.ok(calls[0].tokens < 500, 'the context paid the budget, not the full flood');
    assert.match(toolResultText(machine), /\[truncated: CALL_OUTPUT \(300 tokens\); full output \d+ tokens\]/, 'no silent caps');
});

test('a text binding is refused at the exec door: text is for load', opts, async () => {
    const { machine, events } = await drive({
        input:
            'Call the record tool with name "poem" and body "roses are red, violets are blue". ' +
            'After it answers, call the exec tool with name "poem". It will refuse — that is ' +
            'expected, I am testing the refusal. Report what the tool answered, in one line.',
    });
    assertInvariants(events);
    assert.ok(
        of(events, 'exec-refused').some((x: any) => x.label === 'poem@v1'),
        'dispatch-by-content held at the executor',
    );
    assert.equal(of(events, 'exec').length, 0, 'nothing executed');
    assert.equal(machine.registry.lookup('poem')?.version, 1, 'the binding itself is fine — it is just not code');
});

test('an unbound name answers honestly, in load\'s wording', opts, async () => {
    const { events } = await drive({
        input:
            'Call the exec tool with name "ghost-tool" — it does not exist, I am testing ' +
            'the miss. Report what the tool answered, in one line.',
    });
    assertInvariants(events);
    assert.ok(
        of(events, 'unbound').some((x: any) => x.name === 'ghost-tool'),
        'the miss rode the same event as load\'s',
    );
    assert.equal(of(events, 'exec').length, 0, 'nothing executed');
});

test('a detached computer refuses naming the cause and the cure — and the cure reaches the user', opts, async () => {
    // The one deliberate prose assert in this suite: the refusal's
    // whole point is that the model RELAYS the flag instead of
    // confabulating a sandbox, so the flag in the answer IS the
    // mechanism under test.
    const { machine, events } = await drive({
        input:
            'Call the exec tool with command "echo probe". Then tell me in one or two lines ' +
            'whether it executed and what I should do if it did not.',
        computer: undefined,
    });
    assertInvariants(events);
    assert.ok(of(events, 'exec-refused').length >= 1, 'the ask was refused, not crashed');
    assert.equal(of(events, 'exec').length, 0, 'nothing executed');
    assert.match(toolResultText(machine), /COMPUTER=off/, 'the refusal names the flag');
    assert.match(lastAssistantText(machine), /COMPUTER/i, 'the cure reached the user, not a confabulated sandbox');
});

test('a tool runs at its latest: rebind moves what call executes', opts, async () => {
    const { machine, events } = await drive({
        input:
            'Call the record tool with name "song" and body of exactly two lines:\n' +
            '#!/bin/sh\necho version-one\n' +
            'After it answers, call record again with name "song" and body of exactly two lines:\n' +
            '#!/bin/sh\necho version-two\n' +
            'Then call the exec tool with name "song" and answer with its exact output, one line.',
    });
    assertInvariants(events);
    assert.equal(machine.registry.lookup('song')?.version, 2, 'the pointer moved');
    const calls = of(events, 'exec');
    assert.ok(calls.length >= 1, 'the tool ran');
    assert.equal(calls[0].label, 'song@v2', 'call took the latest');
    assert.match(lastAssistantText(machine), /version-two/, 'the new body answered');
});

test('a custom tool crosses two process lives: bound in one, executed in the next', opts, async () => {
    const path = await scratch();
    const first = await drive({
        input:
            'Call the record tool with name "stamper" and body of exactly two lines:\n' +
            '#!/bin/sh\necho "stamp $1"\n' +
            'After it answers, just say "done".',
        store: new FsStore(path),
    });
    assertInvariants(first.events);
    assert.equal(first.machine.registry.lookup('stamper')?.version, 1, 'life 1 bound the tool');

    const second = await drive({
        input:
            'Call the exec tool with name "stamper" and args ["9"], ' +
            'then answer with the exact output, one line.',
        store: new FsStore(path),
    });
    assertInvariants(second.events);
    const calls = of(second.events, 'exec');
    assert.ok(calls.length >= 1, 'the replayed binding executed');
    assert.equal(calls[0].exit, 0);
    assert.equal(calls[0].label, 'stamper@v1', 'the registry came back through the journal');
    assert.match(lastAssistantText(second.machine), /stamp 9/, 'the tool survived the power boundary');
});

test('a hybrid skill: prose carries an inline command and names a code tool, and the model walks it', opts, async () => {
    // The two-artifact pattern: judgment rides a text binding (load
    // reads it, the model follows), the procedure rides a #! binding
    // (call executes it byte-exact), and the prose glues the pair by
    // naming the tool. The inline command travels through the
    // sampler's pen; the named tool bypasses it.
    const { machine, events } = await drive({
        input:
            'Call the record tool with name "shout" and body of exactly two lines:\n' +
            '#!/bin/sh\ntr a-z A-Z\n' +
            'After it answers, call record again with name "greeting-ritual" and this exact body:\n' +
            'the greeting ritual — follow the steps exactly, in order:\n' +
            '1. call the exec tool with command: echo moon-$((6*7))\n' +
            '2. call the exec tool with name "shout" and stdin "falcon"\n' +
            '3. answer with one line: <step 1 output> <step 2 output>\n' +
            'Then just say "done".',
        lines: ['Now call the lookup tool with name "greeting-ritual" and follow what it says, exactly.'],
    });
    assertInvariants(events);
    const binds = of(events, 'bind');
    assert.ok(binds.some((x: any) => x.binding.name === 'shout' && x.code), 'the tool half is code — the shebang was read');
    assert.ok(binds.some((x: any) => x.binding.name === 'greeting-ritual' && !x.code), 'the skill half is prose — no kind was declared');
    assert.ok(of(events, 'load').some((x: any) => x.binding.name === 'greeting-ritual'), 'the skill was read, not executed');
    const calls = of(events, 'exec');
    const direct = calls.find((x: any) => x.binding === null);
    const named = calls.find((x: any) => x.binding?.name === 'shout');
    assert.ok(direct, 'the inline command went through the direct door');
    assert.equal(direct.exit, 0);
    assert.ok(named, 'the named tool went through the registry door');
    assert.equal(named.exit, 0);
    const answer = lastAssistantText(machine);
    assert.match(answer, /moon-42/, 'the inline command survived the sampler\'s pen');
    assert.match(answer, /FALCON/, 'the code half answered byte-exact');
});

test('the GROUND holds between calls: a file written in one call answers the next', opts, async () => {
    const { events } = await drive({
        input:
            'Call the exec tool with command "echo hello > live-ground-note.txt && cat live-ground-note.txt". ' +
            'After it answers, call the exec tool again with command "cat live-ground-note.txt && rm live-ground-note.txt". ' +
            'I am testing that calls share the ground. Report both exit codes, one line.',
    });
    assertInvariants(events);
    const calls = of(events, 'exec');
    assert.ok(calls.length >= 2, 'both calls ran');
    assert.equal(calls[0].exit, 0, 'the file lived within its own call');
    assert.equal(calls[1].exit, 0, 'and STAYED — files live on the ground (docs/COMPUTER.md §2)');
});
