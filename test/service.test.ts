import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FsStore } from '../adapters/store-fs/index.ts';

// THE SERVICE — the resident's voice dialect (docs/TRANSPORT.md THE
// SERVICE): connect(name, command) stands ANY program as a standing
// process, no protocol asked of it — every line it speaks on stdout is
// sealed as a letter and lands as MAIL on the agents that wear
// "name/*", WAKING them. The world acts (a click, a served request, a
// queue event), the service speaks a line, the machine wakes; nobody
// polls a file. Under test is the agnostic mechanism end to end: the
// door, the voice, the ears, the flood wall, the death letter, the
// whole-tree reap, and the power boundary (the DAEMON record carries
// the command, so restore re-stands the service by itself). Services
// are asynchronous PROCESSES, so these tests drive the world
// EVENT-DRIVEN — the service's own voice and death are the clock.
process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

const { Machine } = await import('../machine/index.ts');
const { of } = await import('./harness.ts');
const { HostComputer } = await import('../adapters/computer-host/index.ts');
const { DAEMON } = await import('../core/store/index.ts');
const { model } = await import('../adapters/model/index.ts');
const { openEmbedder } = await import('../adapters/embed-http/index.ts');
const { connectMcp } = await import('../adapters/mcp-sdk/index.ts');
const embedder = await openEmbedder();

const scratch = async () => join(await mkdtemp(join(tmpdir(), 'ratchet-service-test-')), 'archive.jsonl');
const journalOf = (path: any) => readFileSync(path, 'utf8').trim().split('\n').map((s: string) => JSON.parse(s));
const say = (name: string, input: any) => `stub:${name} ${JSON.stringify(input)}`;
const dress = (...kit: string[]) =>
    say('record', { name: 'init', body: ['---', 'tools:', ...kit.map(entry => `  - ${entry}`), '---', 'You are the boot agent.'].join('\n') });
const contextOf = (machine: any) => JSON.stringify(machine.agents.get(machine.fg).m.read());

// Dress the boot agent first (the ears follow the kit — wear BEFORE
// the stand, or the first voice line drops), stand the service, and
// let an event predicate close the world: the service's own voice and
// death are the clock (no filler, no poll).
async function serviceRun({ name, command, port, store, policy = {}, mcp = connectMcp, wear = true, computer = new HostComputer(), close }: any) {
    const events: any[] = [];
    let dressed = !wear;
    let stood = false;
    const stand = () => machine.port.put(say('connect', { name, command, ...(port === true ? { port: true } : {}) }));
    const machine: any = new Machine({
        model,
        embedder,
        computer,
        ...(mcp !== null ? { mcp } : {}),
        ...(store ? { store } : {}),
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 8000, CONTEXT_WINDOW: 24000, PREEMPT: false, BOOT_RESIDENTS: 0, ...policy },
        on: (event: any, d: any) => {
            events.push({ event, ...d });
            if (!dressed && event === 'bind' && d.binding?.name === 'init') {
                dressed = true;
                stood = true;
                stand();
            } else if (!wear && !stood && event === 'park' && d.agent === machine.fg) {
                stood = true;
                stand();
            } else if (close(event, d, events, machine)) {
                machine.port.close();
            }
        },
    });
    await machine.restore();
    // the deadman: a close predicate that never fires must FAIL the test
    // in seconds (its asserts see a truncated context), never hang the
    // suite — the per-test timeout is the outer belt, this is the inner
    const watchdog = setTimeout(() => machine.port.close(), 8000);
    (watchdog as any).unref?.();
    await machine.run(wear ? dress(`${name}/*`) : 'hello');
    clearTimeout(watchdog);
    return { machine, events };
}

test('the voice, whole: connect(name, command) stands a service, its stdout line arrives as the wearer\'s MAIL and wakes it, stop reaps it', { timeout: 30_000 }, async () => {
    const store = await scratch();
    let stopped = false;
    // the service: speaks one line when the world acts (here: at once),
    // then stands — exactly a web server's shape, minus the socket
    const { machine, events } = await serviceRun({
        name: 'companion',
        command: `echo '{"source":"user-event","choice":"a"}'; sleep 25`,
        store: new FsStore(store),
        close: (event: any, _d: any, _events: any, driver: any) => {
            if (event === 'resident-mail' && !stopped) {
                // THE LOOP closed: the voice woke the wearer — now stop it
                stopped = true;
                driver.port.put(say('connect', { name: 'companion', stop: true }));
                return false;
            }
            return event === 'resident-exit';
        },
    });
    const context = contextOf(machine);
    // the door's answer teaches the contract at the stand
    assert.match(context, /service companion up/);
    // the voice rode as a LETTER on the letter door (the receive
    // canon): a tool_use naming the sender (via + from, machine-stamped),
    // its tool_result the line verbatim
    assert.match(context, /"meta":\{"letter":\{"via":"resident","from":"companion"\}\}/);
    assert.match(context, /user-event.*choice.*a/, 'the event rode the mail verbatim');
    assert.ok(of(events, 'resident-mail').length >= 1, 'the voice glassed as mail');
    // the stand glassed with the command as its label
    assert.ok(of(events, 'connect').some((c: any) => c.name === 'companion' && typeof c.service === 'string'), 'the stand names its command on the glass');
    // the stop reaped it: one death, by the stopping hand
    assert.equal(of(events, 'resident-exit')[0].killed, 'stopped');
    // the journal carries the stand (command included — restore's whole
    // source) and the stop's tombstone
    const records = journalOf(store).filter(r => r.kind === DAEMON && r.name === 'companion');
    assert.ok(records.some(r => !r.tombstone && typeof r.command === 'string'), 'the DAEMON record carries the command');
    assert.ok(records.some(r => r.tombstone), 'the stop tombstoned');
});

test('the stop reaps the whole service TREE — no orphan outlives the stand to hold the port', { timeout: 30_000 }, async () => {
    const { execSync } = await import('node:child_process');
    const MARK = `svc-orphan-${process.pid}`;
    let stopped = false;
    // a service that spawns its own child (sleep) — the shape that
    // orphans under a naive TERM to the shell alone
    const { events } = await serviceRun({
        name: 'nursery',
        command: `sh -c 'sleep 23' & echo started-${MARK}; wait`,
        close: (event: any, _d: any, _events: any, driver: any) => {
            if (event === 'resident-mail' && !stopped) {
                stopped = true;
                driver.port.put(say('connect', { name: 'nursery', stop: true }));
                return false;
            }
            return event === 'resident-exit';
        },
    });
    assert.ok(of(events, 'resident-exit').length >= 1, 'the service died by the stop');
    // give TERM a beat, then look for survivors of the service tree
    await new Promise(resolve => setTimeout(resolve, 500));
    const survivors = (() => {
        try {
            // the bracket keeps pgrep from matching its own wrapper shell
            return execSync(`pgrep -f "sleep 2[3]" | wc -l`, { encoding: 'utf8' }).trim();
        } catch {
            return '0';
        }
    })();
    assert.equal(survivors, '0', 'the whole tree died with the stop — no orphan sleep');
});

test('a service needs NO MCP connector — the voice rides the computer port alone', { timeout: 30_000 }, async () => {
    // a machine composed WITHOUT the mcp dependency refuses MCP residents
    // (daemon.test.ts) — a service still stands: its pipe never touches
    // the protocol client
    const { machine, events } = await serviceRun({
        name: 'pinger',
        command: `echo the-wire-free-voice; sleep 25`,
        mcp: null,
        close: (event: any) => event === 'resident-mail',
    });
    assert.match(contextOf(machine), /service pinger up/);
    assert.match(contextOf(machine), /the-wire-free-voice/);
    assert.ok(of(events, 'resident-mail').length >= 1);
    machine.port.close();
});

