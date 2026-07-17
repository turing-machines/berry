import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { CALL_TIMEOUT as DEFAULT_TIMEOUT, CALL_TIMEOUT_MAX as DEFAULT_TIMEOUT_MAX, CALL_OUTPUT as DEFAULT_OUTPUT, escapes, lineDecoder, shebangHint } from '../../core/computer/index.ts';
import type { ExecResult, ExecOptions, TransportWires, VolumeEntry } from '../../core/computer/index.ts';
import type { Keyring } from '../../core/secret/index.ts';
import { readBlob } from '../std/index.ts';
import { DiskProjection } from '../std/index.ts';

// The operator's walls: env overrides the pure defaults (core reads no
// env). Exposed on the adapter's surface — the machine honors the
// mounted hardware's numbers, never reads the environment itself.
export const CALL_TIMEOUT = Number(process.env.CALL_TIMEOUT ?? DEFAULT_TIMEOUT);
export const CALL_TIMEOUT_MAX = Number(process.env.CALL_TIMEOUT_MAX ?? DEFAULT_TIMEOUT_MAX);
export const CALL_OUTPUT = Number(process.env.CALL_OUTPUT ?? DEFAULT_OUTPUT);

const BYTE_GUARD = 4 * 1024 * 1024;
// A resident's message may be large (a tool result), but an UNTERMINATED
// frame must not grow memory forever — the MCP stdio default guards at
// 10 MB. A frame past it is a faulting server; the buffer is cleared.
const MESSAGE_MAX = 10 * 1024 * 1024;

// The keyring at the exec boundary (core/secret — the wall's shape,
// SECURITY.md): every provisioned secret rides every call's env by
// NAME, resolved at the point of use. The value crosses from the
// broker straight into the call — never through M, never onto the
// journal; a tool simply reads $NAME. This channel cannot be built on
// the machine (the self-sufficiency test): every door path lands on the trajectory,
// and the archive is forever (§10) — a key the model must SPEAK to
// hand to a tool is a key journaled for
// eternity. All names, every call — a PC's programs read whatever
// environment its OS grants; the names are honest machine state
// (/machine lists them), the values never are.
async function unlock(secrets: any) {
    const held: Record<string, any> = {};
    for (const name of secrets?.names ?? []) {
        const value = await secrets.get(name);
        if (value !== undefined) held[name] = value;
    }
    return held;
}

// The host adapter: the host subprocess. Isolation = the OS process
// boundary + env cleared to the minimum that lets #!/usr/bin/env work
// + the fuses. A REAL boundary but NOT a jail: model-authored code
// runs on the operator's own machine — the risk is named, not hidden
// (docs/COMPUTER.md §7). It mounts by default — a machine that cannot
// execute confuses more than it protects — and COMPUTER=off is the
// operator's way to detach it. The jailed adapters (container,
// microVM, remote runner) change the medium, never the contract.
//
// The GROUND (docs/COMPUTER.md §2): every anonymous call runs in ONE
// persistent home directory — processes die with the call, files live
// on the ground. The call's machine artifacts (the body script, the
// farm's bin/) stay out of the model's sight where they can (the body
// rides a per-call side dir); the farm roots bin/ and mnt/ are the
// machine's own on any workspace (adapters/std projection — planted
// per call, refcounted, torn down).
export class HostComputer {
    timeout = CALL_TIMEOUT; // the adapter's own walls, on its surface
    timeoutMax = CALL_TIMEOUT_MAX; // how far one call's OWN `timeout` ask is honored
    output = CALL_OUTPUT;
    // the content plane's host-side spelling: the host has no jail to
    // bind a view into, so the plane's real directory IS the address
    cas = join(tmpdir(), 'ratchet-cas');
    // the ground's host-side spelling — one home for every call and
    // service, persistent for the OS tmpdir's life; also $HOME in
    // every call's env (one home, the docker adapter's exact stance)
    ground = join(tmpdir(), 'ratchet-home');
    // The adapter's PHYSICS on its surface — /machine says it verbatim,
    // so the model plans with the world instead of probing it. A dial's
    // truth rides the surface only when the dial bends the world: the
    // default surface stays the exact prose the teaching stands on.
    get shape() {
        const base =
            'The host computer: every run works on the GROUND — one persistent home directory (also $HOME): files written there stay across runs (keep projects in subdirectories, like any home); the call\'s whole process tree still dies at its end (a backgrounded server is reaped; a program that must keep running stands through connect, a SERVICE). The host filesystem is real — absolute paths reach it and persist. An explicit mount answers at mnt/<name> on the ground, for that call alone; a blob mounted by ref also stands read-only on the content plane.';
        const wire =
            this.#selfWire === null
                ? ''
                : ' THE MODEL WIRE RIDES THE ENV: every call\'s and resident\'s env carries the machine\'s own model socket ready-made — base URL and key under both common base-URL conventions — so a program you author calls the machine\'s model from its OWN code (an image rides the request: the machine\'s eyes), and a foreign harness dials the machine instead of a vendor; the crossing lands on the journal\'s foreign plane and spends the machine\'s wallet. One model call inside a program needs NO listener agent around it — lookup("build-skill") is the choosing. The env IS the credential: no vendor account, no sign-in flow, no keyring entry stands behind it — never ask the user for a model key, and never send a program to a vendor\'s sign-in, while this wire stands.';
        return `${base}${wire}`;
    }
    #secrets;
    #projection = new DiskProjection(join(tmpdir(), 'ratchet-cas'));
    // The machine's OWN harness socket (COMPUTER_SELF_WIRE): when armed,
    // every call's and service's env carries the model wire pointed BACK
    // at the machine, so a foreign harness stood as a service dials the
    // machine's /v1/messages (the foreign plane, the machine's wallet)
    // instead of a vendor. On the host executor the socket is directly
    // reachable (127.0.0.1) — no jail, no gateway hop. Off by default.
    #selfWire: string | null = null;
    #selfWireKey: string | null = null;

