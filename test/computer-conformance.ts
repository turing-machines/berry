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

    test(`${name}: the GROUND persists — files live on the ground, the machine's artifacts stay off it`, opts, async () => {
        const computer = await fresh();
        try {
            const stamp = `mark-${Date.now().toString(36)}`;
            assert.ok(typeof computer.ground === 'string' && computer.ground.length > 0, 'the surface names the ground');
            const first = await computer.exec(`#!/bin/sh\necho ${stamp} > ${stamp}.txt`);
            assert.equal(first.exit, 0);
            assert.equal(first.cwd, undefined, 'the ground is the surface fact, never per-call noise');
            const second = await computer.exec(`#!/bin/sh\ncat ${stamp}.txt; ls`);
            assert.match(second.out, new RegExp(stamp), 'a file written by one anonymous call answers the next — the file/process law');
            assert.doesNotMatch(second.out, /^body$/m, "the body script rides the machine's side dir, never the ground");
            await computer.exec(`#!/bin/sh\nrm -f ${stamp}.txt`);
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
            const stamp = `conf-read-${Date.now().toString(36)}`;
            const made = await computer.exec(`#!/bin/sh\nprintf made-bytes > ${stamp}.bin`);
            assert.equal(made.exit, 0);
            const got = await computer.read(`${computer.ground}/${stamp}.bin`);
            assert.ok(got !== null && 'data' in got, 'the produced file answers off the ground');
            assert.equal(Buffer.from(got.data, 'base64').toString(), 'made-bytes');
            const miss = await computer.read(`${computer.ground}/absent.bin`);
            assert.ok(miss === null || 'error' in miss, 'a miss is an answer, never a throw');
            await computer.exec(`#!/bin/sh\nrm -f ${stamp}.bin`);
        } finally {
            await done(computer);
        }
    });
}