test('the duplex: connect(name, stdin) types a line into a standing service — the reply arrives as its stdout mail', { timeout: 30_000 }, async () => {
    // the terminal made whole: reading a standing process is MAIL,
    // writing it is a typed line — a REPL is a service you type into
    let typed = false;
    const { machine, events } = await serviceRun({
        name: 'repl',
        command: `echo ready; while read line; do echo "typed-back-$line"; done`,
        close: (event: any, _d: any, _events: any, driver: any) => {
            if (event === 'resident-mail' && !typed) {
                // the startup line landed — now type into the stand
                typed = true;
                driver.port.put(say('connect', { name: 'repl', stdin: 'ping-42' }));
                return false;
            }
            return typed && event === 'resident-mail';
        },
    });
    const context = contextOf(machine);
    assert.match(context, /typed into repl's stdin: 7 bytes/, "the door's answer says the typing");
    assert.match(context, /typed-back-ping-42/, 'the reply rode the voice back as mail');
    assert.ok(of(events, 'resident-stdin').length >= 1, 'the typing glassed');
    machine.port.close();
});

test('the stdin lane adjudicates: nothing standing is a miss, an MCP resident refuses (the protocol wire), a mute pipe refuses', async () => {
    const { Residents } = await import('../machine/index.ts');
    const residents: any = new Residents({
        mcp: async () => ({ tools: [], capabilities: {}, close: () => {} }),
        clock: { now: () => 0 },
        policy: {},
        on: () => {},
        journal: () => {},
        store: undefined,
        // a pipe WITHOUT write — the mute shape (a transport that
        // cannot reach the standing process's stdin)
        computer: { transport: async () => ({ send: () => {}, close: () => {} }) },
        lookup: () => null,
        resolve: () => null,
        installed: () => [],
        ears: () => [],
        alive: () => null,
    } as any);
    assert.equal(residents.write('ghost', 'hi'), 'missing');
    const remote = await residents.attach('robot', { url: 'http://mcp.test/' }, 1, { journal: false });
    assert.equal(remote.stood, true);
    assert.equal(residents.write('robot', 'hi'), 'framed', "a framed wire's stdin carries the protocol the machine itself speaks — a raw line would corrupt it");
    const mute = await residents.attach('quiet', { command: 'echo hi' }, 1, { journal: false });
    assert.equal(mute.stood, true);
    assert.equal(residents.write('quiet', 'hi'), 'mute');
});

test('an unworn voice is free: lines nobody wears spool past DAEMON_MAIL — the wall meters delivered speech alone', { timeout: 30_000 }, async () => {
    const store = await scratch();
    const { events } = await serviceRun({
        name: 'soliloquy',
        command: `i=0; while [ $i -lt 20 ]; do echo tick-$i; i=$((i+1)); done; sleep 25`,
        store: new FsStore(store),
        policy: { DAEMON_MAIL: 2 },
        wear: false, // nobody wears soliloquy/* — its lines weigh only the bounded spool
        close: (event: any, d: any) => event === 'resident-unheard' && d.spooled >= 20,
    });
    assert.ok(of(events, 'resident-unheard').some((e: any) => e.spooled >= 20), 'the lines spooled far past the wall');
    assert.ok(!of(events, 'resident-exit').some((e: any) => e.killed === 'flood'), 'no kill for speech nobody pays for');
});

test('the flood wall holds over the voice: a service that out-talks DAEMON_MAIL is killed, the letter names the wall and the cure', { timeout: 30_000 }, async () => {
    const store = await scratch();
    const { machine, events } = await serviceRun({
        name: 'chatterbox',
        command: `i=0; while [ $i -lt 20 ]; do echo tick-$i; i=$((i+1)); done; sleep 25`,
        store: new FsStore(store),
        policy: { DAEMON_MAIL: 2 },
        close: (event: any) => event === 'resident-exit',
    });
    assert.equal(of(events, 'resident-exit')[0].killed, 'flood');
    const context = contextOf(machine);
    assert.match(context, /service chatterbox killed: DAEMON_MAIL \(2 lines\/hour\) flooded/);
    assert.match(context, /route chatter to stderr or a log file/);
    // the flood letter is the MACHINE's own words — never dressed as
    // outside bytes
    assert.ok(journalOf(store).some(r => r.kind === DAEMON && r.name === 'chatterbox' && r.tombstone), 'the kill tombstoned');
});

test('a service death rides in the letter: exit code and the stderr tail as evidence', { timeout: 30_000 }, async () => {
    const { machine, events } = await serviceRun({
        name: 'quitter',
        command: `echo up; echo oops-broken >&2; exit 3`,
        close: (event: any) => event === 'resident-exit',
    });
    const context = contextOf(machine);
    assert.match(context, /service quitter exited \(exit 3\)/);
    assert.match(context, /oops-broken/, 'the stderr tail rode as evidence');
    assert.equal(of(events, 'resident-exit')[0].exit, 3);
});

test('a voice line is clipped at RESIDENT_LINE — mail is context weight, and the cut is said', { timeout: 30_000 }, async () => {
    const { machine } = await serviceRun({
        name: 'roller',
        command: `printf '%09000d\\n' 7; sleep 25`,
        close: (event: any) => event === 'resident-mail',
    });
    const context = contextOf(machine);
    assert.match(context, /\[clipped: RESIDENT_LINE \(8192 chars\); full line 9000 chars\]/);
    machine.port.close();
});

test('a standing service rises again at restore — the DAEMON record carries the command through the power boundary', { timeout: 30_000 }, async () => {
    const store = await scratch();
    // Life 1: stand the service, close the world when it stands —
    // shutdown kills the process WITHOUT a tombstone: it parks.
    const first = await serviceRun({
        name: 'riser',
        command: `echo risen; sleep 25`,
        store: new FsStore(store),
        close: (event: any, d: any) => event === 'connect' && d.name === 'riser',
    });
    assert.ok(of(first.events, 'connect').some((c: any) => c.name === 'riser'));
    assert.ok(
        !journalOf(store).some(r => r.kind === DAEMON && r.name === 'riser' && r.tombstone),
        'shutdown wrote no tombstone — services park through power-off',
    );
    // Life 2 over the same archive: restore re-runs the recorded command —
    // a fresh 'connect' fires as the service rises, no world line needed.
    const events: any[] = [];
    const machine: any = new Machine({
        model,
        embedder,
        computer: new HostComputer(),
        mcp: connectMcp,
        store: new FsStore(store),
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 8000, CONTEXT_WINDOW: 24000, PREEMPT: false, BOOT_RESIDENTS: 0 },
        on: (event: any, d: any) => events.push({ event, ...d }),
    });
    await machine.restore();
    assert.ok(
        events.some(e => e.event === 'connect' && e.name === 'riser' && typeof e.service === 'string'),
        'restore stood the service up again from its DAEMON record',
    );
    // clean up: close the world so the relaunched process is killed
    machine.port.close();
    await machine.run(null);
});

test("the re-stand is SILENT: a restore's bind verdict rides the glass alone; the letter returns when the recorded promise breaks", { timeout: 30_000 }, async () => {
    // observed live: every restart and every park/wake cycle re-stood
    // the service, the bind letter rode again, the model woke and
    // spoke "the door holds, 200" into the stander's chat — a boot is
    // not an act to answer. The verdict stays on the glass and the
    // views; the letter returns exactly when the record's promise
    // breaks (the door moved — the URL the user holds changed).
    const store = await scratch();
    const doored = () => {
        let probes = 0;
        return Object.assign(new HostComputer(), {
            ingress: [{ port: 8080, host: 17001, url: 'http://m-1.m.localhost:9700' }],
            assigns: { port: 'PORT', url: 'PUBLIC_URL' },
            listening: async () => (probes++ === 0 ? [] : [8080]),
        });
    };
    // Life 1 — the FRESH stand: the author's act is answered with the letter
    const first = await serviceRun({
        name: 'quiet-site',
        command: 'sleep 25',
        computer: doored(),
        store: new FsStore(store),
        close: (event: any) => event === 'resident-bind',
    });
    assert.match(contextOf(first.machine), /service quiet-site answers a PUBLIC door/);
    const archived = readFileSync(store, 'utf8'); // the life as written — the broken-promise case below rewrites a copy
    const verdictMail = (machine: any) =>
        [...machine.agents.values()].some((agent: any) =>
            agent.mailbox.holds(
                (line: any) => line !== null && typeof line === 'object' && line.letter === true && /PUBLIC door|LOOPBACK ONLY|PRIVATE/.test(String(line.text ?? '')),
            ),
        );

    // Life 2 — the restore re-stand keeps the record: glass, no mail
    const events: any[] = [];
    const second: any = new Machine({
        model,
        embedder,
        computer: doored(),
        mcp: connectMcp,
        store: new FsStore(store),
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 8000, CONTEXT_WINDOW: 24000, PREEMPT: false, BOOT_RESIDENTS: 0 },
        on: (event: any, d: any) => events.push({ event, ...d }),
    });
    await second.restore();
    await new Promise(tick => setTimeout(tick, 1500)); // the bind watch probes on the machine's own clock
    assert.ok(of(events, 'resident-bind').some((e: any) => e.name === 'quiet-site' && e.doors.includes(8080)), 'the verdict rides the glass');
    assert.deepEqual(second.doors(), [{ name: 'quiet-site', links: ['http://m-1.m.localhost:9700'] }], 'the doors view serves the standing truth');
    assert.equal(verdictMail(second), false, 'a kept record letters nobody — no model wake at boot');
    second.port.close();
    await second.run(null);

    // Life 2' — the BROKEN promise: the record leases door 9999, the
    // server binds 8080 — the public address the user holds moved, and
    // THAT letter rides
    const movedStore = `${store}.moved`;
    writeFileSync(
        movedStore,
        archived
            .split('\n')
            .map(line => {
                if (line.trim() === '') return line;
                const record = JSON.parse(line);
                return record.kind === DAEMON && record.name === 'quiet-site' && record.tombstone !== true
                    ? JSON.stringify({ ...record, door: 9999 })
                    : line;
            })
            .join('\n'),
    );
    const granting: any = doored();
    const real = granting.transport.bind(granting);
    granting.transport = (body: any, opts: any) => real(body, opts).then((pipe: any) => Object.assign(pipe, { door: { port: 9999, url: 'http://m-9.m.localhost:9700' } }));
    const third: any = new Machine({
        model,
        embedder,
        computer: granting,
        mcp: connectMcp,
        store: new FsStore(movedStore),
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 8000, CONTEXT_WINDOW: 24000, PREEMPT: false, BOOT_RESIDENTS: 0 },
        on: () => {},
    });
    await third.restore();
    await new Promise(tick => setTimeout(tick, 1500));
    assert.equal(verdictMail(third), true, 'a broken promise IS news — the letter rides');
    third.port.close();
    await third.run(null);
});

test('a service command naming mnt/ draws the note — a mount answers only inside its own exec call', { timeout: 30_000 }, async () => {
    // observed live, twice: a tree-served server pointed its command at
    // mnt/<volume> (the exec mount's spelling) and died on ENOENT —
    // the path exists only during the exec call that mounted it. The
    // note lands at the one moment the path is written.
    const { machine } = await serviceRun({
        name: 'mounted',
        command: `node mnt/some-volume/scripts/server.cjs`,
        close: (event: any) => event === 'resident-mail' || event === 'resident-exit',
    });
    const context = contextOf(machine);
    assert.match(context, /The command references mnt\/ — a mount answers ONLY inside the exec call/);
    assert.match(context, /materialize the tree once/);
    machine.port.close();
});

test('the muted-voice note: a command that redirects stdout is told the machine hears NOTHING', { timeout: 30_000 }, async () => {
    // observed live: an event bridge stood with ">> bridge.log 2>&1" —
    // every event it emitted sat in the file while its wearer stayed
    // deaf, and the model debugged the kit, the restart order, the
    // remote API — everything but the redirect. The note lands at the
    // one moment the redirect is written; a scent, never a wall (a
    // server heard through its port mutes deliberately and legally).
    const { machine } = await serviceRun({
        name: 'gagged',
        command: `sh -c 'echo event; sleep 25' >> voice.log 2>&1`,
        close: (event: any) => event === 'connect',
    });
    const context = contextOf(machine);
    assert.match(context, /WARNING: the command REDIRECTS STDOUT/);
    assert.match(context, /the machine will hear NOTHING from this service/);
    assert.match(context, /2>>name\.log/, 'the cure names the stderr-only form');
    machine.port.close();
});

test('a stderr-only redirect draws NO muted-voice note — 2>> is the taught log form, not a mute', { timeout: 30_000 }, async () => {
    const { machine } = await serviceRun({
        name: 'logged',
        command: `sh -c 'echo event; sleep 25' 2>>err.log`,
        close: (event: any) => event === 'connect',
    });
    const context = contextOf(machine);
    assert.doesNotMatch(context, /REDIRECTS STDOUT/);
    machine.port.close();
});

test('the stand answer says the GROUND: a service stands where its author works', { timeout: 30_000 }, async () => {
    // the ground ends the cwd-confusion class whole: the service's cwd
    // IS the place the author's exec calls write — the answer states
    // it, no cd seams, no path carrying (docs/COMPUTER.md §2).
    const { machine } = await serviceRun({
        name: 'grounded',
        command: `sleep 25`,
        close: (event: any) => event === 'connect',
    });
    const context = contextOf(machine);
    assert.match(context, /ON YOUR GROUND/);
    machine.port.close();
});