    // Both wire faces the socket answers: the Anthropic Messages base (the
    // SDK appends /v1/messages) and the OpenAI base (the SDK appends
    // /chat/completions, so it carries /v1). A foreign harness on EITHER
    // format dials the machine and runs on its own model. A SERVICE's
    // env carries the /w/<name> attribution prefix — the machine wrote
    // this env, so every model call the worker makes arrives already
    // naming its worker (its own foreign plane at the socket); a bare
    // call's env stays the anonymous base.
    #selfWireNames(name?: string): Record<string, string> {
        if (this.#selfWire === null) return {};
        const bare = this.#selfWire.replace(/\/+$/, '');
        const base = name !== undefined && name !== '' ? `${bare}/w/${encodeURIComponent(name)}` : bare;
        return {
            ANTHROPIC_BASE_URL: base,
            OPENAI_BASE_URL: `${base}/v1`,
            ...(this.#selfWireKey !== null ? { ANTHROPIC_API_KEY: this.#selfWireKey, OPENAI_API_KEY: this.#selfWireKey } : {}),
        };
    }

    constructor({ secrets, timeout, timeoutMax, output, selfWire, selfWireKey }: { secrets?: Keyring | null; timeout?: number; timeoutMax?: number; output?: number; selfWire?: string; selfWireKey?: string } = {}) {
        this.#secrets = secrets ?? null;
        if (timeout !== undefined) this.timeout = timeout;
        if (timeoutMax !== undefined) this.timeoutMax = timeoutMax;
        if (output !== undefined) this.output = output;
        const wire = selfWire ?? process.env.COMPUTER_SELF_WIRE;
        this.#selfWire = wire === undefined || wire === '' ? null : wire;
        const wireKey = selfWireKey ?? process.env.COMPUTER_SELF_WIRE_KEY;
        this.#selfWireKey = wireKey === undefined || wireKey === '' ? null : wireKey;
    }

    // The keyring's NAMES on the adapter surface (like timeout and
    // output): the machine honors the mounted hardware and never
    // reads an environment or a broker itself — /machine prints this.
    get keyring() {
        return this.#secrets?.names ?? [];
    }

    // Read a produced file's bytes back off the host, out of band from any
    // call's output budget — the OUTPUT twin of mount. The host FS is the
    // operator's real machine (call's own doctrine: reach real files by
    // absolute path), so any path this process can read is fair; the shared
    // guts (the size cap, the extension's guess, the cause-named miss —
    // adapters/std readBlob) hold the walls, and the door quotes the cause.
    read(path: string): Promise<{ data: string; media_type: string } | { error: string }> {
        return readBlob(path);
    }

    async exec(body: string, { args = [], stdin = '', timeout = CALL_TIMEOUT, volume = [] }: ExecOptions = {}): Promise<ExecResult> {
        // The body goes to a machine-side script file and runs under its
        // own shebang — the kernel's dispatch-by-content, not a
        // simulation of it. The call WORKS on the ground: files persist
        // there — the file/process law, docs/COMPUTER.md §2; the script
        // rides a per-call side dir that dies with the call.
        const dir = await mkdtemp(join(tmpdir(), 'ratchet-call-'));
        await mkdir(this.ground, { recursive: true });
        const started = Date.now();
        const { child, unfarm } = await this.#spawnBody(dir, body, args, volume, { farm: true, cwd: this.ground });
        try {
            return await new Promise<ExecResult>(resolve => {
                const out: any[] = [];
                const err: any[] = [];
                let bytes = 0;
                let killed: any = null;
                let done = false;
                const finish = (exit: any) => {
                    if (done) return;
                    done = true;
                    clearTimeout(fuse);
                    // A call's world dies with it — PROCESSES included: what
                    // the body left running in its own group (a nohup'd
                    // server, a disowned loop) is reaped at the call's end
                    // and COUNTED, so the answer says it (§5) and the door
                    // points at connect — the resident is the one standing
                    // shape, by physics, not by teaching. (A leaker that
                    // called setsid() itself escapes the group — the named
                    // residual; the jail's session reap covers it there.)
                    void groupSurvivors(child.pid!).then(leaked => {
                        if (leaked > 0) killGroup(child, 'SIGKILL');
                        resolve({
                            out: Buffer.concat(out).toString(),
                            err: Buffer.concat(err).toString(),
                            exit,
                            ms: Date.now() - started,
                            killed,
                            ...(leaked > 0 ? { leaked } : {}),
                        });
                    });
                };
                const kill = (why: any) => {
                    killed ??= why;
                    killGroup(child, 'SIGKILL');
                };
                const fuse = setTimeout(() => kill('timeout'), timeout);
                const collect = (sink: any) => (chunk: any) => {
                    sink.push(chunk);
                    bytes += chunk.length;
                    if (bytes > BYTE_GUARD) kill('flood');
                };
                child.stdout.on('data', collect(out));
                child.stderr.on('data', collect(err));
                // A spawn fault (the interpreter itself missing) is the
                // executor's failure, exit null — the error text rides
                // verbatim as stderr, with the diagnosis a bare ENOENT
                // hides: the script exists (we just wrote it), so the
                // #! line's interpreter is what the kernel cannot find.
                child.on('error', e => {
                    if (err.length === 0) {
                        // A shebang whose SHAPE dooms it (bare name, relative
                        // path, CRLF) is named exactly by the doctor; an
                        // absolute path that simply is not there falls to the
                        // general note (the script exists — we just wrote it —
                        // so the #! interpreter is the miss).
                        const shape = shebangHint(body);
                        const said =
                            (e as any).code === 'ENOENT'
                                ? shape !== null
                                    ? `${String(e)} — ${shape}`
                                    : `${String(e)} — the script exists; its #! interpreter was not found. Check the first line (path, and CRLF line endings break it).`
                                : String(e);
                        err.push(Buffer.from(said));
                    }
                    finish(null);
                });
                child.on('close', code => finish(killed ? null : code));
                child.stdin.on('error', () => {}); // a body that never reads stdin EPIPEs; not a fault
                child.stdin.end(stdin);
            });
        } finally {
            // the farm dies with its call — the projection's own law;
            // the side dir (the body script) goes whole
            await unfarm().catch(() => {});
            await rm(dir, { recursive: true, force: true });
        }
    }

    // A resident's volume is its own working set for its whole life —
    // written plainly, never farmed (the resident owns it). The wall
    // here only refuses an escape from the call's world.
    async #mount(dir: any, volume: any) {
        for (const entry of volume) {
            if (escapes(entry?.path)) continue;
            const file = join(dir, entry.path);
            await mkdir(dirname(file), { recursive: true });
            await writeFile(file, entry.encoding === 'base64' ? Buffer.from(entry.data, 'base64') : entry.data, {
                mode: entry.mode ?? 0o600,
            });
        }
    }

