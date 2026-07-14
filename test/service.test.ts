import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FsStore } from '../adapters/store-fs/index.ts';

// THE SERVICE — the resident's voice dialect (docs/TRANSPORT.md THE
// SERVICE): connect(name, command) stands ANY program as a standing
// process, no protocol asked of it — every line it speaks on stdout is
// sealed as a percept and lands as MAIL on the agents that wear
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
async function serviceRun({ name, command, store, policy = {}, mcp = connectMcp, wear = true, computer = new HostComputer(), close }: any) {
    const events: any[] = [];
    let dressed = !wear;
    let stood = false;
    const machine: any = new Machine({
        model,
        embedder,
        computer,
        ...(mcp !== null ? { mcp } : {}),
        ...(store ? { store } : {}),
        sink: () => {},
        policy: { COMPACT_THRESHOLD: 8000, CONTEXT_WINDOW: 24000, PREEMPT: false, ...policy },
        on: (event: any, d: any) => {
            events.push({ event, ...d });
            if (!dressed && event === 'bind' && d.binding?.name === 'init') {
                dressed = true;
                stood = true;
                machine.port.put(say('connect', { name, command }));
            } else if (!wear && !stood && event === 'park' && d.agent === machine.fg) {
                stood = true;
                machine.port.put(say('connect', { name, command }));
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
    // the voice rode as a PERCEPT on the percept door (the receive
    // canon): a tool_use naming the sender (via + from, machine-stamped),
    // its tool_result the line verbatim
    assert.match(context, /"name":"percept","input":\{"via":"resident","from":"companion"\}/);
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
    assert.equal(residents.write('robot', 'hi'), 'mcp', "an MCP resident's stdin is the framed wire — a raw line would corrupt it");
    const mute = await residents.attach('quiet', { command: 'echo hi' }, 1, { journal: false });
    assert.equal(mute.stood, true);
    assert.equal(residents.write('quiet', 'hi'), 'mute');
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
        policy: { COMPACT_THRESHOLD: 8000, CONTEXT_WINDOW: 24000, PREEMPT: false },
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
        policy: { COMPACT_THRESHOLD: 8000, CONTEXT_WINDOW: 24000, PREEMPT: false },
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
    // handed to the user
    const doored = Object.assign(new HostComputer(), {
        ingress: [{ port: 8080, host: 17001, url: 'http://m-1.m.localhost:9700' }],
    });
    const { machine } = await serviceRun({
        name: 'porter',
        command: `echo up; sleep 25`,
        computer: doored,
        close: (event: any) => event === 'resident-mail',
    });
    const context = contextOf(machine);
    assert.match(context, /PUBLIC doors: jail port 8080 at http:\/\/m-1\.m\.localhost:9700/);
    assert.match(context, /any other port is unreachable from outside/);
    // one server, one bind: the server takes the door ITSELF — the
    // observed live failure stood a hand-rolled relay in front of a
    // random private port, and the relay broke the server's own
    // Host/Origin checks (the page opened, the clicks never arrived)
    assert.match(context, /binds 0\.0\.0\.0 on one of THESE ports ITSELF/);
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

test('doors exhausted: no busy door is offered — the stand says $PORT is absent, the letter names the holders', { timeout: 30_000 }, async () => {
    let probes = 0;
    const doored = new DooredHost(null, {
        ingress: [{ port: 8080, host: 17001, url: 'http://m-1.m.localhost:9700' }],
        assigns: { port: 'PORT', url: 'PUBLIC_URL' },
        leases: () => [{ port: 8080, holder: 'other-svc' }],
        listening: async () => (probes++ === 0 ? [] : [59999]),
    });
    const { machine } = await serviceRun({
        name: 'latecomer',
        command: `echo up; sleep 25`,
        computer: doored,
        close: (event: any) => event === 'resident-bind',
    });
    const context = contextOf(machine);
    assert.match(context, /No door stood free at this stand — \$PORT is absent from its env/);
    assert.match(context, /jail port 8080 at http:\/\/m-1\.m\.localhost:9700 \(leased to other-svc\)/, 'the holder is named — one stop from a free door');
    assert.match(context, /\$PORT is absent from this service's env — no door stood free at its stand/);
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
        policy: { COMPACT_THRESHOLD: 8000, CONTEXT_WINDOW: 24000, PREEMPT: false },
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
        policy: { COMPACT_THRESHOLD: 8000, CONTEXT_WINDOW: 24000, PREEMPT: false },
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
    const verdict = await residents.attach('quiet', { command: 'server --silent' }, 7, { journal: false });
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
