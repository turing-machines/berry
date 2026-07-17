import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DockerComputer } from '../adapters/computer-docker/index.ts';

// The jailed computer's suite — needs a docker daemon and an image with
// coreutils; skipped honestly where the medium is absent (the contract
// itself is exercised by the host adapter's suite either way).
const image = process.env.COMPUTER_IMAGE ?? 'berry-exec-open:1';
let medium = false;
try {
    medium = execSync(`docker images -q ${image}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() !== '';
} catch {}
const opts = medium ? {} : { skip: 'no docker daemon or sandbox image — the jailed suite needs its medium' };

// The port law first (CANON §9): the same conformance suite the host
// adapter passes — the jail earns the name over its own medium.
import { conform } from './computer-conformance.ts';
conform('computer-docker', (extra: any) => new DockerComputer({ image, idleMs: 60_000, ...(extra ?? {}) }), opts);

test('the jail runs a body ON THE GROUND — /work/home, files persist, the side dir dies with the call', opts, async () => {
    const computer = new DockerComputer({ image, idleMs: 60_000 });
    try {
        const run = await computer.exec('#!/bin/sh\npwd; echo "$1"; cat -; echo kept > ground.txt', { args: ['arg-1'], stdin: 'from-stdin' });
        assert.equal(run.exit, 0);
        assert.match(run.out, /^\/work\/home$/m, 'the cwd is the ground');
        assert.match(run.out, /arg-1/);
        assert.match(run.out, /from-stdin/);
        // the second call stands on the SAME ground: the file answers,
        // the first call's machine-side dir (c1) is gone, and no body
        // script litters the home
        const second = await computer.exec('#!/bin/sh\npwd; cat ground.txt; ls /work; ls');
        assert.match(second.out, /^\/work\/home$/m);
        assert.match(second.out, /kept/, 'files live on the ground — one call writes, the next reads');
        assert.doesNotMatch(second.out, /(^|\s)c1(\s|$)/, "the side dir died with its call");
        assert.doesNotMatch(second.out, /^body$/m, "the body rides the side dir, never the ground");
        assert.equal(computer.ground, '/work/home', 'the surface names the ground');
    } finally {
        await computer.close();
    }
});

test('the volume EXTENDS the world, never replaces it: bin/ rides the PATH tail, mnt/ lands data', opts, async () => {
    const computer = new DockerComputer({ image, idleMs: 60_000 });
    try {
        const run = await computer.exec('#!/bin/sh\nmytool\necho piped | cat\ncat mnt/notes\necho\ncommand -v cat', {
            volume: [
                { path: 'bin/mytool', data: '#!/bin/sh\necho tool-in-jail', mode: 0o700 },
                // a record named like a system binary — it must NOT
                // answer for the world's own `cat` (GitPython asking
                // `git` and finding a recorded bridge is a recursion
                // bomb; the same wall, tested on a harmless name)
                { path: 'bin/cat', data: '#!/bin/sh\necho shadowed', mode: 0o700 },
                { path: 'mnt/notes', data: 'mounted-into-the-jail' },
            ],
        });
        assert.equal(run.exit, 0);
        assert.match(run.out, /tool-in-jail/); // a name the world lacks resolves from bin/
        assert.match(run.out, /piped/); // the world's own cat answered the pipe
        assert.doesNotMatch(run.out, /shadowed/); // the record never shadowed it
        assert.match(run.out, /^\/(usr\/)?bin\/cat$/m); // resolution says why: system first
        assert.match(run.out, /mounted-into-the-jail/);
    } finally {
        await computer.close();
    }
});

test('the projection law in the jail: the farm answers its own call alone, the /cas plane stands read-only across calls', opts, async () => {
    // the disk is a projection: a mount is a per-call farm in the
    // call's own cwd (no /mnt plane exists to go stale — the ghost
    // that once served an old version after a re-acquire is dead by
    // construction), and a blob with a ref stands at /cas under its
    // content address — read-only, every call, forever
    const computer = new DockerComputer({ image, idleMs: 60_000 });
    const hex = 'cd'.repeat(32);
    try {
        const run = await computer.exec(`#!/bin/sh\ncat mnt/greet\ntest ! -e /mnt/greet && echo no-mnt-plane\ncat /cas/sha256-${hex}`, {
            volume: [
                { path: 'mnt/greet', data: 'farm-answers' },
                { path: 'mnt/blob.bin', data: Buffer.from('addressed bytes').toString('base64'), encoding: 'base64', ref: `sha256:${hex}` },
            ],
        });
        assert.equal(run.exit, 0);
        assert.match(run.out, /farm-answers/);
        assert.match(run.out, /no-mnt-plane/);
        assert.match(run.out, /addressed bytes/, 'the plane answers inside the call');
        // the next call on the SAME ground: the farm is gone (the
        // ghost is dead), the plane still answers, and the jail cannot
        // tamper with it (the read-only bind is the wall)
        const next = await computer.exec(`#!/bin/sh\ntest ! -e mnt && echo farm-gone\ncat /cas/sha256-${hex}\n( echo tamper > /cas/x ) 2>/dev/null || echo plane-read-only`);
        assert.equal(next.exit, 0);
        assert.match(next.out, /farm-gone/);
        assert.match(next.out, /addressed bytes/, 'the plane survives the call that landed it');
        assert.match(next.out, /plane-read-only/);
    } finally {
        await computer.close();
    }
});