test('the channel rides unbuffered by convention: PYTHONUNBUFFERED stands in every resident env', { timeout: 30_000 }, async () => {
    // the channel law's mechanical half: a block-buffered interpreter
    // batches its voice minutes late — the env convention unbuffers
    // every interpreter that honors it, on both transports alike.
    const { machine } = await serviceRun({
        name: 'flowing',
        command: `echo "PYBUF=$PYTHONUNBUFFERED"; sleep 25`,
        close: (event: any) => event === 'resident-mail',
    });
    const context = contextOf(machine);
    assert.match(context, /PYBUF=1/, "the resident's env carries PYTHONUNBUFFERED=1");
    machine.port.close();
});

test('the door walls: media exclusivity, the gate, and a record-shaped name', { timeout: 30_000 }, async () => {
    const steps = [
        say('connect', { name: 'muddle', url: 'http://127.0.0.1:1/', command: 'echo hi' }),
        say('connect', { name: 'Bad Name', command: 'echo hi' }),
        say('connect', { name: 'ghost', stdin: 'hello' }), // typing into nothing standing
        say('connect', { name: 'muddle', command: 'echo hi', stdin: 'hello' }), // typing riding a stand
        null,
    ];
    let at = 0;
    const machine: any = new Machine({
        model,
        embedder,
        computer: new HostComputer(),
        mcp: connectMcp,
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 8000, CONTEXT_WINDOW: 24000, PREEMPT: false, BOOT_RESIDENTS: 0 },
        on: (event: any, d: any) => {
            if (event === 'park' && d.agent === machine.fg) {
                const step = steps[at++];
                if (step === null || step === undefined) machine.port.close();
                else machine.port.put(step);
            }
        },
    });
    await machine.restore();
    await machine.run('hello');
    const context = contextOf(machine);
    assert.match(context, /url and command are two different media/);
    assert.match(context, /not a record-shaped name/);
    assert.match(context, /nothing stands under \\"ghost\\"/, 'typing into nothing standing names the miss');
    assert.match(context, /stdin is its own act/, 'typing never rides a stand');
});

test('GATE=record closes the service lane along with exec\'s ad-hoc commands', { timeout: 30_000 }, async () => {
    let asked = false;
    const machine: any = new Machine({
        model,
        embedder,
        computer: new HostComputer(),
        mcp: connectMcp,
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 8000, CONTEXT_WINDOW: 24000, PREEMPT: false, GATE: 'record' },
        on: (event: any, d: any) => {
            if (event === 'park' && d.agent === machine.fg) {
                if (asked) return machine.port.close();
                asked = true;
                machine.port.put(say('connect', { name: 'gated', command: 'echo hi' }));
            }
        },
    });
    await machine.restore();
    await machine.run('hello');
    assert.match(contextOf(machine), /runs recorded bodies only \(the gate\)/);
});

test('exec on a standing service name redirects in words — never a second copy fighting the port', { timeout: 30_000 }, async () => {
    let asked = false;
    const { machine, events } = await serviceRun({
        name: 'holder',
        command: `echo held; sleep 25`,
        close: (event: any, _d: any, _events: any, driver: any) => {
            if (event === 'resident-mail' && !asked) {
                asked = true;
                driver.port.put(say('exec', { name: 'holder' }));
                return false;
            }
            return asked && event === 'op' && _d.name === 'exec';
        },
    });
    assert.match(contextOf(machine), /stands as a SERVICE/);
    assert.ok(of(events, 'exec-refused').length >= 1, 'the guard glassed the refusal');
    machine.port.close();
});

