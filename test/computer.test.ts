import test from 'node:test';
import assert from 'node:assert/strict';
import { callAnswer, echoLine, execTool, asScript, shebangHint, CALL_OUTPUT } from '../core/computer/index.ts';
import { HostComputer } from '../adapters/computer-host/index.ts';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tiktokenMeter } from '../adapters/meter-tiktoken/index.ts';
const tokens = (text: any) => tiktokenMeter.tokens(text);
const clip = (text: any, budget: any) => tiktokenMeter.clip(text, budget);

// The computer suite runs REAL subprocesses — /bin/sh and
// /usr/bin/env, present on any POSIX host — no keys, no services, so
// it lives in the default suite per the discipline.

// The port law first (CANON §9): the shared conformance suite every
// computer adapter must pass — the reference runs it un-gated.
import { conform } from './computer-conformance.ts';
conform('computer-host', (opts: any) => new HostComputer(opts ?? {}));

const computer = new HostComputer();
const label = 'greet@v3';

test('a #! body executes under its own shebang: stdout, exit, ms', async () => {
    const r = await computer.exec('#!/bin/sh\necho hello from the computer');
    assert.equal(r.out.trim(), 'hello from the computer');
    assert.equal(r.err, '');
    assert.equal(r.exit, 0);
    assert.equal(r.killed, null);
    assert.ok(r.ms >= 0);
});

test('the volume EXTENDS the world, never replaces it: bin/ rides the PATH tail, mnt/ lands data', async () => {
    const r = await computer.exec('#!/bin/sh\nmytool\necho piped | cat\ncat mnt/notes', {
        volume: [
            { path: 'bin/mytool', data: '#!/bin/sh\necho the-tool-spoke', mode: 0o700 },
            // a record named like a system binary must NOT answer for
            // the world's own — a recorded `git` shadowing /usr/bin/git
            // bricks every later call (the same wall, a harmless name)
            { path: 'bin/cat', data: '#!/bin/sh\necho shadowed', mode: 0o700 },
            { path: 'mnt/notes', data: 'mounted-bytes' },
        ],
    });
    assert.equal(r.exit, 0);
    assert.match(r.out, /the-tool-spoke/); // a name the world lacks resolves from bin/
    assert.match(r.out, /piped/); // the world's own cat answered
    assert.doesNotMatch(r.out, /shadowed/);
    assert.match(r.out, /mounted-bytes/);
});

test('the volume refuses an escape: absolute and .. paths never land', async () => {
    const r = await computer.exec('#!/bin/sh\nls escape 2>/dev/null; echo done', {
        volume: [
            { path: '/tmp/ratchet-escape-test', data: 'nope' },
            { path: '../escape', data: 'nope' },
        ],
    });
    assert.equal(r.exit, 0);
    assert.doesNotMatch(r.out, /escape/);
});

test('args land in argv, stdin pipes through — input is data, never code', async () => {
    const r = await computer.exec('#!/bin/sh\necho "$1-$2"; cat', {
        args: ['a', 'b; echo pwned'], // a shell-metacharacter arg stays one argv word
        stdin: 'from stdin',
    });
    assert.equal(r.out, 'a-b; echo pwned\nfrom stdin');
    assert.equal(r.exit, 0);
});

test('nonzero exit is a RESULT, not a fault: stderr and the code come back', async () => {
    const r = await computer.exec('#!/bin/sh\necho listing >&2; exit 3');
    assert.equal(r.exit, 3);
    assert.equal(r.err.trim(), 'listing');
    assert.equal(r.killed, null);
});

test('a missing interpreter is the executor failing: exit null, the error verbatim', async () => {
    // The shebang path itself is dead — the kernel refuses the exec:
    // the executor's own fault, exit null. (`env missing-cmd` is the
    // OTHER case: env runs and exits 127 — a result, not a fault.)
    const r = await computer.exec('#!/no/such/interpreter\nwhatever');
    assert.equal(r.exit, null);
    assert.ok(r.err.length > 0, 'the exec error rides as stderr');
    const result = await computer.exec('#!/usr/bin/env no-such-interpreter-xyz\nwhatever');
    assert.equal(result.exit, 127, "env's own answer is a process result");
});