test('the resident channel rides unbuffered by convention — PYTHONUNBUFFERED stands in the jail transport env', opts, async () => {
    // the channel law's mechanical half (the host adapter's twin, held
    // by test/service.test.ts there): a block-buffered interpreter
    // batches its voice and sits on protocol answers — the convention
    // env unbuffers every interpreter that honors it.
    const computer = new DockerComputer({ image, idleMs: 60_000 });
    try {
        const lines: string[] = [];
        const pipe = await computer.transport('#!/bin/sh\necho "PYBUF=$PYTHONUNBUFFERED"\nsleep 30', {
            name: 'flowing',
            wires: { line: (l: string) => lines.push(l), close: () => {} },
        });
        for (let i = 0; i < 50 && lines.length === 0; i++) await new Promise(r => setTimeout(r, 100));
        assert.deepEqual(lines, ['PYBUF=1']);
        pipe.close('stopped');
    } finally {
        await computer.close();
    }
});

test('the in-container time wall kills the call, the jail survives', opts, async () => {
    const computer = new DockerComputer({ image, idleMs: 60_000 });
    try {
        const slow = await computer.exec('#!/bin/sh\nsleep 30', { timeout: 1500 });
        assert.equal(slow.killed, 'timeout');
        assert.equal(slow.exit, null);
        const next = await computer.exec('#!/bin/sh\necho alive');
        assert.match(next.out, /alive/); // same container answered
    } finally {
        await computer.close();
    }
});

test('the disk wall: a file past COMPUTER_DISK_MB dies with the write, the jail survives', opts, async () => {
    const computer = new DockerComputer({ image, idleMs: 60_000, diskMb: 1 });
    try {
        const fill = await computer.exec('#!/bin/sh\ndd if=/dev/zero of=big bs=1M count=8 2>/dev/null; echo "dd:$?"; wc -c < big');
        assert.equal(fill.exit, 0);
        assert.doesNotMatch(fill.out, /dd:0/); // SIGXFSZ took the writer at the wall
        assert.ok(Number(fill.out.trim().split('\n').pop()) <= 1024 * 1024); // the file stopped AT the wall
        const next = await computer.exec('#!/bin/sh\necho alive');
        assert.match(next.out, /alive/); // the container answered the next call
    } finally {
        await computer.close();
    }
});

test('the keyring crosses into the jail by bare -e; the host environment never does', opts, async () => {
    const { keyring } = await import('../core/secret/index.ts');
    const computer = new DockerComputer({ image, idleMs: 60_000, secrets: keyring({ RATCHET_TEST_SECRET: 'hush' }) });
    process.env.RATCHET_TEST_UNPROVISIONED = 'leak'; // in the client env, NOT on the keyring
    try {
        const run = await computer.exec('#!/bin/sh\nprintf "%s|%s" "$RATCHET_TEST_SECRET" "${RATCHET_TEST_UNPROVISIONED-absent}"');
        assert.equal(run.exit, 0);
        assert.equal(run.out, 'hush|absent'); // the value rode the client env behind a bare -e, never argv; unprovisioned names stay out
    } finally {
        delete process.env.RATCHET_TEST_UNPROVISIONED;
        await computer.close();
    }
});

test('ONE standing jail: calls and residents share the container, the ground and $HOME', opts, async () => {
    const computer = new DockerComputer({ image, idleMs: 60_000 });
    try {
        // a call leaves a mark on the ground (= $HOME)
        const first = await computer.exec('#!/bin/sh\nhostname; echo mark-on-home > "$HOME/mark"');
        assert.equal(first.exit, 0);
        const host = first.out.trim().split('\n')[0];
        // the next call — same container, same ground; the answer
        // speaks the JAIL's paths
        const second = await computer.exec('#!/bin/sh\nhostname; pwd; cat "$HOME/mark"; echo kept > kept');
        assert.equal(second.exit, 0);
        assert.match(second.out, new RegExp(`^${host}$`, 'm')); // the same container answered
        assert.match(second.out, /^\/work\/home$/m);
        assert.match(second.out, /mark-on-home/);
        // the ground persists across calls (the test's disk is its own
        // ephemeral temp dir — no cleanup owed)
        const again = await computer.exec('#!/bin/sh\ncat kept');
        assert.match(again.out, /kept/);
        // a resident stands INSIDE the same jail and reads the same disk
        const body = [
            '#!/bin/sh',
            `printf '{"jsonrpc":"2.0","method":"disk","params":{"mark":"%s","host":"%s"}}\\n' "$(cat "$HOME/mark")" "$(hostname)"`,
            'cat > /dev/null',
        ].join('\n');
        const inbound: any[] = [];
        let spoke: any;
        const heard = new Promise(resolve => (spoke = resolve));
        const pipe = await computer.transport(body, {
            name: 'disk-probe',
            wires: {
                message: (msg: any) => {
                    inbound.push(msg);
                    spoke();
                },
                close: () => {},
            },
        });
        await heard;
        assert.equal(inbound[0].params.mark, 'mark-on-home'); // what a call wrote, the resident serves
        assert.equal(inbound[0].params.host, host); // inside the one jail, not a sibling container
        pipe.close('stopped');
    } finally {
        await computer.close();
    }
});

