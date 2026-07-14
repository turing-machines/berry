import test from 'node:test';
import assert from 'node:assert/strict';
import { keyring } from '../core/secret/index.ts';

// The computer port's conformance suite (CANON §9: a port is a future
// trait — the typedef is its crib, THIS suite its law, computer-host
// its reference). An adapter earns the name by running this same
// function, never by resembling another adapter; what only ONE medium
// can promise (the jail's disk walls, the host's absolute paths) stays
// in that adapter's own file.
//
// makeComputer(opts?) -> a FRESH adapter instance; opts.secrets is a
// core/secret Keyring the adapter must ride into every call's env.
// The caller supplies node:test options (the docker gate skips where
// the medium is absent).
export function conform(name: string, makeComputer: (opts?: any) => Promise<any> | any, opts: any = {}) {
    const fresh = async (make?: any) => {
        const computer = await makeComputer(make);
        return computer;
    };
    const done = async (computer: any) => {
        await computer.close?.();
    };
    // Session workspaces persist on disk BY DESIGN, so the standing-
    // workspace wall counts earlier runs' leftovers too — the suite's
    // fresh names must not depend on how littered the host is.
    const roomy = async (run: () => Promise<void>) => {
        const held = process.env.COMPUTER_SESSIONS;
        process.env.COMPUTER_SESSIONS = '4096';
        try {
            await run();
        } finally {
            if (held === undefined) delete process.env.COMPUTER_SESSIONS;
            else process.env.COMPUTER_SESSIONS = held;
        }
    };

    test(`${name}: a #! body executes — stdout, stderr, exit, ms, no kill`, opts, async () => {
        const computer = await fresh();
        try {
            const r = await computer.exec('#!/bin/sh\necho spoken\necho warned >&2');
            assert.equal(r.out.trim(), 'spoken');
            assert.equal(r.err.trim(), 'warned');
            assert.equal(r.exit, 0);
            assert.equal(r.killed, null);
            assert.ok(r.ms >= 0);
        } finally {
            await done(computer);
        }
    });

    test(`${name}: args land in argv, stdin pipes through — input is data, never code`, opts, async () => {
        const computer = await fresh();
        try {
            const r = await computer.exec('#!/bin/sh\necho "$1-$2"; cat', {
                args: ['a', 'b; echo pwned'], // a shell-metacharacter arg stays one argv word
                stdin: 'from stdin',
            });
            assert.equal(r.out, 'a-b; echo pwned\nfrom stdin');
            assert.equal(r.exit, 0);
        } finally {
            await done(computer);
        }
    });

    test(`${name}: nonzero exit is a RESULT, not a fault — the code and stderr come back, nothing killed`, opts, async () => {
        const computer = await fresh();
        try {
            const r = await computer.exec('#!/bin/sh\necho listing >&2; exit 3');
            assert.equal(r.exit, 3);
            assert.equal(r.err.trim(), 'listing');
            assert.equal(r.killed, null);
        } finally {
            await done(computer);
        }
    });

    test(`${name}: the time fuse kills the run and says so`, opts, async () => {
        const computer = await fresh();
        try {
            const r = await computer.exec('#!/bin/sh\nsleep 30', { timeout: 1500 });
            assert.equal(r.killed, 'timeout');
            assert.equal(r.exit, null);
            assert.ok(r.ms < 8000, 'the fuse fired, not the sleep');
        } finally {
            await done(computer);
        }
    });

    test(`${name}: the scratch cwd is per-call — nothing survives between anonymous calls`, opts, async () => {
        const computer = await fresh();
        try {
            const stamp = `mark-${Date.now().toString(36)}`;
            await computer.exec(`#!/bin/sh\necho ${stamp} > state`);
            const second = await computer.exec('#!/bin/sh\ncat state 2>&1; true');
            assert.doesNotMatch(second.out, new RegExp(stamp));
        } finally {
            await done(computer);
        }
    });

    test(`${name}: a named session persists its workspace; a malformed name refuses in words`, opts, async () => {
        const computer = await fresh();
        try {
            await roomy(async () => {
                const session = `conf-${Date.now().toString(36)}`;
                const stamp = `kept-${Date.now().toString(36)}`;
                const first = await computer.exec(`#!/bin/sh\necho ${stamp} > kept.txt`, { session });
                assert.equal(first.exit, 0);
                assert.ok(typeof first.cwd === 'string' && first.cwd.length > 0, 'a session call names its workspace');
                const second = await computer.exec('#!/bin/sh\ncat kept.txt', { session });
                assert.match(second.out, new RegExp(stamp));
                const bad = await computer.exec('#!/bin/sh\ntrue', { session: 'Not Valid!' });
                assert.equal(bad.exit, null);
                assert.match(bad.err, /lowercase kebab/);
            });
        } finally {
            await done(computer);
        }
    });

    test(`${name}: the volume EXTENDS the world — bin/ rides the PATH tail, mnt/ lands data, escapes never land`, opts, async () => {
        const computer = await fresh();
        try {
            const r = await computer.exec('#!/bin/sh\nmytool\necho piped | cat\ncat mnt/notes\nls escape 2>/dev/null; true', {
                volume: [
                    { path: 'bin/mytool', data: '#!/bin/sh\necho the-tool-spoke', mode: 0o700 },
                    // a record named like a system binary must NOT answer
                    // for the world's own — the shadowing wall, on a
                    // harmless name
                    { path: 'bin/cat', data: '#!/bin/sh\necho shadowed', mode: 0o700 },
                    { path: 'mnt/notes', data: 'mounted-bytes' },
                    { path: '/tmp/ratchet-escape-test', data: 'nope' },
                    { path: '../escape', data: 'nope' },
                ],
            });
            assert.equal(r.exit, 0);
            assert.match(r.out, /the-tool-spoke/); // a name the world lacks resolves from bin/
            assert.match(r.out, /piped/); // the world's own cat answered
            assert.doesNotMatch(r.out, /shadowed/);
            assert.match(r.out, /mounted-bytes/);
            assert.doesNotMatch(r.out, /escape/);
        } finally {
            await done(computer);
        }
    });

    test(`${name}: a call's leftovers are reaped and COUNTED; a clean call reports nothing`, opts, async () => {
        const computer = await fresh();
        try {
            const run = await computer.exec('#!/bin/sh\nnohup sleep 47 >/dev/null 2>&1 &\necho spawned');
            assert.equal(run.exit, 0);
            assert.match(run.out, /spawned/);
            assert.ok((run.leaked ?? 0) >= 1, 'the survivor was counted — the answer can say it');
            const clean = await computer.exec('#!/bin/sh\necho done');
            assert.equal(clean.leaked, undefined, 'the field is absent, not zero');
        } finally {
            await done(computer);
        }
    });

    test(`${name}: the keyring rides the call env by NAME; the surface lists names, never values`, opts, async () => {
        const computer = await fresh({ secrets: keyring({ RATCHET_CONF_SECRET: 'hush' }) });
        try {
            assert.ok([...computer.keyring].includes('RATCHET_CONF_SECRET'));
            const r = await computer.exec('#!/bin/sh\nprintf "%s" "$RATCHET_CONF_SECRET"');
            assert.equal(r.exit, 0);
            assert.equal(r.out, 'hush');
        } finally {
            await done(computer);
        }
    });

    test(`${name}: read() lifts a produced file back — bytes whole, typed; a miss degrades, never throws`, opts, async () => {
        const computer = await fresh();
        if (typeof computer.read !== 'function') {
            await done(computer);
            return; // the optional half — an adapter without it refuses at the door instead
        }
        try {
            await roomy(async () => {
                const session = `conf-read-${Date.now().toString(36)}`;
                const made = await computer.exec('#!/bin/sh\nprintf made-bytes > out.txt', { session });
                assert.equal(made.exit, 0);
                const got = await computer.read(`${made.cwd}/out.txt`);
                assert.ok(got !== null && 'data' in got, 'the produced file answers');
                assert.equal(Buffer.from(got.data, 'base64').toString(), 'made-bytes');
                const miss = await computer.read(`${made.cwd}/absent.bin`);
                assert.ok(miss === null || 'error' in miss, 'a miss is an answer, never a throw');
            });
        } finally {
            await done(computer);
        }
    });
}