test('shebangHint: the doctor reads the #! first line, not the interpreter that runs', () => {
    // A bare name — the classic foot-gun (`#!node`): the kernel searches no
    // PATH for a shebang, so it never launches, and the hint names the fix.
    assert.match(shebangHint('#!node\nconsole.log(1)') ?? '', /bare name/);
    assert.match(shebangHint('#!node\nx') ?? '', /#!\/usr\/bin\/env node/);
    // A relative path — resolved against the cwd, not the PATH.
    assert.match(shebangHint('#!bin/node\nx') ?? '', /relative path/);
    // A CRLF tail — the kernel folds the \r into the interpreter path.
    assert.match(shebangHint('#!/usr/bin/env node\r\nx') ?? '', /carriage return/);
    // An empty interpreter — `#!` with nothing after it.
    assert.match(shebangHint('#! \nx') ?? '', /names no interpreter/);
    // A sound absolute path — the shape is right; existence is a runtime
    // question the doctor does not answer. So is a body with no shebang (a
    // shell line) and a non-string.
    assert.equal(shebangHint('#!/usr/bin/env node\nx'), null);
    assert.equal(shebangHint('#!/bin/sh\necho hi'), null);
    assert.equal(shebangHint('echo not a shebang'), null);
    assert.equal(shebangHint(42), null);
});

test('a bare-name shebang fails with the doctor spelling the fix, not a raw ENOENT', async () => {
    // `#!node` is un-launchable (the kernel searches no PATH); the executor
    // enriches the spawn ENOENT with the shift-left diagnosis.
    const r = await computer.exec('#!node\nconsole.log("never runs")');
    assert.equal(r.exit, null, 'the kernel refused the exec — the executor failed, not the program');
    assert.match(r.err, /bare name/);
    assert.match(r.err, /#!\/usr\/bin\/env node/);
});

test('echoLine: a clipped command quote SAYS its cut — an unmarked cut reads as the machine mangling the argument', () => {
    // observed live: "--project-dir /work" fell exactly on the 60-char
    // cut and echoed as "--project-dir /" — the model rebuilt its whole
    // command around a mangling that never happened
    assert.equal(echoLine('short line'), 'short line');
    const trap = '/work/svc-brainstorm/scripts/start-server.sh --project-dir /work --open';
    assert.equal(echoLine(trap), `${trap.slice(0, 60)}…`);
    assert.equal(echoLine('first line\nsecond line'), 'first line…', 'dropped lines are a cut too');
    assert.equal(echoLine(undefined), '');
});

test('callAnswer: a session names its persistent workspace; a scratch call does not', () => {
    const withCwd = callAnswer(label, { out: 'ok\n', err: '', exit: 0, ms: 5, killed: null, cwd: '/tmp/ratchet-session-build' });
    assert.match(withCwd, /\[workspace \/tmp\/ratchet-session-build/);
    assert.match(withCwd, /persist across calls/);
    assert.ok(withCwd.indexOf('[workspace') < withCwd.indexOf('ok'), 'the workspace line rides the header, above the body — it survives an output cut');
    // no cwd (a scratch call) — no workspace line at all
    const scratch = callAnswer(label, { out: 'ok\n', err: '', exit: 0, ms: 5, killed: null });
    assert.doesNotMatch(scratch, /workspace/);
});

test('a session exec reports its cwd; a scratch call reports none', async () => {
    const computer = new HostComputer();
    const named = await computer.exec('#!/bin/sh\ntrue', { session: 'cwd-probe' });
    assert.match(named.cwd ?? '', /ratchet-session-cwd-probe/);
    const scratch = await computer.exec('#!/bin/sh\ntrue');
    assert.equal(scratch.cwd, undefined, 'a scratch call has no workspace to keep');
});

test('the time fuse kills the process tree and says so', async () => {
    const r = await computer.exec('#!/bin/sh\necho partial; sleep 30', { timeout: 200 });
    assert.equal(r.killed, 'timeout');
    assert.equal(r.exit, null);
    assert.equal(r.out.trim(), 'partial'); // what emerged before the fuse survives
    assert.ok(r.ms < 5000, 'the fuse fired, not the sleep');
});

test('the scratch cwd is per-call and dies with the call', async () => {
    const first = await computer.exec('#!/bin/sh\necho x > state; pwd');
    const second = await computer.exec('#!/bin/sh\nls');
    assert.match(first.out, /ratchet-call-/);
    assert.equal(second.out.trim(), 'body', 'nothing survives between calls but the script itself');
});

test('callAnswer: exit in the header, stderr sectioned only when non-empty', () => {
    assert.equal(
        callAnswer(label, { out: 'ok\n', err: '', exit: 0, ms: 84, killed: null }),
        '--- exec: greet@v3, exit 0, 84 ms ---\nok\n',
    );
    const withErr = callAnswer(label, { out: 'ok', err: 'warn', exit: 1, ms: 5, killed: null });
    assert.match(withErr, /exit 1/);
    assert.match(withErr, /--- stderr ---\nwarn/);
    const silent = callAnswer(label, { out: '', err: '', exit: 0, ms: 2, killed: null });
    assert.equal(silent, '--- exec: greet@v3, exit 0, 2 ms ---'); // no body, just the header
});

test('callAnswer: the fuses name themselves; overflow truncates by the rod, full size named', () => {
    const killed = callAnswer(label, { out: 'part', err: '', exit: null, ms: 30000, killed: 'timeout' });
    assert.match(killed, /exec killed: the time fuse fired after 30000 ms/);
    assert.match(killed, /ask a larger `timeout`/); // the way past the fuse is named where it fires
    assert.match(killed, /stands through connect/); // work that outlives runs is pointed at the resident door
    assert.match(killed, /part/);
    const flooded = callAnswer(label, { out: 'head', err: '', exit: null, ms: 10, killed: 'flood' });
    assert.match(flooded, /flooded past the byte guard/);
    const long = 'word '.repeat(100);
    const clipped = callAnswer(label, { out: long, err: '', exit: 0, ms: 1, killed: null }, 10);
    assert.match(clipped, /\[truncated: CALL_OUTPUT \(10 tokens\); full output \d+ tokens\]/);
    assert.ok(tokens(clipped) < tokens(long), 'the answer is smaller than the flood');
});

test('clip: the rod cuts in its own unit', () => {
    assert.equal(clip('short', 100), null); // fits: nothing to cut
    const cut = clip('one two three four five', 2);
    assert.notEqual(cut, null);
    assert.ok(tokens(cut) <= 2);
});

test('a bare command gets the shell hat; a #! script keeps its own', () => {
    assert.equal(asScript('ls -la'), '#!/bin/sh\nls -la');
    assert.equal(asScript('#!/usr/bin/env node\n1'), '#!/usr/bin/env node\n1');
});

test('a direct command runs under /bin/sh — the door to the computer, no binding needed', async () => {
    const r = await computer.exec(asScript('echo "$1" | tr a-z A-Z'), { args: ['hi there'] });
    assert.equal(r.out.trim(), 'HI THERE');
    assert.equal(r.exit, 0);
});

test('the dialect: call is the sixth operation, two doors in, input typed as data', () => {
    assert.equal(execTool.name, 'exec');
    assert.ok(execTool.input_schema.properties.command, 'the direct door exists');
    assert.ok(execTool.input_schema.properties.name, 'the bound-tool door exists');
    assert.equal((execTool.input_schema.properties as any).version, undefined, "a tool runs at its latest — old versions are load's business");
    assert.deepEqual(execTool.input_schema.required, [], 'exactly-one-of is the dispatcher’s check');
    assert.equal(execTool.input_schema.properties.args.items.type, 'string');
    assert.ok(CALL_OUTPUT > 0);
});

test('a named session persists its workspace across calls; scratch still dies', async () => {
    const computer = new HostComputer();
    const stamp = `s-${Date.now()}`;
    await computer.exec(`#!/bin/sh\necho ${stamp} > kept.txt`, { session: 'test-workspace' });
    const second = await computer.exec('#!/bin/sh\ncat kept.txt', { session: 'test-workspace' });
    assert.match(second.out, new RegExp(stamp)); // the workspace lived
    const scratch = await computer.exec('#!/bin/sh\ncat kept.txt 2>&1; true');
    assert.doesNotMatch(scratch.out, new RegExp(stamp)); // the anonymous call sees nothing
    const bad = await computer.exec('#!/bin/sh\ntrue', { session: 'Not Valid!' });
    assert.equal(bad.exit, null);
    assert.match(bad.err, /lowercase kebab/);
});

test('read: a produced file rides back off the host as base64 + a typed guess, out of band from the output budget', async () => {
    const computer = new HostComputer();
    const dir = await mkdtemp(join(tmpdir(), 'ratchet-read-'));
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'); // a PNG header as stand-in bytes
    const file = join(dir, 'made.png');
    await writeFile(file, png);
    const got = await computer.read(file);
    assert.ok(got !== null && 'data' in got, 'the produced file answers');
    assert.equal(got.media_type, 'image/png'); // the extension's guess (the door sniffs to confirm)
    assert.equal(Buffer.from(got.data, 'base64').toString('hex'), png.toString('hex')); // bytes round-trip whole
    // an mp3 extension guesses audio; the door will sniff the bytes to confirm
    const mp3 = join(dir, 'made.mp3');
    await writeFile(mp3, Buffer.from('494433', 'hex'));
    const heard = await computer.read(mp3);
    assert.ok(heard !== null && 'data' in heard && heard.media_type === 'audio/mpeg');
    // a miss NAMES its cause (§5): absent and a directory are different
    // mistakes with different cures — the door quotes the cause verbatim
    const absent = await computer.read(join(dir, 'nope.png'));
    assert.ok(absent !== null && 'error' in absent && /nothing exists at this path/.test(absent.error));
    const folder = await computer.read(dir);
    assert.ok(folder !== null && 'error' in folder && /not a regular file/.test(folder.error));
});

test("a call's process tree dies with the call: a backgrounded survivor is reaped and COUNTED", async () => {
    const { execSync } = await import('node:child_process');
    // the exact shape that used to leak a "standing" server: nohup + &
    // — the call answers exit 0, and without the reap the orphan lived
    // on in silence until some watchdog killed it
    const run = await computer.exec('#!/bin/sh\nnohup sleep 37 >/dev/null 2>&1 &\necho spawned');
    assert.equal(run.exit, 0);
    assert.match(run.out, /spawned/);
    assert.ok((run.leaked ?? 0) >= 1, 'the survivor was counted — the answer can say it');
    await new Promise(resolve => setTimeout(resolve, 300));
    const survivors = (() => {
        try {
            return execSync('pgrep -f "sleep 3[7]" | wc -l', { encoding: 'utf8' }).trim();
        } catch {
            return '0';
        }
    })();
    assert.equal(survivors, '0', 'nothing outlives the call');
    // a clean call reports nothing — the field is absent, not zero
    const clean = await computer.exec('#!/bin/sh\necho done');
    assert.equal(clean.leaked, undefined);
});

test('the keyring rides the call env by name; PATH cannot be shadowed', async () => {
    const { keyring } = await import('../core/secret/index.ts');
    const ringed = new HostComputer({ secrets: keyring({ RATCHET_TEST_SECRET: 'hush', PATH: 'evil' }) });
    assert.deepEqual([...ringed.keyring], ['RATCHET_TEST_SECRET', 'PATH']); // names on the surface, never values
    const r = await ringed.exec('#!/bin/sh\nprintf "%s|" "$RATCHET_TEST_SECRET"; command -v sh > /dev/null && printf ok');
    assert.equal(r.exit, 0);
    assert.equal(r.out, 'hush|ok'); // the secret crossed; PATH still resolves binaries — composed last, never shadowed
});

test('without a keyring the env stays cleared: the host environment never leaks into a call', async () => {
    const r = await computer.exec('#!/bin/sh\nprintf "%s" "${HOME-absent}"');
    assert.equal(r.exit, 0);
    assert.equal(r.out, 'absent'); // HOME is set in the operator process and must not cross uninvited
});

test('the workspace wall: COMPUTER_SESSIONS refuses a NEW session name past it; reuse rides free', async () => {
    const computer = new HostComputer();
    const held = process.env.COMPUTER_SESSIONS;
    // sessions persist on disk BY DESIGN, so the wall counts standing
    // workspaces from earlier runs too — size it relative to now
    const { readdirSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const standing = readdirSync(tmpdir()).filter((name: string) => name.startsWith('ratchet-session-')).length;
    process.env.COMPUTER_SESSIONS = String(standing + 1);
    try {
        const name = `wall-${Date.now().toString(36)}`;
        const first = await computer.exec('#!/bin/sh\necho standing', { session: name });
        assert.equal(first.exit, 0, 'the first workspace stands');
        const second = await computer.exec('#!/bin/sh\necho never', { session: `${name}-b` });
        assert.match(second.err, /the COMPUTER_SESSIONS wall/);
        assert.equal(second.exit, null);
        const reuse = await computer.exec('#!/bin/sh\necho again', { session: name });
        assert.equal(reuse.exit, 0, 'a standing workspace is reused past the wall');
    } finally {
        if (held === undefined) delete process.env.COMPUTER_SESSIONS;
        else process.env.COMPUTER_SESSIONS = held;
    }
});

test("the call's own timeout ask: honored under the ceiling, clamped past it, malformed falls to the wall", async () => {
    const { execDoor } = await import('../machine/index.ts');
    const seen: any[] = [];
    const ctx: any = {
        computer: {
            timeout: 1000,
            timeoutMax: 5000,
            output: CALL_OUTPUT,
            exec: async (_body: any, opts: any) => {
                seen.push(opts.timeout);
                return { out: 'ok', err: '', exit: 0, ms: 1, killed: null };
            },
        },
        installed: () => [],
        policy: { GATE: 'open' },
        on: () => {},
        meter: tiktokenMeter,
    };
    const agent = { id: 'a1' };
    const ask = (input: any) => ({ id: 't1', input });
    await execDoor.handle(ctx, agent, ask({ command: 'echo hi', timeout: 3000 }), false);
    assert.equal(seen[0], 3000, 'an ask under the ceiling is honored verbatim');
    await execDoor.handle(ctx, agent, ask({ command: 'echo hi', timeout: 60_000 }), false);
    assert.equal(seen[1], 5000, 'an ask past the ceiling is clamped to it — the wall stays the operator\'s');
    await execDoor.handle(ctx, agent, ask({ command: 'echo hi' }), false);
    assert.equal(seen[2], 1000, 'no ask — the operator wall');
    await execDoor.handle(ctx, agent, ask({ command: 'echo hi', timeout: -5 }), false);
    assert.equal(seen[3], 1000, 'a malformed ask falls to the wall, never to zero');
});