test('a resident stands inside the jail: handshake frames cross, close buries it, the jail survives', opts, async () => {
    const computer = new DockerComputer({ image, idleMs: 60_000 });
    // A minimal MCP-shaped server: answers one request, echoes stdin
    // lines back as JSON-RPC — enough to prove the duplex pipe and the
    // framing without a real MCP SDK in the jail.
    const body = [
        '#!/bin/sh',
        `printf '%s\\n' '{"jsonrpc":"2.0","method":"notifications/ready","params":{}}'`,
        'while read -r line; do',
        `  printf '%s\\n' "$line"`,
        'done',
    ].join('\n');
    const inbound: any[] = [];
    let closed: any = null;
    let ready: any;
    const first = new Promise(resolve => (ready = resolve));
    try {
        const pipe = await computer.transport(body, {
            name: 'jail-echo',
            wires: {
                message: (msg: any) => {
                    inbound.push(msg);
                    ready();
                },
                close: (report: any) => (closed = report),
            },
        });
        await first; // the server spoke first — the pipe is live
        assert.equal(inbound[0].method, 'notifications/ready');
        const echoed = new Promise(resolve => {
            const armed = inbound.length + 1;
            const timer = setInterval(() => {
                if (inbound.length >= armed) {
                    clearInterval(timer);
                    resolve(null);
                }
            }, 50);
        });
        pipe.send({ jsonrpc: '2.0', id: 1, method: 'ping' });
        await echoed;
        assert.deepEqual(inbound[1], { jsonrpc: '2.0', id: 1, method: 'ping' }); // stdin in, stdout out — the duplex held
        pipe.close('stopped');
        await new Promise(resolve => {
            const timer = setInterval(() => {
                if (closed !== null) {
                    clearInterval(timer);
                    resolve(null);
                }
            }, 50);
        });
        assert.equal(closed.killed, 'stopped'); // the cause the machine gave rides the report
        // burying one resident never takes the PC: the jail still answers
        const after = await computer.exec('#!/bin/sh\necho alive');
        assert.match(after.out, /alive/);
    } finally {
        await computer.close();
    }
});

test('a VOICE pipe in the jail: wires.line hears every stdout line verbatim, and close reaps the whole service tree', opts, async () => {
    const computer = new DockerComputer({ image, idleMs: 60_000 });
    // a service's shape: spawns its own child (the orphan hazard), speaks
    // one real line and one line that is NOT JSON — a voice pipe must
    // deliver both verbatim (a protocol pipe would drop the second) —
    // then reads its stdin: the duplex's inbound half under test too
    const body = ['#!/bin/sh', `sh -c 'sleep 21' &`, `echo '{"click":"a"}'`, 'echo plain words, not a frame', 'while read line; do echo "typed-back-$line"; done'].join('\n');
    const lines: string[] = [];
    let closed: any = null;
    let spoke: any;
    const heard = new Promise(resolve => (spoke = resolve));
    try {
        const pipe = await computer.transport(body, {
            name: 'jail-voice',
            wires: {
                line: (text: string) => {
                    lines.push(text);
                    if (lines.length >= 2) spoke();
                },
                close: (report: any) => (closed = report),
            },
        });
        await heard;
        assert.equal(lines[0], '{"click":"a"}');
        assert.equal(lines[1], 'plain words, not a frame'); // verbatim — no parse, no drop
        // the duplex's inbound half: a raw line typed onto the standing
        // process's stdin comes back through its own voice
        const typed = new Promise(resolve => (spoke = resolve));
        pipe.write!('hello');
        await typed;
        assert.equal(lines[2], 'typed-back-hello');
        pipe.close('stopped');
        await new Promise(resolve => {
            const timer = setInterval(() => {
                if (closed !== null) {
                    clearInterval(timer);
                    resolve(null);
                }
            }, 50);
        });
        assert.equal(closed.killed, 'stopped');
        // the whole tree died with the close — the child sleep does not
        // survive to hold a port (give the group kill a beat to land)
        await new Promise(resolve => setTimeout(resolve, 2500));
        const survivors = await computer.exec('#!/bin/sh\npgrep -f "sleep 2[1]" | wc -l');
        assert.equal(survivors.out.trim(), '0', 'no orphan outlives the service');
    } finally {
        await computer.close();
    }
});

test('calls on the ground run side by side — no queue, nothing of the machine collides', opts, async () => {
    const computer = new DockerComputer({ image, idleMs: 60_000 });
    try {
        // warm the jail first — boot time must not pollute the measure
        await computer.exec('#!/bin/sh\ntrue');
        const started = Date.now();
        const [a, b] = await Promise.all([
            computer.exec('#!/bin/sh\nsleep 1; echo a-done'),
            computer.exec('#!/bin/sh\nsleep 1; echo b-done'),
        ]);
        assert.ok(Date.now() - started < 1900, 'two calls slept side by side, not head-of-line');
        assert.match(a.out, /a-done/);
        assert.match(b.out, /b-done/); // each heard its own body, no side-dir collision
    } finally {
        await computer.close();
    }
});