test('the service answer restates the PUBLIC doors — the port that makes a handed URL real', { timeout: 30_000 }, async () => {
    // the computer's surface owns the ingress truth; the door repeats it
    // AT THE STAND — the one moment a wrong port becomes a dead link
    // handed to the user. The sermon rides the DECLARED stand: a
    // portless resident is spared the page.
    const doored = new DooredHost({ port: 8080, url: 'http://m-1.m.localhost:9700' }, {
        ingress: [{ port: 8080, host: 17001, url: 'http://m-1.m.localhost:9700' }],
        assigns: { port: 'PORT', url: 'PUBLIC_URL' },
    });
    const { machine } = await serviceRun({
        name: 'porter',
        command: `echo up; sleep 25`,
        port: true,
        computer: doored,
        close: (event: any) => event === 'resident-mail',
    });
    const context = contextOf(machine);
    assert.match(context, /Its PUBLIC door: jail port 8080 at http:\/\/m-1\.m\.localhost:9700/);
    // one service, one door, one spelling: a listing of every ingress
    // door reads as alternatives, and a model relays a "backup" URL
    // that opens for nobody (the observed live failure)
    assert.match(context, /NO OTHER door belongs to this service: hand no second URL/);
    // one server, one bind: the server takes the door ITSELF — the
    // observed live failure stood a hand-rolled relay in front of a
    // random private port, and the relay broke the server's own
    // Host/Origin checks (the page opened, the clicks never arrived)
    assert.match(context, /binds 0\.0\.0\.0 on \$PORT ITSELF/);
    assert.match(context, /every server has a port knob/);
    assert.match(context, /never bridge a private port with a relay of your own/);
    assert.match(context, /the DOOR's URL with the path\?query the server prints grafted on/);
    machine.port.close();
});

// A host computer wearing a jailed computer's DOOR surfaces — the
// grant on the pipe, the ingress, the offer, the eyes — so the
// machine-side seams (the grant said at the stand, the bind letters)
// test without a docker daemon.
class DooredHost extends HostComputer {
    #door: any;
    constructor(door: any, extras: any = {}) {
        super();
        this.#door = door;
        Object.assign(this, extras);
    }
    override async transport(body: any, opts: any) {
        const pipe = await super.transport(body, opts);
        return { ...pipe, door: this.#door };
    }
}

// A host computer wearing the jailed computer's LEASE logic whole —
// door asks honored exactly as the docker adapter honors them (true
// draws a free door, a number re-claims that exact one), so the
// machine-side lease seams (the declaration, the journaled door, the
// same-door restore) test without a docker daemon.
class LeasingHost extends HostComputer {
    ingress: any[];
    assigns = { port: 'PORT', url: 'PUBLIC_URL' };
    #leases = new Map<number, string>();
    constructor(ingress: any[]) {
        super();
        this.ingress = ingress;
    }
    leases() {
        return [...this.#leases.entries()].map(([port, holder]) => ({ port, holder }));
    }
    override async transport(body: any, opts: any) {
        const want = opts.door ?? null;
        let door: any = null;
        if (want === true) door = this.ingress.find((entry: any) => !this.#leases.has(entry.port)) ?? null;
        else if (typeof want === 'number') {
            const entry = this.ingress.find((item: any) => item.port === want) ?? null;
            door = entry !== null && (this.#leases.get(entry.port) ?? opts.name) === opts.name ? entry : null;
        }
        if (door !== null) this.#leases.set(door.port, opts.name);
        const pipe = await super.transport(body, opts);
        return { ...pipe, door: door !== null ? { port: door.port, url: door.url } : null };
    }
}

test('the watched bind: a service that ignores its granted $PORT and squats a PRIVATE port draws the machine letter', { timeout: 30_000 }, async () => {
    // observed live: a server stood on a random private port and the
    // model handed the user its printed localhost URL — a dead link
    // composed while the teaching sat in context; the letter arrives
    // at the exact moment the mistake exists, cure named
    let probes = 0;
    const doored = new DooredHost({ port: 8080, url: 'http://m-1.m.localhost:9700' }, {
        ingress: [{ port: 8080, host: 17001, url: 'http://m-1.m.localhost:9700' }],
        assigns: { port: 'PORT', url: 'PUBLIC_URL' },
        // first read is the stand's BEFORE snapshot; the inspection at
        // the first voice line sees the private bind
        listening: async () => (probes++ === 0 ? [] : [58433]),
    });
    const { machine, events } = await serviceRun({
        name: 'squatter',
        command: `echo up; sleep 25`,
        port: true,
        computer: doored,
        close: (event: any) => event === 'resident-bind',
    });
    const context = contextOf(machine);
    // the grant is said at the stand — the env is never a guess
    assert.match(context, /Its env carries PORT=8080 \(public at http:\/\/m-1\.m\.localhost:9700\)/);
    assert.match(context, /service squatter listens on port 58433 — PRIVATE/);
    assert.match(context, /opens for NOBODY/);
    assert.match(context, /jail port 8080 at http:\/\/m-1\.m\.localhost:9700/, 'the doors are restated in the letter');
    assert.match(context, /\$PORT in this service's env already names jail port 8080/);
    assert.match(context, /the server did not take it/);
    assert.ok(of(events, 'resident-bind').some((e: any) => e.name === 'squatter' && e.ports.includes(58433) && e.doors.length === 0));
    machine.port.close();
});

test('doors exhausted: a stand that DECLARES a door is refused with the holders named — never a portless server the author believes public', { timeout: 30_000 }, async () => {
    // the declared need the machine cannot meet refuses the stand
    // WHOLE (§5, cause and cure): a server stood portless while its
    // author believes it public is a dead URL handed to the user later
    const doored = new DooredHost(null, {
        ingress: [{ port: 8080, host: 17001, url: 'http://m-1.m.localhost:9700' }],
        assigns: { port: 'PORT', url: 'PUBLIC_URL' },
        leases: () => [{ port: 8080, holder: 'other-svc' }],
        listening: async () => [59999],
    });
    const { machine, events } = await serviceRun({
        name: 'latecomer',
        command: `echo up; sleep 25`,
        port: true,
        computer: doored,
        close: (event: any, _d: any, _events: any[], m: any) => event === 'park' && contextOf(m).includes('every public door is leased'),
    });
    const context = contextOf(machine);
    assert.match(context, /connect refused: every public door is leased — jail port 8080 is leased to \\"other-svc\\"/);
    assert.match(context, /connect\(<holder>, stop: true\) frees one/);
    assert.ok(!of(events, 'connect').some((e: any) => e.name === 'latecomer'), 'the unmet declaration stands nothing');
    machine.port.close();
});

test('the watched bind: a service that takes a public DOOR draws the letter with the working URL — the machine says the link', { timeout: 30_000 }, async () => {
    let probes = 0;
    const doored = Object.assign(new HostComputer(), {
        ingress: [{ port: 8080, host: 17001, url: 'http://m-1.m.localhost:9700' }],
        assigns: { port: 'PORT', url: 'PUBLIC_URL' },
        listening: async () => (probes++ === 0 ? [] : [8080]),
    });
    let doorsSeen: any = null;
    const { machine, events } = await serviceRun({
        name: 'porter-bound',
        command: `echo up; sleep 25`,
        computer: doored,
        close: (event: any, _d: any, _events: any[], m: any) => {
            if (event === 'resident-bind') doorsSeen = m.doors();
            return event === 'resident-bind';
        },
    });
    const context = contextOf(machine);
    assert.match(context, /service porter-bound answers a PUBLIC door: jail port 8080 — the world reaches it at http:\/\/m-1\.m\.localhost:9700/);
    assert.match(context, /Hand the user THAT URL/);
    assert.match(context, /localhost:NNNN it prints is the same socket's PRIVATE spelling/);
    // the letter teaches BOTH directions: the author's own check rides
    // the private face — the public URL is the user's way in, not the
    // author's probe (observed live: exec and the browser refused on
    // the public URL, a healthy server diagnosed as down)
    assert.match(context, /Your OWN check rides the PRIVATE face — http:\/\/127\.0\.0\.1:8080 from exec or the browser — never this URL/);
    assert.match(context, /from inside the jail it is not warranted to open at all/);
    assert.ok(of(events, 'resident-bind').some((e: any) => e.name === 'porter-bound' && e.doors.includes(8080)));
    // the glass carries the working link as STRUCTURE — the window's
    // pane opens from this field, never from regexing the letter
    assert.deepEqual(of(events, 'resident-bind')[0].links, ['http://m-1.m.localhost:9700']);
    // and the doors view serves the same truth for a window that
    // reloads after the event has passed (read while the resident
    // stands — power-off sweeps the table, restore re-stands it)
    assert.deepEqual(doorsSeen, [{ name: 'porter-bound', links: ['http://m-1.m.localhost:9700'] }]);
    machine.port.close();
});

test("the watched bind reads OWNERS when the computer has the eyes — a sibling's bind never lands in this service's verdict", { timeout: 30_000 }, async () => {
    // observed live: two residents re-stood in one restore, the
    // jail-wide LISTEN table showed both binds, and the stand-time
    // diff mailed one of them the other's port — a false PUBLIC-door
    // verdict wearing a false squat WARNING, waking that resident's
    // wearer for a socket it never bound. boundBy scopes the answer
    // to the resident's own tree; the diff is only the degraded path.
    const doored = Object.assign(new HostComputer(), {
        ingress: [
            { port: 8080, host: 17001, url: 'http://m-1.m.localhost:9700' },
            { port: 8081, host: 17002, url: 'http://m-2.m.localhost:9700' },
        ],
        assigns: { port: 'PORT', url: 'PUBLIC_URL' },
        // the jail-wide table carries a sibling's bind too — the diff
        // path would hand both to whoever probes first
        listening: async () => [8080, 8081],
        boundBy: async (name: string) => (name === 'owner-svc' ? { open: [8080], loopback: [] } : { open: [], loopback: [] }),
    });
    const { machine, events } = await serviceRun({
        name: 'owner-svc',
        command: `echo up; sleep 25`,
        computer: doored,
        close: (event: any) => event === 'resident-bind',
    });
    const context = contextOf(machine);
    assert.match(context, /service owner-svc answers a PUBLIC door: jail port 8080/);
    assert.ok(!/answers a PUBLIC door[^\]]*jail port 8081/.test(context), "the sibling's bind is not this service's verdict");
    const bind = of(events, 'resident-bind').find((e: any) => e.name === 'owner-svc');
    assert.deepEqual(bind.ports, [8080]);
    assert.deepEqual(bind.doors, [8080]);
    machine.port.close();
});

test('the link letter says THE LINK verbatim — a hybrid the server composes (public host, private port) is re-spelled by the machine', { timeout: 30_000 }, async () => {
    // observed live: a server told $PORT and $PUBLIC_URL printed
    // http://m-0.m.localhost:8080/?key=… — the public HOST glued to the
    // private PORT — and the model relayed the print: a dead link. The
    // machine grafts the printed path?query onto the door's URL and
    // says the working link whole; the model only relays it.
    let probes = 0;
    const doored = Object.assign(new HostComputer(), {
        ingress: [{ port: 8080, host: 17001, url: 'http://m-1.m.localhost:9700' }],
        assigns: { port: 'PORT', url: 'PUBLIC_URL' },
        listening: async () => (probes++ === 0 ? [] : [8080]),
    });
    const { machine, events } = await serviceRun({
        name: 'hybrid',
        command: `echo "open http://m-1.m.localhost:8080/app?key=abc"; sleep 25`,
        computer: doored,
        close: (event: any) => event === 'resident-bind',
    });
    const context = contextOf(machine);
    assert.match(context, /THE LINK to hand the user, verbatim:\\nhttp:\/\/m-1\.m\.localhost:9700\/app\?key=abc/);
    assert.match(context, /[Ee]very other spelling the server prints .* opens for nobody outside/);
    // both directions ride THE LINK letter too: the private face is
    // the author's own probe, the public URL the user's way in
    assert.match(context, /Your OWN check rides the PRIVATE face — http:\/\/127\.0\.0\.1:8080 from exec or the browser — never this URL/);
    // the event's links carry the same grafted spelling the letter says
    assert.deepEqual(of(events, 'resident-bind')[0].links, ['http://m-1.m.localhost:9700/app?key=abc']);
    machine.port.close();
});

test("a LITERAL door number in the command draws the symbolic note — the literal goes stale at the next lease", { timeout: 30_000 }, async () => {
    // observed live: the model wrote APP_PORT=8080 (the leased door's
    // number) instead of APP_PORT=$PORT — works this life, dies at the
    // restore that leases another door; the stand answer says the
    // symbolic form at the moment the literal is written
    const doored = new DooredHost({ port: 8080, url: 'http://m-1.m.localhost:9700' }, {
        ingress: [{ port: 8080, host: 17001, url: 'http://m-1.m.localhost:9700' }],
        assigns: { port: 'PORT', url: 'PUBLIC_URL' },
    });
    const { machine } = await serviceRun({
        name: 'literalist',
        command: `APP_PORT=8080 sleep 25`,
        port: true,
        computer: doored,
        // close at the PARK after the stand — the connect event fires
        // inside attach, before the door's answer is composed, and a
        // world closed there reaps the resident under the answer
        close: (event: any, _d: any, events: any[]) => event === 'park' && events.some((e: any) => e.event === 'connect'),
    });
    const context = contextOf(machine);
    assert.match(context, /The command names 8080 LITERALLY/);
    assert.match(context, /spell it \$PORT/);
    machine.port.close();
});

test('a STDERR-only server still draws the bind letter — the pulse is the eyes when stdout is silent', { timeout: 30_000 }, async () => {
    // observed live: html-dashboard's engine announces its bind on
    // stderr and says nothing on stdout — with the inspection riding
    // voice lines alone, no verdict ever arrived and the model probed
    // blind; the transport's pulse (stderr activity, early beats)
    // carries the eyes instead
    let probes = 0;
    const doored = Object.assign(new HostComputer(), {
        ingress: [{ port: 8080, host: 17001, url: 'http://m-1.m.localhost:9700' }],
        assigns: { port: 'PORT', url: 'PUBLIC_URL' },
        listening: async () => (probes++ === 0 ? [] : [8080]),
    });
    const { machine, events } = await serviceRun({
        name: 'stderr-sayer',
        command: `echo "serving on 8080" >&2; sleep 25`,
        computer: doored,
        close: (event: any, _d: any, events: any[]) => event === 'park' && events.some((e: any) => e.event === 'resident-bind'),
    });
    const context = contextOf(machine);
    assert.match(context, /service stderr-sayer answers a PUBLIC door: jail port 8080/);
    assert.ok(of(events, 'resident-bind').some((e: any) => e.name === 'stderr-sayer' && e.doors.includes(8080)));
    machine.port.close();
});

test('a LOOPBACK-ONLY bind draws its own letter — the door forwards to the interface, never the loopback', { timeout: 30_000 }, async () => {
    // the eyes read the ADDRESS, not just the port: a server on
    // 127.0.0.1:8080 inside the jail holds the door's own number and
    // answers nobody through it — read as "open" it would draw a
    // THE-LINK letter for a dead socket; the cure is the bind knob
    let probes = 0;
    const doored = new DooredHost({ port: 8080, url: 'http://m-1.m.localhost:9700' }, {
        ingress: [{ port: 8080, host: 17001, url: 'http://m-1.m.localhost:9700' }],
        assigns: { port: 'PORT', url: 'PUBLIC_URL' },
        listening: async () => [],
        loopbacks: async () => (probes++ === 0 ? [] : [8080]),
    });
    const { machine, events } = await serviceRun({
        name: 'loopbacker',
        command: `echo up; sleep 25`,
        port: true,
        computer: doored,
        // the letter rides #say (no resident-mail event) — close at the
        // PARK after the bind so the agent has read it onto M
        close: (event: any, _d: any, events: any[]) => event === 'park' && events.some((e: any) => e.event === 'resident-bind'),
    });
    const context = contextOf(machine);
    assert.match(context, /service loopbacker listens on 127\.0\.0\.1:8080 — LOOPBACK ONLY/);
    assert.match(context, /never its loopback/);
    assert.match(context, /Bind 0\.0\.0\.0/);
    assert.match(context, /point the port knob at \$PORT \(jail port 8080, public at http:\/\/m-1\.m\.localhost:9700\)/);
    assert.ok(of(events, 'resident-bind').some((e: any) => e.name === 'loopbacker' && e.loopback?.includes(8080) && e.doors.length === 0));
    machine.port.close();
});

test('a MANGLED print still yields THE LINK — the door coordinates inside it are the anchor', { timeout: 30_000 }, async () => {
    // observed live: software handed $PUBLIC_URL inserted it whole into
    // the host slot of its own URL template and printed
    // http://[m-0.m.localhost:9700]:8080/?key=… — an IPv6-bracket wrap
    // no URL parser accepts; the model quoted the mangle onward. The
    // door's own host inside the print anchors the graft.
    let probes = 0;
    const doored = Object.assign(new HostComputer(), {
        ingress: [{ port: 8080, host: 17001, url: 'http://m-1.m.localhost:9700' }],
        assigns: { port: 'PORT', url: 'PUBLIC_URL' },
        listening: async () => (probes++ === 0 ? [] : [8080]),
    });
    const { machine } = await serviceRun({
        name: 'mangler',
        command: `echo "ready at http://[m-1.m.localhost:9700]:8080/?key=v6"; sleep 25`,
        computer: doored,
        close: (event: any) => event === 'resident-bind',
    });
    const context = contextOf(machine);
    assert.match(context, /THE LINK to hand the user, verbatim:\\nhttp:\/\/m-1\.m\.localhost:9700\/\?key=v6/);
    machine.port.close();
});

test('the late print draws ONE follow-up letter — the exact link arrives the moment the server says its URL', { timeout: 30_000 }, async () => {
    // a server that binds first and announces later: the bind letter
    // teaches the graft, the watch stays armed a few lines, and the
    // machine mails the composed link when the URL finally exists
    let probes = 0;
    const doored = Object.assign(new HostComputer(), {
        ingress: [{ port: 8080, host: 17001, url: 'http://m-1.m.localhost:9700' }],
        assigns: { port: 'PORT', url: 'PUBLIC_URL' },
        listening: async () => (probes++ === 0 ? [] : [8080]),
    });
    let doorsSeen: any = null;
    const { machine, events } = await serviceRun({
        name: 'latesayer',
        command: `echo up; sleep 0.3; echo "http://127.0.0.1:8080/?key=late"; sleep 25`,
        computer: doored,
        close: (event: any, _d: any, _events: any[], m: any) => {
            if (event === 'resident-link') doorsSeen = m.doors();
            return event === 'resident-link';
        },
    });
    const context = contextOf(machine);
    assert.match(context, /Hand the user THAT URL with any path\?query the server prints grafted on/, 'the bind letter went out before any URL existed');
    assert.match(context, /the exact link to hand the user:\\nhttp:\/\/m-1\.m\.localhost:9700\/\?key=late/);
    // the bind event went out with the bare door URL; the refined link
    // rides its own glass event the moment the server says its path —
    // and the doors view serves the refined spelling from then on
    assert.deepEqual(of(events, 'resident-bind')[0].links, ['http://m-1.m.localhost:9700']);
    assert.deepEqual(of(events, 'resident-link')[0], { event: 'resident-link', name: 'latesayer', links: ['http://m-1.m.localhost:9700/?key=late'] });
    assert.deepEqual(doorsSeen, [{ name: 'latesayer', links: ['http://m-1.m.localhost:9700/?key=late'] }]);
    machine.port.close();
});

test("the service answer's command echo says its cut — a quote clipped mid-token reads as a mangled argument", { timeout: 30_000 }, async () => {
    // observed live: "--project-dir /work" fell exactly on the 60-char
    // cut and echoed as "--project-dir /" — the model read the door as
    // eating its arguments and rebuilt the command around the ghost
    const command = 'echo up; sleep 25 # /work/svc-brainstorm/scripts/start-server.sh --project-dir /work';
    const { machine } = await serviceRun({
        name: 'echoed',
        command,
        close: (event: any) => event === 'resident-mail',
    });
    assert.ok(contextOf(machine).includes(`${command.slice(0, 60)}…`), 'the echo carries the visible cut');
    machine.port.close();
});

test('a deaf stand STANDS and is said — the spool holds its lines until the first wearer dresses', { timeout: 30_000 }, async () => {
    // observed live: refusing the deaf stand taught "spawn the
    // listener first", but a listener with no standing service to wear
    // exits at its first parked turn — the spawned ears were always
    // dead by the next connect, a deadlock cured by prompt-editing
    // churn. Stand first, dress second: the spool loses nothing.
    const steps = [
        say('connect', { name: 'unheard', command: 'echo hi; sleep 25' }), // nobody wears unheard/* yet — stands anyway
        dress('unheard/*'), // the dress; the spooled 'hi' lands on the flush
    ];
    let at = 0;
    let standingSeen: any[] = []; // machine.residents() read while the life stands — shutdown parks the table empty
    const machine: any = new Machine({
        model,
        embedder,
        computer: new HostComputer(),
        mcp: connectMcp,
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 8000, CONTEXT_WINDOW: 24000, PREEMPT: false, BOOT_RESIDENTS: 0 },
        on: (event: any, d: any) => {
            if (event === 'connect' && d.name === 'unheard') standingSeen = machine.residents();
            if (event === 'resident-mail' && d.name === 'unheard') machine.port.close();
            if (event === 'park' && d.agent === machine.fg) {
                const step = steps[at++];
                if (step === undefined) machine.port.close();
                else machine.port.put(step);
            }
        },
    });
    await machine.restore();
    await machine.run('hello');
    const context = contextOf(machine);
    assert.match(context, /service unheard up/, 'the deaf stand stood');
    assert.ok(
        standingSeen.some((held: any) => held.name === 'unheard' && held.kind === 'service'),
        'the standing table answers the parking question (machine.residents — the operator read)',
    );
    assert.match(context, /The MACHINE's own letters about it/, "the split is said: the machine's word reaches the stander undressed");
    assert.match(context, /wait in a bounded spool until a kit wears it/, "the server's voice still waits for the dress");
    assert.match(context, /spawn a listener whose prompt wears it \(now that the service stands, its wearer is never reaped\)/, 'the listener path is taught in its working order');
    assert.ok(context.includes('"hi"') || context.includes('hi'), 'the spooled line landed after the dress');
});

test('the spool holds ears lost MID-LIFE: lines spoken undressed WAIT and land on the re-dress', { timeout: 30_000 }, async () => {
    // the stand itself refuses deaf (the ears wall) — the spool's work
    // is the gap after it: a kit line edited away loses no letters
    const events: any[] = [];
    let phase = 0; // 0 dress -> 1 connect -> 2 heard, undress -> 3 await unheard -> 4 re-dress, await flush -> 5 drain, close
    const machine: any = new Machine({
        model,
        embedder,
        computer: new HostComputer(),
        mcp: connectMcp,
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 8000, CONTEXT_WINDOW: 24000, PREEMPT: false, BOOT_RESIDENTS: 0 },
        on: (event: any, d: any) => {
            events.push({ event, ...d });
            if (event === 'park' && d.agent === machine.fg) {
                if (phase === 0) {
                    phase = 1;
                    machine.port.put(dress('early-bird/*'));
                } else if (phase === 5) {
                    machine.port.close();
                }
            } else if (phase === 1 && event === 'bind' && d.binding?.name === 'init') {
                phase = 2;
                machine.port.put(say('connect', { name: 'early-bird', command: 'echo the-startup-line-with-the-url; sleep 2; echo the-late-line; sleep 25' }));
            } else if (phase === 2 && event === 'resident-mail') {
                // the startup line landed on the wearer — now the kit
                // line leaves, and the ears go deaf mid-life
                phase = 3;
                machine.port.put(dress());
            } else if (phase === 3 && event === 'resident-unheard') {
                // the late line arrived into deaf air — SPOOLED, not
                // dropped; the re-dress must flush it
                phase = 4;
                machine.port.put(dress('early-bird/*'));
            } else if (phase === 4 && event === 'resident-mail') {
                phase = 5;
            }
        },
    });
    await machine.restore();
    const watchdog = setTimeout(() => machine.port.close(), 10_000);
    (watchdog as any).unref?.();
    await machine.run('hello');
    clearTimeout(watchdog);
    const context = contextOf(machine);
    assert.ok(events.some(e => e.event === 'resident-unheard' && e.spooled >= 1), 'the undressed line was spooled, said on the glass');
    assert.ok(events.some(e => e.event === 'resident-mail' && e.spooled >= 1), 'the flush delivered the spool when the kit re-dressed');
    assert.match(context, /the-startup-line-with-the-url/, 'the worn line landed as mail');
    assert.match(context, /the-late-line/, 'the undressed line survived to the re-dress');
});

// A fake computer for the bind-watch units below: a pipe that never
// speaks (the silent server), a LISTEN table the test moves, one
// public door. The wires are captured so a test can speak or die on
// the service's behalf.
const silentComputer = (state: { listens: number[]; wires?: any }) => ({
    transport: async (_script: any, { wires }: any) => {
        state.wires = wires;
        return { close: () => {} };
    },
    listening: async () => state.listens,
    loopbacks: async () => [],
    ingress: [{ port: 8080, url: 'http://door.test' }],
    leases: () => [],
});

const standerOf = (id: number, letters: any[]) => ({ id, mailbox: { closed: false, put: (m: any) => letters.push(m) } });

test("the bind watch is the MACHINE's clock: a SILENT server still draws the verdict, and it reaches the STANDER undressed", { timeout: 30_000 }, async () => {
    // observed live: a server started with --silent (or logging to
    // stderr/a file) never spoke, the voice-driven watch never probed,
    // and the machine composed no letter, no door, no pane — while the
    // server answered the world perfectly. The clock arm ends the class.
    const { Residents } = await import('../machine/index.ts');
    const events: any[] = [];
    const letters: any[] = [];
    const state: any = { listens: [] };
    const stander = standerOf(7, letters);
    const residents: any = new Residents({
        mcp: null,
        clock: { now: () => 0 },
        policy: {},
        on: (event: string, d: any) => events.push({ event, ...d }),
        journal: () => {},
        store: undefined,
        computer: silentComputer(state),
        lookup: () => null,
        resolve: () => null,
        installed: () => [],
        ears: () => [], // nobody wears — the observed live shape
        alive: (id: number) => (id === 7 ? stander : null),
    } as any);
    const verdict = await residents.attach('quiet', { command: 'server --silent' }, 7); // a FRESH stand — journal:false would mean a restore and silence the verdict
    assert.equal(verdict.stood, true);
    state.listens = [8080]; // the server binds AFTER standing, saying nothing, ever
    // wait out the clock arm (first probe at WATCH_MS[0]), bounded
    for (let i = 0; i < 100 && !events.some(e => e.event === 'resident-bind'); i++) {
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    const bind = events.find(e => e.event === 'resident-bind');
    assert.ok(bind !== undefined, 'the machine observed the bind with no voice line at all');
    assert.deepEqual(bind.links, ['http://door.test'], 'the pane opens from structure — the links ride the glass');
    assert.ok(
        residents.doors().some((door: any) => door.name === 'quiet' && door.links.includes('http://door.test')),
        'the /doors seed serves the door for a reloaded window',
    );
    assert.equal(letters.length, 1, 'the verdict reached the stander without a dress');
    assert.equal(letters[0].input.via, 'machine');
    assert.match(letters[0].text, /answers a PUBLIC door/);
    assert.match(letters[0].text, /http:\/\/door\.test/);
});

test("trust splits the deaf delivery: the machine's word reaches the stander, the server's voice waits for the kit", { timeout: 30_000 }, async () => {
    const { Residents } = await import('../machine/index.ts');
    const events: any[] = [];
    const letters: any[] = [];
    const state: any = { listens: [] };
    const stander = standerOf(3, letters);
    let worn: any[] = []; // the kit, mutable: the test dresses later
    const residents: any = new Residents({
        mcp: null,
        clock: { now: () => 0 },
        policy: {},
        on: (event: string, d: any) => events.push({ event, ...d }),
        journal: () => {},
        store: undefined,
        computer: silentComputer(state),
        lookup: () => null,
        resolve: () => null,
        installed: () => [],
        ears: () => worn,
        alive: (id: number) => (id === 3 ? stander : null),
    } as any);
    const stood = await residents.attach('voicey', { command: 'server' }, 3, { journal: false });
    assert.equal(stood.stood, true);
    // the server's OWN line into deaf air: external bytes wait for the
    // kit — the stander gets nothing (the attention law holds whole)
    state.wires.line('a log line nobody dressed for');
    assert.ok(events.some(e => e.event === 'resident-unheard' && e.name === 'voicey'), 'the voice spooled, said on the glass');
    assert.equal(letters.length, 0, "outside bytes never land on a context that did not dress for them — stander included");
    // the death: the machine's OWN word (no stderr quoted) returns to
    // its stander — the async tail of the connect it performed
    state.wires.close({ exit: 3, killed: null, tail: '' });
    assert.equal(letters.length, 1, "the machine's word reached the stander undressed");
    assert.equal(letters[0].input.via, 'machine');
    assert.match(letters[0].text, /service voicey exited \(exit 3\)/);
    // the dress arrives late: the spooled voice line still lands whole
    worn = [stander];
    residents.flush();
    assert.equal(letters.length, 2, 'the spool flushed on the dress');
    assert.equal(letters[1].input.via, 'resident', 'the voice keeps its external provenance');
    assert.match(letters[1].text, /a log line nobody dressed for/);
});

test("a service whose command exits is reaped WHOLE, and its death letter teaches the FOREGROUND form", { timeout: 30_000 }, async () => {
    const { execSync } = await import('node:child_process');
    // the adopted-software shape that used to half-live: a start script
    // backgrounds the real server and exits — the machine buried the
    // service while the orphan squatted the port
    const { machine, events } = await serviceRun({
        name: 'backgrounder',
        command: `nohup sleep 43 >/dev/null 2>&1 & echo started-in-background`,
        close: (event: any) => event === 'resident-exit',
    });
    const context = contextOf(machine);
    // the letter names the likely cause and the cure
    assert.match(context, /service backgrounder exited/);
    assert.match(context, /FOREGROUND form/);
    assert.match(context, /whatever the command left running died with it/);
    assert.ok(of(events, 'resident-exit')[0].killed === null, 'a self-death, not a machine kill');
    // and the claim is TRUE: the orphan died with its service
    await new Promise(resolve => setTimeout(resolve, 500));
    const survivors = (() => {
        try {
            return execSync(`pgrep -f "sleep 4[3]" | wc -l`, { encoding: 'utf8' }).trim();
        } catch {
            return '0';
        }
    })();
    assert.equal(survivors, '0', 'the backgrounded orphan did not outlive the service');
});

test("the death letter speaks the shell's own verdicts: exit 127 teaches registry-vs-disk, exit 126 the executable bit", { timeout: 30_000 }, async () => {
    // 127 and 126 are the shell's fixed vocabulary, never guesses —
    // the letter must name them over the fast-death FOREGROUND hint
    // (observed live: a recorded name mistaken for a disk file died
    // 127, then its shim without +x died 126, and the canned hint
    // misdirected both).
    const { Residents } = await import('../machine/index.ts');
    const letters: any[] = [];
    const state: any = { listens: [] };
    const stander = standerOf(4, letters);
    const residents: any = new Residents({
        mcp: null,
        clock: { now: () => 0 },
        policy: {},
        on: () => {},
        journal: () => {},
        store: undefined,
        computer: silentComputer(state),
        lookup: () => null,
        resolve: () => null,
        installed: () => [],
        ears: () => [],
        alive: (id: number) => (id === 4 ? stander : null),
    } as any);
    const lost = await residents.attach('lost-path', { command: '/work/s-app/run.sh' }, 4, { journal: false });
    assert.equal(lost.stood, true);
    state.wires.close({ exit: 127, killed: null, tail: '' });
    assert.match(letters[0].text, /exit 127/);
    assert.match(letters[0].text, /does not EXIST at that path/);
    assert.match(letters[0].text, /record\(\) puts a body on the REGISTRY, never on the disk/);
    assert.doesNotMatch(letters[0].text, /FOREGROUND form/, 'the shell verdict displaces the fast-death guess');
    const mute = await residents.attach('mute-bit', { command: '/work/d-app/run.sh' }, 4, { journal: false });
    assert.equal(mute.stood, true);
    state.wires.close({ exit: 126, killed: null, tail: '' });
    assert.match(letters[1].text, /exit 126/);
    assert.match(letters[1].text, /not EXECUTABLE/);
    assert.match(letters[1].text, /chmod \+x/);
});

// A small driven machine for multi-line lease scenarios: park-paced
// world lines (the harness drive() pattern), the FsStore optional.
async function leaseRun({ computer, store, policy = {}, lines, done }: any) {
    const queue = [...lines];
    const events: any[] = [];
    const machine: any = new Machine({
        model,
        embedder,
        computer,
        mcp: connectMcp,
        ...(store ? { store } : {}),
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 8000, CONTEXT_WINDOW: 24000, PREEMPT: false, BOOT_RESIDENTS: 0, ...policy },
        on: (event: any, d: any) => {
            events.push({ event, ...d });
            if (event === 'park') {
                if (queue.length > 0) machine.port.put(queue.shift());
                else if (done === undefined || done(machine)) machine.port.close();
            }
        },
    });
    await machine.restore();
    await machine.run('hello');
    return { machine, events };
}

test('the LEASE survives the power boundary — restore re-stands the service on the SAME door, never a fresh draw', { timeout: 30_000 }, async () => {
    const store = await scratch();
    const INGRESS = [
        { port: 8080, host: 17001, url: 'http://m-1.m.localhost:9700' },
        { port: 8081, host: 17002, url: 'http://m-2.m.localhost:9700' },
    ];
    // Life 1: blocker takes 8080, keeper takes 8081, blocker stops —
    // the journal holds keeper alone, its door recorded beside the
    // command. A fresh draw at the next boot would hand keeper 8080
    // (the first free door) and every URL the user holds would rot.
    await leaseRun({
        computer: new LeasingHost(INGRESS),
        store: new FsStore(store),
        lines: [
            say('connect', { name: 'blocker', command: 'echo up; sleep 25', port: true }),
            say('connect', { name: 'keeper', command: 'echo up; sleep 25', port: true }),
            say('connect', { name: 'blocker', stop: true }),
        ],
    });
    assert.ok(
        journalOf(store).some(r => r.kind === DAEMON && r.name === 'keeper' && r.door === 8081),
        'the DAEMON record carries the LEASE beside the command',
    );
    // Life 2: a fresh machine, a fresh lease table — the recorded door
    // wins over draw order.
    const doored = new LeasingHost(INGRESS);
    const events: any[] = [];
    const two: any = new Machine({
        model,
        embedder,
        computer: doored,
        mcp: connectMcp,
        store: new FsStore(store),
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 8000, CONTEXT_WINDOW: 24000, PREEMPT: false, BOOT_RESIDENTS: 0 },
        on: (event: any, d: any) => events.push({ event, ...d }),
    });
    await two.restore();
    assert.ok(events.some(e => e.event === 'connect' && e.name === 'keeper'), 'restore stood the service up again');
    assert.deepEqual(doored.leases(), [{ port: 8081, holder: 'keeper' }], 'the SAME door came back — never the first free one');
    two.port.close();
    await two.run(null);
});

test('a portless stand spends NO door — no lease taken, the answer says the world cannot reach it', { timeout: 30_000 }, async () => {
    const doored = new LeasingHost([{ port: 8080, host: 17001, url: 'http://m-1.m.localhost:9700' }]);
    const { machine } = await serviceRun({
        name: 'worker',
        command: `echo up; sleep 25`,
        computer: doored,
        close: (event: any) => event === 'connect',
    });
    const context = contextOf(machine);
    assert.match(context, /It wears NO public door — nothing outside reaches it, by declaration/);
    assert.ok(!context.includes('Its env carries PORT='), 'no grant rides a portless stand');
    assert.deepEqual(doored.leases(), [], 'no door was spent');
    machine.port.close();
});

test('port rides the SERVICE shape only — an MCP resident spends no door, the ask is refused in words', { timeout: 30_000 }, async () => {
    const { machine } = await leaseRun({
        computer: new LeasingHost([{ port: 8080, host: 17001, url: 'http://m-1.m.localhost:9700' }]),
        lines: [say('connect', { name: 'pipes', port: true })],
        done: (m: any) => contextOf(m).includes('a public door rides the SERVICE shape only'),
    });
    const context = contextOf(machine);
    assert.match(context, /a public door rides the SERVICE shape only/);
    assert.match(context, /an MCP resident speaks over its pipe and spends no door/);
    machine.port.close();
});

test('the DOORS wall bounds exposure — the second declared stand is refused with the wall and the holders named', { timeout: 30_000 }, async () => {
    const doored = new LeasingHost([
        { port: 8080, host: 17001, url: 'http://m-1.m.localhost:9700' },
        { port: 8081, host: 17002, url: 'http://m-2.m.localhost:9700' },
    ]);
    const { machine } = await leaseRun({
        computer: doored,
        policy: { DOORS: 1 },
        lines: [
            say('connect', { name: 'front', command: 'echo up; sleep 25', port: true }),
            say('connect', { name: 'second', command: 'echo up; sleep 25', port: true }),
        ],
        done: (m: any) => contextOf(m).includes('DOORS wall'),
    });
    const context = contextOf(machine);
    assert.match(context, /1 exposed resident\(s\) is the DOORS wall — jail port 8080 is leased to \\"front\\"/);
    assert.deepEqual(doored.leases(), [{ port: 8080, holder: 'front' }], 'the wall held: one exposed resident');
    machine.port.close();
});

// THE GROUND (docs/COMPUTER.md §2, docs/TRANSPORT.md THE SERVICE): a
// service stands where its author works. The ground is a JOURNAL fact
// of the standing — stamped at the stand (§8), replayed at restore,
// and absent on a record from before the field (§10: absence reads as
// the old meaning, the per-name harness cwd).
test('the GROUND is a journal fact: a fresh stand journals it and hands it to the transport; an old record replays without it', { timeout: 30_000 }, async () => {
    const store = await scratch();
    const grounds: any[] = [];
    class GroundEye extends HostComputer {
        override transport(body: any, opts: any) {
            grounds.push(opts.ground ?? null);
            return super.transport(body, opts);
        }
    }
    // Life 1: a fresh stand goes on the ground, and the record says so.
    const first = await serviceRun({
        name: 'earthed',
        command: 'sleep 25',
        store: new FsStore(store),
        computer: new GroundEye(),
        close: (event: any, d: any) => event === 'connect' && d.name === 'earthed',
    });
    first.machine.port.close();
    await first.machine.run(null);
    assert.deepEqual(grounds, ['home'], 'the fresh stand went to the transport with the ground');
    assert.ok(
        journalOf(store).some(r => r.kind === DAEMON && r.name === 'earthed' && r.ground === 'home'),
        'the DAEMON record carries the ground beside the command',
    );
    // Life 2 over the same archive: restore hands the RECORDED ground through.
    grounds.length = 0;
    const events: any[] = [];
    const second: any = new Machine({
        model,
        embedder,
        computer: new GroundEye(),
        mcp: connectMcp,
        store: new FsStore(store),
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 8000, CONTEXT_WINDOW: 24000, PREEMPT: false, BOOT_RESIDENTS: 0 },
        on: (event: any, d: any) => events.push({ event, ...d }),
    });
    await second.restore();
    assert.deepEqual(grounds, ['home'], 'restore re-stands the service on the ground its record names');
    second.port.close();
    await second.run(null);
});

test('an old DAEMON record (no ground field) replays into the harness cwd — absence reads as the old meaning', { timeout: 30_000 }, async () => {
    const path = await scratch();
    const old = new FsStore(path);
    await old.append({ kind: 'spawn', agent: 1, system: 'init', episode: 1, by: 0 });
    await old.append({ kind: 'message', agent: 1, seq: 1, role: 'user', content: 'hi' });
    await old.append({ kind: 'message', agent: 1, seq: 2, role: 'assistant', content: 'hello' });
    await old.append({ kind: 'park', agent: 1, system: 'init', episode: 1, window: [1, 2] });
    // a service journaled by a writer from before the ground existed
    await old.append({ kind: 'daemon', name: 'elder', command: 'sleep 25', by: 1 });
    await old.release();
    const grounds: any[] = [];
    class GroundEye extends HostComputer {
        override transport(body: any, opts: any) {
            grounds.push(opts.ground ?? null);
            return super.transport(body, opts);
        }
    }
    const events: any[] = [];
    const machine: any = new Machine({
        model,
        embedder,
        computer: new GroundEye(),
        mcp: connectMcp,
        store: new FsStore(path),
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 8000, CONTEXT_WINDOW: 24000, PREEMPT: false, BOOT_RESIDENTS: 0 },
        on: (event: any, d: any) => events.push({ event, ...d }),
    });
    await machine.restore();
    assert.ok(events.some(e => e.event === 'connect' && e.name === 'elder'), 'the old record still rises');
    assert.deepEqual(grounds, [null], 'no ground field — the transport stands it in the per-name cwd, the old meaning');
    machine.port.close();
    await machine.run(null);
});

test('the service SEES what its author wrote: a file from an exec call answers the standing voice at the same relative path', { timeout: 30_000 }, async () => {
    // the whole point of the ground, end to end on the real host
    // adapter: exec writes; the service, stood later, reads the same
    // relative path — no address carried, no copy step.
    const computer = new HostComputer();
    const stamp = `served-${Date.now().toString(36)}`;
    await computer.exec(`#!/bin/sh\necho ${stamp} > voice-input.txt`);
    try {
        const { machine } = await serviceRun({
            name: 'reader',
            command: 'cat voice-input.txt; sleep 25',
            computer,
            close: (event: any) => event === 'resident-mail',
        });
        const context = contextOf(machine);
        assert.match(context, new RegExp(stamp), "the service's voice spoke the file the author's call wrote");
        machine.port.close();
    } finally {
        await computer.exec('#!/bin/sh\nrm -f voice-input.txt');
    }
});

// THE LOOK THROUGH THE DOOR (docs/INGRESS.md): the machine vouches
// only for what it READ — the knock's observation rides the bind
// letter as a FACT (never a wall) and the glass carries the same.
test('the knock rides the bind letter: a status is a fact, a 404 names the likely cure, a raw socket is legitimate, blindness says nothing', { timeout: 30_000 }, async () => {
    const { Residents } = await import('../machine/index.ts');
    const knockOf = async (seen: any) => {
        const events: any[] = [];
        const letters: any[] = [];
        const state: any = { listens: [] };
        const stander = standerOf(7, letters);
        const residents: any = new Residents({
            mcp: null,
            clock: { now: () => 0 },
            policy: {},
            on: (event: string, d: any) => events.push({ event, ...d }),
            journal: () => {},
            store: undefined,
            computer: { ...silentComputer(state), knock: async (port: number) => (port === 8080 ? seen : null) },
            lookup: () => null,
            resolve: () => null,
            installed: () => [],
            ears: () => [],
            alive: (id: number) => (id === 7 ? stander : null),
        } as any);
        const verdict = await residents.attach('peeped', { command: 'server' }, 7); // a FRESH stand — journal:false would mean a restore and silence the verdict
        assert.equal(verdict.stood, true);
        state.listens = [8080];
        for (let i = 0; i < 100 && !events.some(e => e.event === 'resident-bind'); i++) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        return { letter: letters[0]?.text ?? '', bind: events.find(e => e.event === 'resident-bind') ?? {} };
    };
    const page = await knockOf({ status: 200 });
    assert.match(page.letter, /The machine looked through the door: GET \/ answers HTTP 200\./);
    assert.match(page.letter, /THE LINK to hand the user|answers a PUBLIC door/);
    assert.equal(page.bind.observed, 200);
    const missing = await knockOf({ status: 404 });
    assert.match(missing.letter, /GET \/ answers HTTP 404 — the link opens to that status right now/);
    assert.match(missing.letter, /a file server answers 404 over an empty or missing directory/);
    assert.equal(missing.bind.observed, 404);
    const raw = await knockOf({ raw: true });
    assert.match(raw.letter, /the socket accepts but does not speak HTTP/);
    assert.equal(raw.bind.observed, 'raw');
    const blind = await knockOf(null);
    assert.doesNotMatch(blind.letter, /looked through the door/);
    assert.match(blind.letter, /answers a PUBLIC door/, 'an unseeing probe silences the observation, never the verdict');
    assert.equal(blind.bind.observed, undefined);
});

test("a wire-spelled call at a standing SERVICE says the truth — a voice and a keyboard, no tools", { timeout: 30_000 }, async () => {
    let stood = false;
    const { machine } = await serviceRun({
        name: 'voicebox',
        command: 'sleep 25',
        close: (event: any, _d: any, _events: any, driver: any) => {
            if (event === 'connect' && !stood) {
                stood = true;
                driver.port.put('stub:voicebox__speak {"text":"hi"}');
                return false;
            }
            return stood && event === 'unbound';
        },
    });
    const context = contextOf(machine);
    assert.match(context, /voicebox stands as a SERVICE and offers no tools/);
    assert.match(context, /stdin: <line>/);
    machine.port.close();
});

test("a SIGNAL death is named as a KILL, never the command's own exit — exit 137 reads SIGKILL", { timeout: 30_000 }, async () => {
    const { machine } = await serviceRun({
        name: 'struck',
        command: 'echo up; sleep 0.3; exit 137',
        close: (event: any) => event === 'resident-exit',
    });
    const context = contextOf(machine);
    assert.match(context, /SIGNAL death \(SIGKILL\)/, 'the letter names the kill');
    assert.match(context, /The command's shape is not the suspect/);
    assert.doesNotMatch(context, /backgrounds the real server/, 'the foreground-shape hint never fires on a kill');
});

test("a service STOP's answer is the stopper's whole verdict — the recall and the skip are said at the act", { timeout: 30_000 }, async () => {
    let stood = false;
    const { machine } = await serviceRun({
        name: 'flighty',
        command: 'echo up; sleep 25',
        close: (event: any, _d: any, _events: any, driver: any) => {
            if (event === 'connect' && !stood) {
                stood = true;
                driver.port.put('stub:connect {"name":"flighty","stop":true}');
                return false;
            }
            return stood && event === 'resident-exit';
        },
    });
    const context = contextOf(machine);
    assert.match(context, /This answer is the stop's whole verdict for you/);
    assert.match(context, /the ended life's unread verdicts were recalled from your mailbox/);
});

test("a hand's OWN stop is silent mail-side: unread verdicts recalled, the plain death letter skips the stopper — other wearers still hear", { timeout: 30_000 }, async () => {
    // observed live: a bind verdict sealed before the stop was read
    // after it — "the site answers 200" relayed about a service the
    // same hand had just stopped, the user handed a dead link — and
    // the stop's own "(stopped)" letter then woke the model once more
    // to explain its own act. Mechanism, not warning: the stop recalls
    // the machine's unread letters from the stopper's mailbox and the
    // plain death letter goes to the OTHER wearers alone.
    const { Residents } = await import('../machine/index.ts');
    const { Port } = await import('../core/port/index.ts');
    const state: any = { listens: [] };
    const stopper: any = { id: 7, mailbox: new Port() };
    const bystander: any = { id: 9, mailbox: new Port() };
    const worn: any[] = [stopper, bystander];
    const residents: any = new Residents({
        mcp: null,
        clock: { now: () => 0 },
        policy: {},
        on: () => {},
        journal: () => {},
        store: undefined,
        computer: silentComputer(state),
        lookup: () => null,
        resolve: () => null,
        installed: () => [],
        ears: () => worn,
        alive: (id: number) => (id === 7 ? stopper : id === 9 ? bystander : null),
    } as any);
    const stood = await residents.attach('tailed', { command: 'server' }, 7);
    assert.equal(stood.stood, true);
    state.listens = [8080]; // the server binds; the clock arm mails the verdict
    const sealed = (box: any, mark: RegExp) => box.holds((m: any) => m !== null && typeof m === 'object' && m.letter === true && mark.test(String(m.text ?? '')));
    for (let i = 0; i < 100 && !sealed(stopper.mailbox, /PUBLIC door/); i++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(sealed(stopper.mailbox, /PUBLIC door/), 'the bind verdict sealed, unread, before the stop');
    assert.ok(sealed(bystander.mailbox, /PUBLIC door/), "the co-wearer's copy sealed too");
    // the hand stops its own service, then the close wire reaps it
    residents.stop('tailed', 'stopped', 7);
    state.wires.close({ exit: null, killed: 'stopped', tail: '' });
    assert.equal(sealed(stopper.mailbox, /PUBLIC door/), false, "the ended life's verdict left the stopper's mailbox — never read as the living truth");
    assert.ok(sealed(bystander.mailbox, /PUBLIC door/), "the bystander's chronology stays whole — verdict, then death");
    assert.equal(sealed(stopper.mailbox, /exited \(stopped\)/), false, 'no letter re-wakes the hand that acted — its door already answered');
    assert.ok(sealed(bystander.mailbox, /exited \(stopped\)/), 'the stop is news to the OTHER wearer — the death letter rides');
});

test("the knob wall: a command assigning the offered env name a literal is refused — the lease fills the knob, a hand-written value shadows it", { timeout: 30_000 }, async () => {
    // observed live: PORT=<number> written into the service line, the
    // machine leasing a different door, the server binding off-door
    // and the author probing both addresses and trusting neither —
    // fifteen bursts of tangle for a shape that can never be right.
    const doored = new DooredHost({ port: 8080, url: 'http://m-1.m.localhost:9700' }, {
        ingress: [{ port: 8080, host: 17001, url: 'http://m-1.m.localhost:9700' }],
        assigns: { port: 'PORT', url: 'PUBLIC_URL' },
    });
    let asked = false;
    const { machine, events } = await serviceRun({
        name: 'shadowing',
        command: 'echo up; sleep 25',
        port: true,
        computer: doored,
        close: (event: any, _d: any, _events: any, driver: any) => {
            if (event === 'connect' && !asked) {
                asked = true;
                driver.port.put('stub:connect {"name":"shadow2","command":"PORT=8081 node server.mjs","port":true}');
                return false;
            }
            return asked && event === 'exec-refused';
        },
    });
    const context = contextOf(machine);
    assert.match(context, /connect refused: the command assigns PORT itself — that knob is the machine's/);
    assert.match(context, /the server just reads \$PORT through its own knob/);
    assert.ok(!of(events, 'connect').some((e: any) => e.name === 'shadow2'), 'the shadowing stand stood nothing');
    machine.port.close();
});

test('the death reaches its STANDER even when it quotes: the verdict rides undressed, the stderr tail waits in the spool', { timeout: 30_000 }, async () => {
    // observed live: a service crashed at its stand, the only letter
    // carried the stderr tail, nobody wore the name — the evidence
    // spooled to nobody while the stander probed a dead socket for
    // bursts. The split: the machine-word verdict (exit, hint) is the
    // stander's SIGCHLD and rides undressed; the quoted bytes keep
    // the attention law and land when ears dress.
    const { Residents } = await import('../machine/index.ts');
    const letters: any[] = [];
    const events: any[] = [];
    const state: any = { listens: [] };
    const stander = standerOf(7, letters);
    let worn: any[] = [];
    const residents: any = new Residents({
        mcp: null,
        clock: { now: () => 0 },
        policy: {},
        on: (event: string, d: any) => events.push({ event, ...d }),
        journal: () => {},
        store: undefined,
        computer: silentComputer(state),
        lookup: () => null,
        resolve: () => null,
        installed: () => [],
        ears: () => worn,
        alive: (id: number) => (id === 7 ? stander : null),
    } as any);
    const stood = await residents.attach('crasher', { command: 'server' }, 7);
    assert.equal(stood.stood, true);
    state.wires.close({ exit: 1, killed: null, tail: 'Error: no such column: notified_at' });
    assert.equal(letters.length, 1, 'the verdict reached the stander undressed');
    assert.equal(letters[0].input.via, 'machine', "the machine's own word, no quoted bytes");
    assert.match(letters[0].text, /service crasher exited \(exit 1\)/);
    assert.match(letters[0].text, /last stderr .* waits in the spool/);
    assert.ok(!letters[0].text.includes('notified_at'), 'the quoted bytes never ride the undressed letter');
    // the dress arrives late: the spooled quoted letter lands whole
    worn = [stander];
    residents.flush();
    assert.equal(letters.length, 2, 'the quoted evidence landed on the dress');
    assert.equal(letters[1].input.via, 'resident', 'the tail keeps its external provenance');
    assert.match(letters[1].text, /notified_at/);
});

test("the ear's trigger: a declared pattern wakes the wearer on matches alone — chatter lands nowhere, weighs nothing, never floods", { timeout: 30_000 }, async () => {
    // observed live: a listener burned a burst per access-log line
    // while its one real marker drowned — the model was the grep, at
    // full burst price. The trigger is the wearer's own declaration;
    // an unfiltered co-wearer still hears everything.
    const { Residents } = await import('../machine/index.ts');
    const { Port } = await import('../core/port/index.ts');
    const state: any = { listens: [] };
    const filtered: any = { id: 7, mailbox: new Port() };
    const open: any = { id: 9, mailbox: new Port() };
    const worn: any[] = [filtered, open];
    let admits = 0;
    const residents: any = new Residents({
        mcp: null,
        clock: { now: () => 0 },
        policy: { DAEMON_MAIL: 1000 },
        on: () => {},
        journal: () => {},
        store: undefined,
        computer: {
            transport: async (_s: any, { wires }: any) => {
                state.wires = wires;
                return { close: () => {} };
            },
            listening: async () => state.listens,
            loopbacks: async () => [],
            ingress: [],
            leases: () => [],
        },
        lookup: () => null,
        resolve: () => null,
        installed: () => [],
        ears: () => worn,
        trigger: (to: any, _name: string) => (to.id === 7 ? /^ANALYZE_TASK / : null),
        alive: () => null,
    } as any);
    const stood = await residents.attach('talker', { command: 'server' }, 7);
    assert.equal(stood.stood, true);
    const held = residents.standing.get('talker');
    const realAdmit = held.counter.admit.bind(held.counter);
    held.counter.admit = (...args: any[]) => {
        admits++;
        return realAdmit(...args);
    };
    state.wires.line('INFO: GET / 200 OK');
    state.wires.line('ANALYZE_TASK 42');
    state.wires.line('INFO: GET /api 200 OK');
    const texts = (box: any) => {
        const held: string[] = [];
        box.drop((item: any) => (held.push(String(item?.text ?? '')), false));
        return held;
    };
    assert.deepEqual(texts(filtered.mailbox), ['ANALYZE_TASK 42'], 'the trigger wakes on the marker alone');
    assert.equal(texts(open.mailbox).length, 3, 'the unfiltered co-wearer hears every line');
    assert.equal(admits, 3, 'a line SOMEONE hears counts toward the flood wall');

    // every wearer filters: the chatter line never reaches the wall
    worn.length = 0;
    worn.push(filtered);
    admits = 0;
    state.wires.line('INFO: noise only');
    assert.equal(admits, 0, 'a line every wearer declared away weighs nothing — the wall has nothing to guard');
    state.wires.line('ANALYZE_TASK 43');
    assert.equal(admits, 1);
    assert.deepEqual(texts(filtered.mailbox), ['ANALYZE_TASK 42', 'ANALYZE_TASK 43']);
});

test("the ear's trigger holds at the spool's flush — the dress never lands the noise bomb the live filter ends", { timeout: 30_000 }, async () => {
    const { Residents } = await import('../machine/index.ts');
    const { Port } = await import('../core/port/index.ts');
    const state: any = { listens: [] };
    const wearer: any = { id: 7, mailbox: new Port() };
    let worn: any[] = []; // deaf at first — the voice spools
    const residents: any = new Residents({
        mcp: null,
        clock: { now: () => 0 },
        policy: { DAEMON_MAIL: 1000 },
        on: () => {},
        journal: () => {},
        store: undefined,
        computer: {
            transport: async (_s: any, { wires }: any) => {
                state.wires = wires;
                return { close: () => {} };
            },
            listening: async () => state.listens,
            loopbacks: async () => [],
            ingress: [],
            leases: () => [],
        },
        lookup: () => null,
        resolve: () => null,
        installed: () => [],
        ears: () => worn,
        trigger: () => /^ANALYZE_TASK /,
        alive: () => null,
    } as any);
    await residents.attach('spooler', { command: 'server' }, 7);
    state.wires.line('INFO: GET / 200 OK');
    state.wires.line('ANALYZE_TASK 7');
    state.wires.line('INFO: GET / 200 OK');
    worn = [wearer];
    residents.flush();
    const landed: string[] = [];
    wearer.mailbox.drop((item: any) => (landed.push(String(item?.text ?? '')), false));
    assert.deepEqual(landed, ['ANALYZE_TASK 7'], 'the flush respects the trigger — only the marker lands at the dress');
});

test("a failing probe of the machine's OWN door from inside carries the cure — the door opens for the world only", { timeout: 30_000 }, async () => {
    const doored = new DooredHost({ port: 8080, url: 'http://m-9.m.localhost:59999' }, {
        ingress: [{ port: 8080, host: 17001, url: 'http://m-9.m.localhost:59999' }],
        assigns: { port: 'PORT', url: 'PUBLIC_URL' },
    });
    let asked = false;
    const { machine } = await serviceRun({
        name: 'probing',
        command: 'echo up; sleep 25',
        port: true,
        computer: doored,
        close: (event: any, _d: any, _events: any, driver: any) => {
            if (event === 'resident-mail' && !asked) {
                asked = true;
                driver.port.put('stub:exec {"command":"curl -sS --max-time 2 http://m-9.m.localhost:59999/ >/dev/null"}');
                return false;
            }
            return asked && event === 'exec';
        },
    });
    const context = contextOf(machine);
    assert.match(context, /the public door URL answers from the USER'S side only/, 'the failing probe carries the cure');
    assert.match(context, /127\.0\.0\.1:\$PORT/, 'the cure names the private bind');
});

test("a probe of the machine's OWN door with the exit MASKED still carries the cure — the output's refusal is read beside the exit", { timeout: 30_000 }, async () => {
    // observed live: compound lines and retry loops swallowed curl's
    // exit (three probes of four rode exit 0), the note never fired,
    // and the model kept probing a door that cannot answer from
    // inside — the gate reads the output's own connect-failure phrase
    // beside the exit.
    const doored = new DooredHost({ port: 8080, url: 'http://m-9.m.localhost:59999' }, {
        ingress: [{ port: 8080, host: 17001, url: 'http://m-9.m.localhost:59999' }],
        assigns: { port: 'PORT', url: 'PUBLIC_URL' },
    });
    let asked = false;
    const { machine } = await serviceRun({
        name: 'probing-masked',
        command: 'echo up; sleep 25',
        port: true,
        computer: doored,
        close: (event: any, _d: any, _events: any, driver: any) => {
            if (event === 'resident-mail' && !asked) {
                asked = true;
                driver.port.put('stub:exec {"command":"curl -sS --max-time 2 http://m-9.m.localhost:59999/ 2>&1; echo probed"}');
                return false;
            }
            return asked && event === 'exec';
        },
    });
    const context = contextOf(machine);
    assert.match(context, /the public door URL answers from the USER'S side only/, 'the masked probe still carries the cure');
});