    // The spawn prelude both doors share — the ONE home of the three
    // invariants that wall model-authored code: the body runs mode 0o700
    // from a machine-side script file (dispatch-by-content, the kernel's own #!
    // honored, never simulated); bin/ rides the TAIL of the PATH — the
    // world's own binaries answer first, the registry EXTENDS the world
    // and never silently replaces it (a record named like a system
    // binary — git, python — must not brick every later call: GitPython
    // asking `git version` and finding a recorded MCP bridge is a
    // recursion bomb, observed live), while the keyring rides beside it
    // BY NAME with PATH composed LAST, so no secret name can shadow it;
    // and the process is its own DETACHED group, so a fuse kills the whole
    // tree. exec wraps this in a time fuse and output guards, transport in
    // the MCP framing — but the wall is one wall, written once (an
    // invariant duplicated is an invariant that drifts on one door only).
    async #spawnBody(dir: string, body: string, args: string[], volume: VolumeEntry[], { farm = false, cwd = dir, wire }: { farm?: boolean; cwd?: string; wire?: string } = {}) {
        const script = join(dir, 'body');
        await writeFile(script, body, { mode: 0o700 });
        // a CALL's volume is a farm (per-call, torn down at the call's
        // end), planted where the call WORKS — the ground — so mnt/
        // answers relative to the cwd; a RESIDENT's is its own working
        // set, written plainly into its harness dir
        const unfarm = farm ? await this.#projection.plant(cwd, volume) : (await this.#mount(dir, volume), async () => {});
        const held = { ...(await unlock(this.#secrets)), ...this.#selfWireNames(wire) };
        // The channel is unbuffered by convention: a block-buffered
        // stdout starves the wire — a standing interpreter's lines batch
        // at the runtime's buffer size and letters arrive minutes late
        // (the voice), a handshake answer sits unsent (the protocol),
        // and a killed call's partial output dies in the buffer.
        // Interpreters honoring the ecosystem's PYTHONUNBUFFERED are
        // safe by default; a compiled body still owns its own flush.
        // HOME is the ground — one home for every call and resident
        // (the docker adapter's exact stance), so caches persist and
        // tools that need a home find the machine's own, never the
        // operator's.
        const child = spawn(script, args, {
            cwd,
            env: { ...held, HOME: this.ground, PYTHONUNBUFFERED: '1', PATH: `${process.env.PATH}:${join(farm ? cwd : dir, 'bin')}` },
            detached: true,
        });
        return { child, unfarm };
    }

    // The transport — the contract's optional half (core/computer): a
    // body runs DETACHED as a standing process; its stdout is the pipe,
    // in the dialect the wires declare — wires.message: newline-delimited
    // JSON-RPC (MCP's stdio framing), each complete line de-framed and
    // JSON-parsed into one inbound message; wires.line: the VOICE, each
    // complete stdout line delivered verbatim (a service speaks lines,
    // not protocol). Its stdin takes framed messages out (a voice pipe
    // simply never receives one). Death reported once. The harness dir
    // (ratchet-daemon-<name> — the body, the bin/ mount, a cursor file)
    // is the name's own and persists across starts (the body is
    // rewritten fresh each start, so the CURRENT version always runs);
    // the resident STANDS there too unless opts.ground names the GROUND
    // — a SERVICE's cwd is the same home every call works in, so what
    // the author wrote it serves (docs/COMPUTER.md §2; an old DAEMON
    // record without the field replays into the harness cwd — §10). No
    // time fuse: a resident outlives one; the fuses are the message cap
    // here and the machine's walls (quota, notify rate). close() takes
    // the whole process group.
    async transport(body: string, { name, args = [], volume = [], ground = null, wires }: { name: string; args?: string[]; volume?: VolumeEntry[]; ground?: string | null; wires: TransportWires }) {
        const dir = join(tmpdir(), `ratchet-daemon-${name}`);
        await mkdir(dir, { recursive: true });
        const stand = typeof ground === 'string' && ground !== '' ? this.ground : dir;
        if (stand !== dir) await mkdir(stand, { recursive: true });
        const { child } = await this.#spawnBody(dir, body, args, volume, { cwd: stand, wire: name });
        // The wires arrived as spawn arguments — the consumer is wired
        // before the child can print, so nothing here buffers against a
        // race (core/computer names the contract's reason). A killed
        // resident emits no more messages: its last words are dead words.
        let killed: any = null;
        let done = false;
        // The stdio framing: complete lines over the shared line framer
        // (core/computer lineDecoder — the ONE decode both transports
        // share, correct across a multibyte character split by a chunk
        // boundary; a per-chunk `String(chunk)` would decode each chunk
        // alone and rot any non-ASCII on the seam). A protocol pipe
        // JSON-parses each line into one message — a line that fails to
        // parse is not a message (a server leaking non-MCP text to
        // stdout) and is dropped, never crashes the wire. A voice pipe
        // delivers every complete line verbatim: a service's stdout IS
        // its payload, nothing here may drop it. An unterminated frame
        // past MESSAGE_MAX is a faulting process — the held buffer is
        // cleared.
        const voice = typeof wires.line === 'function';
        const frames = lineDecoder();
        const feed = (chunk: any) => {
            if (done || killed !== null) return;
            for (const line of frames.push(chunk)) {
                if (line.length === 0) continue;
                if (voice) {
                    wires.line!(line);
                    continue;
                }
                let msg: any;
                try {
                    msg = JSON.parse(line);
                } catch {
                    continue; // not a message — a stray stdout line, dropped
                }
                wires.message?.(msg);
            }
            if (frames.pending > MESSAGE_MAX) frames.reset();
        };
        // The stderr tail — the death letter's evidence: the last words
        // only, a ring over chunks (a chatty resident must not hold its
        // whole complaint history in memory). stderr is MCP's log channel.
        // Its own streaming decoder: the tail is raw chars, not lines, so
        // it does not ride the line framer — but the same multibyte truth
        // holds, decode across chunks (stream: true), never per-chunk, or
        // a split character rots the death letter.
        const errText = new TextDecoder();
        let tail = '';
        child.stdout.on('data', feed);
        // stderr activity is also a SIGN OF LIFE (wires.pulse): many
        // servers announce their bind there and say nothing on stdout —
        // the bind inspection must not go blind on stdout silence.
        child.stderr.on('data', chunk => {
            tail = (tail + errText.decode(chunk, { stream: true })).slice(-2000);
            if (!done && killed === null) wires.pulse?.();
        });
        // the adapter's own early beats — a server that binds silently
        // (no stdout, no stderr) still draws the eyes a moment later
        for (const beat of [1200, 4000]) {
            const tick = setTimeout(() => {
                if (!done && killed === null) wires.pulse?.();
            }, beat);
            if (typeof tick.unref === 'function') tick.unref();
        }
        const finish = (code: any) => {
            if (done) return;
            done = true;
            // The resident's death must not orphan its children: whatever
            // the body left running dies with it (a self-backgrounding
            // start script's server would otherwise outlive its service
            // and squat the port). The standing shape is the resident
            // itself, never its escapees — best-effort on an empty group.
            killGroup(child, 'SIGKILL');
            wires.close({ exit: code, killed, tail: tail.trim() });
        };
        child.on('error', e => {
            const shape = shebangHint(body);
            tail = tail || ((e as any).code === 'ENOENT' ? `${String(e)} — ${shape ?? 'the #! interpreter was not found'}` : String(e));
            finish(null);
        });
        child.on('close', code => finish(killed !== null ? null : code));
        // The wire's inbound half stays OPEN — the machine frames messages
        // onto it (send below). A server that never reads stdin EPIPEs;
        // not a fault, exec's precedent.
        child.stdin.on('error', () => {});
        return {
            // where the resident STANDS — the ground when it was asked
            // for (a service serving its author's files), the harness
            // dir otherwise; the answer says it verbatim
            cwd: stand,
            send: (message: any) => {
                if (done || killed !== null || !child.stdin.writable) return;
                child.stdin.write(JSON.stringify(message) + '\n');
            },
            // The duplex's inbound half — one RAW line typed onto the
            // standing process's stdin (reading a standing process is
            // mail, writing it is this). The trailing newline is
            // supplied when missing: a line-reading loop (a REPL's
            // read) never sees an unterminated line.
            write: (text: string) => {
                if (done || killed !== null || !child.stdin.writable) return;
                child.stdin.write(text.endsWith('\n') ? text : `${text}\n`);
            },
            // The MCP shutdown sequence: close stdin (let a graceful
            // server exit), SIGTERM the group, then a SIGKILL backstop —
            // the report belongs to the close wire alone (child.on close).
            close: (cause: any) => {
                killed ??= cause ?? 'stopped';
                try {
                    child.stdin.end();
                } catch {
                    /* already gone */
                }
                killGroup(child, 'SIGTERM');
                const backstop = setTimeout(() => killGroup(child, 'SIGKILL'), 2000);
                if (typeof backstop.unref === 'function') backstop.unref();
            },
        };
    }
}

// Signal the whole process GROUP (the spawn was detached into its own):
// the fuse takes the tree, not just the leader — a shell that forked
// children would otherwise orphan them. A group already gone is not a
// fault: every caller is best-effort by construction, so the throw is
// swallowed HERE, once, instead of in a try/catch at every caller.
function killGroup(child: any, signal: any) {
    try {
        process.kill(-child.pid!, signal);
    } catch {
        /* already gone */
    }
}

// How many processes of the call's group still stand at its end — the
// leaked count the reap reports. pgrep -g answers on Linux and BSD/mac
// alike; a missing pgrep or an empty group reads as zero (best-effort:
// the reap is a wall, the COUNT is glass).
function groupSurvivors(pgid: number): Promise<number> {
    return new Promise(resolve => {
        execFile('pgrep', ['-g', String(pgid)], (error: any, stdout: any) => {
            if (error && !stdout) return resolve(0);
            resolve(
                String(stdout ?? '')
                    .split('\n')
                    .map(line => Number(line.trim()))
                    .filter(pid => Number.isInteger(pid) && pid > 0).length,
            );
        });
    });
}