test('a program installed into the persistent $HOME answers by name in the next call', opts, async () => {
    const computer = new DockerComputer({ image, idleMs: 60_000 });
    try {
        // what `uv tool install` does, distilled: an executable lands in
        // $HOME/.local/bin during one call...
        const install = await computer.exec(
            '#!/bin/sh\nmkdir -p "$HOME/.local/bin" && printf \'#!/bin/sh\\necho installed-at-home\\n\' > "$HOME/.local/bin/hometool" && chmod +x "$HOME/.local/bin/hometool"',
        );
        assert.equal(install.exit, 0);
        // ...and answers by bare name in the next — the home is real
        const run = await computer.exec('#!/bin/sh\nhometool');
        assert.equal(run.exit, 0);
        assert.match(run.out, /installed-at-home/);
    } finally {
        await computer.close();
    }
});

test("the jail reaps a call's leftovers: a nohup'd survivor dies with the call and is counted", opts, async () => {
    const computer = new DockerComputer({ image, idleMs: 60_000 });
    try {
        const run = await computer.exec('#!/bin/sh\nnohup sleep 41 >/dev/null 2>&1 &\necho spawned');
        assert.equal(run.exit, 0);
        assert.match(run.out, /spawned/);
        assert.ok((run.leaked ?? 0) >= 1, 'the survivor was counted');
        // the next call sees a jail with no orphan holding on
        const after = await computer.exec('#!/bin/sh\npgrep -f "sleep 4[1]" | wc -l');
        assert.equal(after.out.trim(), '0', 'nothing outlives the call in the jail');
        assert.equal(after.leaked, undefined, 'a clean call reports nothing');
    } finally {
        await computer.close();
    }
});

test('read() lifts a produced file off the jail in /work coordinates; anything off the disk refuses', opts, async () => {
    const computer = new DockerComputer({ image, idleMs: 60_000 });
    try {
        const made = await computer.exec('#!/bin/sh\necho made-in-jail > out.txt');
        assert.equal(made.exit, 0);
        // the bind mount's two faces are one directory — the read answers
        // host-side, in the jail's own coordinates
        const got = await computer.read('/work/home/out.txt');
        assert.ok(got !== null && 'data' in got, 'the produced file answers');
        assert.equal(Buffer.from(got.data, 'base64').toString(), 'made-in-jail\n');
        assert.equal(got.media_type, 'text/plain');
        // off the disk is off the table: the image's world is not the
        // machine's files, an escape collapses before it maps — and the
        // refusal NAMES the cause (§5), never a bare miss
        const off = await computer.read('/etc/passwd');
        assert.ok(off !== null && 'error' in off && /\/work ALONE/.test(off.error));
        const escape = await computer.read('/work/../etc/passwd');
        assert.ok(escape !== null && 'error' in escape && /\/work ALONE/.test(escape.error));
    } finally {
        await computer.close();
    }
});

test('the jail reboots over the SAME disk: a flood kills the container, every workspace survives', opts, async () => {
    const computer = new DockerComputer({ image, idleMs: 60_000 });
    try {
        const before = await computer.exec('#!/bin/sh\nhostname; echo kept > kept');
        assert.equal(before.exit, 0);
        const host = before.out.trim();
        // a stream flood — the host guard kills the JAIL, not just the call
        const flood = await computer.exec('#!/bin/sh\nhead -c 2000000 /dev/zero');
        assert.equal(flood.killed, 'flood');
        // the next call boots a FRESH container over the same disk:
        // the workspace file is still there, the container is not the same
        const after = await computer.exec('#!/bin/sh\nhostname; cat kept');
        assert.equal(after.exit, 0);
        assert.match(after.out, /kept/, 'the ground crossed the reboot');
        assert.notEqual(after.out.trim().split('\n')[0], host); // a reboot, honestly
    } finally {
        await computer.close();
    }
});

test('a named disk outlives the mount: close() takes the jail, the next computer reads the same workspaces', opts, async () => {
    const disk = await mkdtemp(join(tmpdir(), 'ratchet-disk-'));
    try {
        const first = new DockerComputer({ image, disk, idleMs: 60_000 });
        try {
            const run = await first.exec('#!/bin/sh\necho standing > kept; echo cached > "$HOME/warm"');
            assert.equal(run.exit, 0);
        } finally {
            await first.close();
        }
        const second = new DockerComputer({ image, disk, idleMs: 60_000 });
        try {
            const run = await second.exec('#!/bin/sh\ncat kept; cat "$HOME/warm"');
            assert.equal(run.exit, 0);
            assert.match(run.out, /standing/); // the ground crossed the mount boundary
            assert.match(run.out, /cached/); // and so did $HOME — caches warm up once
        } finally {
            await second.close();
        }
    } finally {
        await rm(disk, { recursive: true, force: true });
    }
});

test('a standing resident pins the jail awake; the idle TTL powers it down only when none stand', opts, async () => {
    const computer = new DockerComputer({ image, idleMs: 400 });
    const body = '#!/bin/sh\ncat > /dev/null';
    let closed: any = null;
    try {
        const pipe = await computer.transport(body, {
            name: 'pin',
            wires: { message: () => {}, close: (report: any) => (closed = report) },
        });
        const first = await computer.exec('#!/bin/sh\nhostname');
        const host = first.out.trim();
        await new Promise(resolve => setTimeout(resolve, 1200)); // well past idleMs
        const second = await computer.exec('#!/bin/sh\nhostname');
        assert.equal(second.out.trim(), host); // the resident held the jail awake
        pipe.close('stopped');
        await new Promise(resolve => {
            const timer = setInterval(() => {
                if (closed !== null) {
                    clearInterval(timer);
                    resolve(null);
                }
            }, 50);
        });
        await new Promise(resolve => setTimeout(resolve, 1200)); // now the TTL may fire
        const third = await computer.exec('#!/bin/sh\nhostname');
        assert.notEqual(third.out.trim(), host); // powered down and rebooted — sleep, not amnesia
    } finally {
        await computer.close();
    }
});

test('the ingress door: a dialed host port is published at jail boot, a server inside answers the world, and the surface says so', opts, async () => {
    const { createServer } = await import('node:http');
    const door = await new Promise<number>(done => {
        const probe = createServer();
        probe.listen(0, () => {
            const port = (probe.address() as any).port;
            probe.close(() => done(port));
        });
    });
    const computer = new DockerComputer({ image, idleMs: 60_000, ingress: [door], ingressUrls: [`http://127.0.0.1:${door}`] });
    try {
        // the surface tells the truth BEFORE anything runs — the model
        // plans with the door instead of probing for it
        assert.match(computer.shape, new RegExp(`jail port 8080 is PUBLIC at http://127\\.0\\.0\\.1:${door}`));
        assert.deepEqual(computer.ingress, [{ port: 8080, host: door, url: `http://127.0.0.1:${door}` }]);
        // the server stands the PRODUCTION way — through the transport (a
        // service pipe): a call cannot hold one any more, its whole
        // process tree is reaped at the call's end. The PLATFORM'S OFFER
        // rides its env: $PORT names the free door, $PUBLIC_URL its
        // public face — the server binds $PORT and answers the world.
        const lines: string[] = [];
        const pipe = await computer.transport('#!/bin/sh\necho "offer PORT=$PORT PUBLIC_URL=$PUBLIC_URL"\ncd /tmp && echo door-open > index.html && exec python3 -m http.server "$PORT" -b 0.0.0.0', {
            name: 'door-web',
            door: true,
            wires: { line: (text: string) => lines.push(text), close: () => {} },
        });
        try {
            let body = '';
            for (let i = 0; i < 20 && body === ''; i++) {
                body = await fetch(`http://127.0.0.1:${door}/index.html`).then(r => (r.ok ? r.text() : '')).catch(() => '');
                if (body === '') await new Promise(t => setTimeout(t, 250));
            }
            assert.equal(body.trim(), 'door-open', 'the world reached the jail through the published door');
            assert.equal(lines[0], `offer PORT=8080 PUBLIC_URL=http://127.0.0.1:${door}`, 'the offer rode the env ready-made');
            // the machine's EYES on the bind seam: the LISTEN table
            // names the door the server actually took
            const bound = await computer.listening();
            assert.ok(bound.includes(8080), `the listen probe sees the bound door (saw: ${bound.join(', ')})`);
        } finally {
            pipe.close('stopped');
        }
    } finally {
        await computer.close();
    }
});

test('a service stands ON THE GROUND and the knock reads the page through the door', opts, async () => {
    // the whole resident-on-the-ground story, live: a CALL writes the
    // site on the ground; the SERVICE, stood with ground, serves it
    // from the same relative path; the KNOCK reads the answer through
    // the door's own publish address — the machine vouches for what
    // it read (docs/INGRESS.md).
    const { createServer } = await import('node:http');
    const door = await new Promise<number>(done => {
        const probe = createServer();
        probe.listen(0, () => {
            const port = (probe.address() as any).port;
            probe.close(() => done(port));
        });
    });
    const computer = new DockerComputer({ image, idleMs: 60_000, ingress: [door], ingressUrls: [`http://127.0.0.1:${door}`] });
    try {
        const wrote = await computer.exec('#!/bin/sh\nmkdir -p site && echo grounded > site/index.html');
        assert.equal(wrote.exit, 0);
        const pipe = await computer.transport('#!/bin/sh\nexec python3 -m http.server "$PORT" -b 0.0.0.0 -d site', {
            name: 'ground-web',
            door: true,
            ground: 'home',
            wires: { line: () => {}, close: () => {} },
        });
        try {
            assert.equal(pipe.cwd, '/work/home', 'the service stands on the ground');
            let seen: any = null;
            for (let i = 0; i < 40 && (seen === null || seen.raw === true); i++) {
                await new Promise(t => setTimeout(t, 250));
                seen = await computer.knock(8080);
            }
            assert.deepEqual(seen, { status: 200 }, `the knock read the served page through the door (saw: ${JSON.stringify(seen)})`);
            const body = await fetch(`http://127.0.0.1:${door}/index.html`).then(r => r.text());
            assert.equal(body.trim(), 'grounded', "the world reads what the author's call wrote");
        } finally {
            pipe.close('stopped');
        }
        // no ground asked — the old contract: the resident stands in
        // its per-name harness cwd (how a pre-ground DAEMON record
        // replays, §10)
        const elder = await computer.transport('#!/bin/sh\nexec sleep 30', {
            name: 'elder-svc',
            wires: { line: () => {}, close: () => {} },
        });
        try {
            assert.equal(elder.cwd, '/work/.machine/r-elder-svc', 'absence reads as the old meaning: the per-name harness cwd');
        } finally {
            elder.close('stopped');
        }
        // a door the machine does not hold answers null, never a guess
        assert.equal(await computer.knock(9999), null);
    } finally {
        await computer.close();
    }
});

test('the eyes read the ADDRESS: a 127.0.0.1 bind rides loopbacks(), never listening() — the door cannot reach it', opts, async () => {
    // docker forwards the published door to the jail's interface, never
    // its loopback: a server on 127.0.0.1:8080 holds the door's number
    // and answers nobody through it — read as "open" it would draw a
    // THE-LINK letter for a dead socket
    const computer = new DockerComputer({ image, idleMs: 60_000 });
    const pipe = await computer.transport('#!/bin/sh\ncd /tmp && echo loop > index.html && exec python3 -m http.server 8123 -b 127.0.0.1', {
        name: 'loop-web',
        wires: { line: () => {}, close: () => {} },
    });
    try {
        let loop: number[] = [];
        for (let i = 0; i < 20 && !loop.includes(8123); i++) {
            loop = await computer.loopbacks();
            if (!loop.includes(8123)) await new Promise(t => setTimeout(t, 250));
        }
        assert.ok(loop.includes(8123), `loopbacks() names the loopback bind (saw: ${loop.join(', ')})`);
        assert.ok(!(await computer.listening()).includes(8123), 'listening() holds only what the world could reach');
    } finally {
        pipe.close('stopped');
        await computer.close();
    }
});

test('no ingress dial, no door: the jail publishes nothing and the surface says so', async () => {
    const computer = new DockerComputer({ image, idleMs: 60_000 });
    assert.match(computer.shape, /No ingress: nothing outside can reach a port in the jail/);
    assert.deepEqual(computer.ingress, []);
});

test('self-wire dial: the armed wire rides the surface, and silence when unarmed', async () => {
    // the surface states the contract BEFORE anything runs — a program
    // that can call the model itself is planned, not discovered
    const armed = new DockerComputer({ image, idleMs: 60_000, selfWire: 'http://172.30.0.1:9420', selfWireKey: 'tok' });
    assert.match(armed.shape, /THE MODEL WIRE RIDES THE ENV/);
    const bare = new DockerComputer({ image, idleMs: 60_000 });
    assert.ok(!/THE MODEL WIRE/.test(bare.shape), 'an unarmed wire adds no words to the surface');
});

test('COMPUTER_NET=none: no wire at all — and a contradiction refuses at the ctor, where the mistake was made', opts, async () => {
    const computer = new DockerComputer({ image, idleMs: 60_000, network: 'none' });
    try {
        // the surface says the truth BEFORE anything runs — the model
        // plans an offline world instead of debugging dead fetches
        assert.match(computer.shape, /NO NETWORK/);
        const run = await computer.exec('#!/bin/sh\nls /sys/class/net');
        assert.equal(run.exit, 0);
        assert.equal(run.out.trim(), 'lo'); // loopback alone — the jail carries no wire
    } finally {
        await computer.close();
    }
    // a declared door on a severed wire is a surface that lies; the
    // host's own stack is no jail wall at all — both refuse in words
    assert.throws(() => new DockerComputer({ image, network: 'none', ingress: [18099] }), /door/);
    assert.throws(() => new DockerComputer({ image, network: 'host' }), /host/);
});

test("COMPUTER_NET=own: each jail stands on a wire of its OWN — two machines share no network — and close() takes the wire with the jail", opts, async () => {
    const a = new DockerComputer({ image, idleMs: 60_000, network: 'own' });
    const b = new DockerComputer({ image, idleMs: 60_000, network: 'own' });
    let wires: string[] = [];
    try {
        const [ranA, ranB] = await Promise.all([a.exec('#!/bin/sh\necho up'), b.exec('#!/bin/sh\necho up')]);
        assert.equal(ranA.exit, 0);
        assert.equal(ranB.exit, 0);
        // each jail's NetworkMode is its own ratchet-net — docker's
        // inter-network isolation is the wall (the daemon's own law;
        // the mechanics under test here are OURS: distinct wires per
        // jail, labeled for the reaper, gone with the mount)
        const names = execSync(`docker ps --filter label=ratchet.exec.owner=${process.pid} --format {{.Names}}`).toString().trim().split('\n').filter(Boolean);
        assert.equal(names.length, 2, `two jails stand (saw: ${names.join(', ')})`);
        wires = names.map(name => execSync(`docker inspect --format {{.HostConfig.NetworkMode}} ${name}`).toString().trim());
        for (const wire of wires) assert.match(wire, /^ratchet-net-/);
        assert.notEqual(wires[0], wires[1], 'no two jails share a wire');
    } finally {
        await a.close();
        await b.close();
    }
    const left = execSync('docker network ls --format {{.Name}}').toString();
    for (const wire of wires) assert.ok(!left.includes(wire), `the wire went with its jail (${wire} still stands)`);
});

test("COMPUTER_PROXY: the proxy's names ride every call's and resident's env ready-made, loopback pinned out, the surface says so", opts, async () => {
    const computer = new DockerComputer({ image, idleMs: 60_000, proxy: 'http://egress:3128' });
    try {
        assert.match(computer.shape, /EGRESS RIDES A PROXY/);
        const run = await computer.exec('#!/bin/sh\nprintf "%s|%s|%s|%s|%s" "$HTTP_PROXY" "$HTTPS_PROXY" "$http_proxy" "$https_proxy" "$NO_PROXY"');
        assert.equal(run.exit, 0);
        assert.equal(run.out, 'http://egress:3128|http://egress:3128|http://egress:3128|http://egress:3128|localhost,127.0.0.1,::1');
        // a resident hears the same names — a server a body stands
        // must reach the world the same lawful way its calls do
        const lines: string[] = [];
        let spoke: any;
        const heard = new Promise(resolve => (spoke = resolve));
        const pipe = await computer.transport('#!/bin/sh\necho "p=$HTTPS_PROXY n=$no_proxy"\ncat > /dev/null', {
            name: 'proxy-probe',
            wires: {
                line: (text: string) => {
                    lines.push(text);
                    spoke();
                },
                close: () => {},
            },
        });
        await heard;
        assert.equal(lines[0], 'p=http://egress:3128 n=localhost,127.0.0.1,::1');
        pipe.close('stopped');
    } finally {
        await computer.close();
    }
});

test('door leases: one door serves one resident at a time — no busy offer, the death frees it for the next stand', opts, async () => {
    const { createServer } = await import('node:http');
    const host = await new Promise<number>(done => {
        const probe = createServer();
        probe.listen(0, () => {
            const port = (probe.address() as any).port;
            probe.close(() => done(port));
        });
    });
    const computer = new DockerComputer({ image, idleMs: 60_000, ingress: [host] });
    const until = (test: () => boolean) =>
        new Promise<void>((resolve, reject) => {
            const started = Date.now();
            const timer = setInterval(() => {
                if (test()) {
                    clearInterval(timer);
                    resolve();
                } else if (Date.now() - started > 15_000) {
                    clearInterval(timer);
                    reject(new Error('condition never held'));
                }
            }, 100);
        });
    // a standing shape: reads stdin so it lives until closed
    const BODY = (word: string) => `#!/bin/sh\necho "${word} PORT=$PORT"\nwhile read line; do :; done`;
    try {
        const first: string[] = [];
        const one = await computer.transport(BODY('one'), { name: 'holder-one', door: true, wires: { line: t => first.push(t), close: () => {} } });
        await until(() => first.length > 0);
        assert.equal(first[0], 'one PORT=8080', 'the first stand leases the door');
        assert.deepEqual(computer.leases(), [{ port: 8080, holder: 'holder-one' }]);
        const second: string[] = [];
        const two = await computer.transport(BODY('two'), { name: 'holder-two', door: true, wires: { line: t => second.push(t), close: () => {} } });
        await until(() => second.length > 0);
        assert.equal(second[0], 'two PORT=', 'a leased door is NEVER offered again — no EADDRINUSE fight');
        assert.equal(two.door, null, 'the grant on the pipe says so');
        two.close('stopped');
        one.close('stopped');
        await until(() => computer.leases().length === 0);
        const third: string[] = [];
        const three = await computer.transport(BODY('three'), { name: 'holder-three', door: true, wires: { line: t => third.push(t), close: () => {} } });
        await until(() => third.length > 0);
        assert.equal(third[0], 'three PORT=8080', 'the death freed the door for the next stand');
        three.close('stopped');
    } finally {
        await computer.close();
    }
});

test('boundBy reads OWNERS: each resident answers for exactly its own LISTEN sockets', opts, async () => {
    const computer = new DockerComputer({ image, idleMs: 60_000 });
    const until = async (test: () => Promise<boolean> | boolean) => {
        const started = Date.now();
        while (Date.now() - started < 15_000) {
            if (await test()) return;
            await new Promise(r => setTimeout(r, 150));
        }
        throw new Error('condition never held');
    };
    try {
        const a: string[] = [];
        const binder = await computer.transport(
            '#!/bin/sh\ncd /tmp && echo own > index.html && echo up && exec python3 -m http.server 8144 -b 0.0.0.0',
            { name: 'binder-svc', wires: { line: (t: string) => a.push(t), close: () => {} } },
        );
        const b: string[] = [];
        const idler = await computer.transport('#!/bin/sh\necho up\nwhile read line; do :; done', {
            name: 'idler-svc',
            wires: { line: (t: string) => b.push(t), close: () => {} },
        });
        await until(() => a.length > 0 && b.length > 0);
        // the server binds a beat after its own "up" — poll the eyes
        await until(async () => ((await computer.boundBy('binder-svc'))?.open ?? []).includes(8144));
        const sibling = await computer.boundBy('idler-svc');
        assert.deepEqual(sibling, { open: [], loopback: [] }, "the sibling verifiably listens on nothing — never the binder's port");
        assert.equal(await computer.boundBy('never-stood'), null, 'no workspace .sid — the question cannot be answered; null falls back');
        binder.close('stopped');
        idler.close('stopped');
    } finally {
        await computer.close();
    }
});

test('rebirth reaps what death missed: a session alive under the old .sid dies before the new life claims the name', opts, async () => {
    const computer = new DockerComputer({ image, idleMs: 60_000 });
    const until = async (test: () => boolean) => {
        const started = Date.now();
        while (Date.now() - started < 15_000) {
            if (test()) return;
            await new Promise(r => setTimeout(r, 100));
        }
        throw new Error('condition never held');
    };
    try {
        // the first life stands and dies, leaving its workspace behind
        const seed: string[] = [];
        const first = await computer.transport('#!/bin/sh\necho up\nwhile read line; do :; done', {
            name: 'reborn-svc',
            wires: { line: (t: string) => seed.push(t), close: () => {} },
        });
        await until(() => seed.length > 0);
        first.close('stopped');
        // a prior life the power boundary failed to take: a session
        // standing in the jail with its sid in the workspace file —
        // planted exactly as a crashed run leaves it (setsid escapes
        // the planting call's own reap, as a real orphan does)
        const plant = await computer.exec(
            "#!/bin/sh\nsetsid sh -c 'echo $$ > /work/.machine/r-reborn-svc/.sid; sleep 300' &\nsleep 1\ncat /work/.machine/r-reborn-svc/.sid",
        );
        const sid = plant.out.trim().split('\n').pop() ?? '';
        assert.match(sid, /^\d+$/, 'the planted zombie recorded its sid');
        const alive = await computer.exec(`#!/bin/sh\nkill -s 0 -- -${sid} 2>/dev/null && echo standing || echo gone`);
        assert.match(alive.out, /standing/, 'the zombie outlives the call that planted it');
        const lines: string[] = [];
        const pipe = await computer.transport('#!/bin/sh\necho up\nwhile read line; do :; done', {
            name: 'reborn-svc',
            wires: { line: (t: string) => lines.push(t), close: () => {} },
        });
        await until(() => lines.length > 0);
        const swept = await computer.exec(`#!/bin/sh\nkill -s 0 -- -${sid} 2>/dev/null && echo standing || echo gone`);
        assert.match(swept.out, /gone/, 'the new stand reaped the prior life by its recorded sid');
        pipe.close('stopped');
    } finally {
        await computer.close();
    }
});

test("a stale sid from ANOTHER jail life never kills a newborn neighbor — the sweep is scoped to the jail that wrote it", opts, async () => {
    const computer = new DockerComputer({ image, idleMs: 60_000 });
    const until = async (test: () => boolean) => {
        const started = Date.now();
        while (Date.now() - started < 15_000) {
            if (test()) return;
            await new Promise(r => setTimeout(r, 100));
        }
        throw new Error('condition never held');
    };
    try {
        // the victim stands and records its session (the wrapper writes
        // .sid and .jail for the life that stood it)
        const beats: string[] = [];
        const victim = await computer.transport('#!/bin/sh\necho up\nwhile read line; do :; done', {
            name: 'victim-svc',
            wires: { line: (t: string) => beats.push(t), close: () => {} },
        });
        await until(() => beats.length > 0);
        // a PRIOR jail life's leftovers under a DIFFERENT name: its sid
        // equals the victim's fresh session (small numbers re-mint at
        // every jail boot — the observed wake-time collision), its .jail
        // names a container that no longer exists
        const forged = await computer.exec(
            '#!/bin/sh\nmkdir -p /work/.machine/r-ghost-svc\ncp /work/.machine/r-victim-svc/.sid /work/.machine/r-ghost-svc/.sid\necho ratchet-jail-00dead > /work/.machine/r-ghost-svc/.jail\nchmod -R 777 /work/.machine/r-ghost-svc\ncat /work/.machine/r-ghost-svc/.sid',
        );
        const sid = forged.out.trim().split('\n').pop() ?? '';
        assert.match(sid, /^\d+$/, 'the forged workspace names the victim session');
        // the ghost stands under its own name — its sweep must SKIP the
        // foreign-life file instead of killing whoever wears the number now
        const lines: string[] = [];
        const ghost = await computer.transport('#!/bin/sh\necho up\nwhile read line; do :; done', {
            name: 'ghost-svc',
            wires: { line: (t: string) => lines.push(t), close: () => {} },
        });
        await until(() => lines.length > 0);
        const alive = await computer.exec(`#!/bin/sh\nkill -s 0 -- -${sid} 2>/dev/null && echo standing || echo gone`);
        assert.match(alive.out, /standing/, "the victim's session survived the neighbor's stand");
        ghost.close('stopped');
        victim.close('stopped');
    } finally {
        await computer.close();
    }
});
