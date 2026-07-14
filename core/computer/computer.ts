import { charsMeter } from '../meter/index.ts';
import { blobHash } from '../blob/index.ts';
import { isCode } from '../registry/index.ts';
import { CALL_OUTPUT } from './port.ts';
import type { ExecResult } from './port.ts';
// The computer — the second executor (docs/COMPUTER.md).
//
// The computer is what stands behind exec: a deterministic executor
// outside the model that runs commands — whatever the mounted adapter
// fronts (the host today, a container or a remote runner later; the
// machine is blind to which). The pair with the port reads true: the
// port is the door to the human's world, exec is the door to the
// computer's — with two ways through it:
//
//   command — the model writes a command (a shell line, or a whole
//             script under its own #! first line) and it runs, directly.
//   name    — a recorded tool executes: the registry resolves the name
//             exactly like lookup, and the logged #! body runs. A tool
//             is just commands with a name and a version.
//
// The computer is stateless hardware, like the embedder — a second
// process that answers and holds nothing between answers: a call is a
// pure event — logged text + logged input -> output, on the trajectory.
// State between calls goes where all state goes: onto the log.
//
// The RESIDENT is the deliberate amendment to the sentence above
// (docs/TRANSPORT.md). A PC's OS runs cron AND daemons; the clock
// (schedule) covers cron, and an agent that "listens" by looping exec
// burns a burst per poll (a parked agent is deaf). So the computer
// holds ONE more shape of running: the standing process — started
// through the connect door, detached from any burst. Its pipe speaks
// one of two DIALECTS, declared at the door: an MCP SERVER (a recorded
// #! body over stdio, or a remote URL — the machine speaks JSON-RPC for
// it, core/mcp: its tools become callable names, its NOTIFICATIONS
// arrive as mail via="resident" and wake the wearers), or a SERVICE (a
// shell line whose stdout is its VOICE — every line arrives as the same
// mail; the world's programs need not speak a protocol to be heard, the
// adoption law CANON §14 applied to processes). The state it stands in
// is a carrier (the residents table, journaled as DAEMON records — restore
// relaunches what still stands), which is why it is a DOOR and not a
// call mode: one door per state carrier. The MODEL never speaks
// JSON-RPC (it calls a named tool — the sealPercept precedent, §5);
// the wire is the machine's. (DAEMON is the archive's spelling of
// resident — §10, a journaled kind never renames; the knobs DAEMONS
// and DAEMON_MAIL keep the operator's spelling the same way.)
//
// Invariants kept by construction:
//   one author of M   — the computer never writes the context; its
//                       output rides back as a tool_result the machine
//                       authors at the boundary, like recall's episode.
//   only logged text  — both ways in keep it: a direct command is the
//   executes            tool_use block itself, on the trajectory
//                       byte-for-byte; a named tool resolves through
//                       the same registry path as lookup, so its source
//                       is a logged message. args and stdin are DATA,
//                       never interpolated into either.
//   frozen T          — exec is a fixed operation of the table;
//                       recorded names stay operands.
//
// The contract is adapter-shaped (the store.ts precedent — an adapter
// is a wire format, never an author):
//
//   exec(body, { args, stdin, timeout, session, volume })
//     -> { out, err, exit, ms, killed }
//
//   transport(body, { name, args, volume, wires })   — OPTIONAL:
//     -> { send(message), write(text), close(cause) }
//     an adapter that cannot spawn a resident simply lacks the method
//     and the connect door refuses honestly. The wires are SPAWN
//     ARGUMENTS, never subscriptions: the consumer is known before
//     the process exists, so an early message racing an attach is
//     unrepresentable. The pipe's dialect is the wires' own shape:
//     wires.message(msg) hears each inbound JSON-RPC message (the
//     adapter de-frames — newline-delimited JSON over stdio — and
//     JSON-parses it; a line the parser rejects is dropped, never
//     fatal); wires.line(text), when supplied INSTEAD, makes the pipe
//     a VOICE: every complete stdout line arrives verbatim, no parse,
//     no drop — the service dialect. Nothing after a close either way —
//     a killed resident's last words are dead words.
//     wires.close({ exit, killed, tail }) fires
//     exactly ONCE for every end and is the machine's single author of
//     death: killed carries the cause a close(cause) recorded
//     ('stopped' | 'flood' | 'power-off' — the machine's hands), null
//     killed is the process's own exit, null exit an executor fault;
//     tail is the stderr's last words, the death letter's evidence.
//     send(message) frames one JSON-RPC message onto the wire;
//     write(text) types one RAW line onto the process's stdin — the
//     duplex's inbound half (reading a standing process is mail,
//     writing it is a typed line), with the trailing newline supplied
//     when missing (a line-reading loop never sees an unterminated
//     line); close(cause)
//     records the cause and ends the process group — the REPORT belongs
//     to close alone: a hand that ends it never also reports, so a double
//     report has no author. The workspace persists across starts of the
//     same name (a cursor file survives a restart) — the deliberate
//     session-shaped exception, state that is the resident's own cursor.
//
// volume is the machine's mount: [{ path, data, encoding?, mode? }] —
// artifacts materialized as files under the call's cwd BEFORE the body
// runs (bin/ additionally rides the PATH, so recorded tools resolve
// like installed binaries). Paths are composed by the machine; the
// adapter's only wall is refusing an escape (absolute or ..).
//
// exit is the process's own result (nonzero is a RESULT, not a fault —
// a compiler's error listing is the useful output); exit null names a
// fault of the executor itself (missing interpreter, spawn error);
// killed names the fuse that fired ('timeout' | 'flood' | null).
// Adapters range host subprocess (here) -> container/microVM/remote
// (later); the machine is blind to which one is mounted.


// The exec door — the computer's direct half. POSIX is the dialect
// because the shebang already committed to it: the first line names the
// interpreter and the computer honors it literally instead of
// simulating it. A command without a shebang is a shell line — it runs
// under /bin/sh, the dialect's own default.
//
// exec is POSIX's own word for this door's act (the canon names the
// pair: exec() vs read() over the same file); "call" belongs to the
// wire, where calling means invoking a function. The description is
// the tool's PURPOSE alone — how the machine's registers fit together
// is INIT's and the skills' teaching, never a descriptor's.
export const execTool = Object.freeze({
    name: 'exec',
    description:
        'Execute a program on the computer and receive its stdout, stderr and exit code. ' +
        'Give exactly one of: command (a shell line, or a whole script whose first line is #!) ' +
        'or name (a recorded headless #! body to run).',
    input_schema: {
        type: 'object',
        properties: {
            command: {
                type: 'string',
                description: 'a command to run directly: a shell line (/bin/sh), or a full #! script',
            },
            name: { type: 'string', description: 'a recorded #! body to run instead of a direct command' },
            args: { type: 'array', items: { type: 'string' }, description: 'argv for the process (default none)' },
            stdin: { type: 'string', description: 'piped to the process (default empty)' },
            timeout: {
                type: 'number',
                description: 'ms this run may take before the time fuse kills it (default the operator wall; an ask past the operator ceiling is clamped to it)',
            },
            session: {
                type: 'string',
                description: 'a named workspace (lowercase kebab) whose cwd PERSISTS across runs naming the same session; omit for a fresh scratch cwd that dies with the run',
            },
            mount: {
                type: 'array',
                items: { type: 'string' },
                description: 'machine artifacts materialized as files under mnt/ before the run: a recorded name (latest), name@vN (that version), or a "sha256:…" blob ref',
            },
        },
        required: [],
    },
});

// The connect door — the computer's resident half, three media in:
// a recorded #! MCP server over stdio (only a RECORDED body stands —
// its source must have a name and a version the journal can relaunch),
// a remote MCP server by url, and a SERVICE by command — a shell line
// whose whole source IS the logged ask (the exec-command precedent:
// only logged text executes, and the DAEMON record carries the line so
// restore re-stands it). Ending one is the same door with stop: true
// (the schedule door's retire precedent — standing state is stood and
// freed through one door).
//
// `connect` is the word for exactly this act (a client connects a
// server; the machine holds the standing pipe), truthful for all three
// media. The runtime concept keeps its own name: what stands is a
// RESIDENT — canon speaks resident (and service for the voice kind),
// the wire speaks connect.
export const connectTool = Object.freeze({
    name: 'connect',
    description:
        'Connect (or stop) a RESIDENT — a process that runs detached from your bursts. Three media: ' +
        'connect(name) runs the recorded #! MCP server named `name` over stdio (tools + notifications); ' +
        'connect(name, url) attaches a remote MCP server over HTTP; ' +
        'connect(name, command) stands a SERVICE — any program, no protocol: each line it prints to ' +
        'stdout arrives as mail (its voice — keep chatter on stderr or a file), stderr feeds its death letter, ' +
        'and connect(name, stdin: text) TYPES a line into it once it stands — an interactive program ' +
        '(a REPL, psql, a game) is a service you type into; its reply arrives as its stdout mail. ' +
        'Hands and ears both follow the KIT: an agent whose prompt head wears the resident ' +
        '("name/tool" lines, or "name/*") calls its tools and receives its notifications or voice as mail ' +
        'that WAKES it. Connecting gives nobody ears — wear it where the wake should land ' +
        '(who called connect() is provenance, never routing). A standing resident survives restarts: ' +
        'the machine re-stands it at boot. connect(name, stop: true) ends one.',
    input_schema: {
        type: 'object',
        properties: {
            name: { type: 'string', description: 'the resident\'s name — the recorded #! MCP server to run, the name a service stands under, or the name to stop; also the namespace MCP tools are called under, "name/tool"' },
            command: { type: 'string', description: 'stand a SERVICE instead of an MCP server: a shell line run detached in a persistent cwd — each stdout line becomes mail to the wearers (one line = one letter), stderr is its log' },
            args: { type: 'array', items: { type: 'string' }, description: 'argv for the process (default none)' },
            url: { type: 'string', description: 'attach a REMOTE MCP server at this URL over HTTP instead of running a recorded body' },
            stdin: { type: 'string', description: 'type a line into the service ALREADY standing under name — written raw to its stdin (newline supplied when missing), its own act with no command/url/stop beside it; the reply arrives as the service\'s stdout mail' },
            stop: { type: 'boolean', description: 'true ends the resident standing under name' },
        },
        required: ['name'],
    },
});

// Dispatch-by-content at this door too: a #! first line names the
// interpreter and is honored literally; anything else is a shell
// command and gets the dialect's default hat. The executed bytes stay
// the logged bytes — the hat is part of the dialect, not a rewrite.
export function asScript(command: any) {
    return isCode(command) ? command : `#!/bin/sh\n${command}`;
}

// The shebang doctor — a recorded body runs under its own #! first line
// (the kernel's dispatch-by-content, honored literally, never simulated),
// and the commonest ways that line dooms the launch are diagnosable from the
// TEXT alone, before any spawn. Returns a one-line fix when the first line is
// structurally un-launchable — a BARE interpreter name (the kernel does not
// search PATH for a shebang), a RELATIVE path (resolved against the cwd), or
// a CRLF tail the kernel folds into the path — and null when the shape is
// sound (an ABSOLUTE path; whether that binary exists is a runtime question
// this cannot answer, and a body with no #! is a shell line, not its
// concern). Two homes use it, so the diagnosis is written ONCE: the doors
// warn at record/edit/connect (shift-left, before any run), and the executor
// enriches a spawn ENOENT with it (name the cause, not merely "not found").
export function shebangHint(body: any): string | null {
    if (typeof body !== 'string' || !body.startsWith('#!')) return null;
    const nl = body.indexOf('\n');
    const first = nl === -1 ? body : body.slice(0, nl);
    if (first.endsWith('\r')) return 'its #! first line ends in a carriage return (CRLF) — the kernel folds the \\r into the interpreter path; save the body with LF line endings';
    const interp = first.slice(2).trim().split(/\s+/)[0] ?? '';
    if (interp === '') return 'its #! line names no interpreter — write one, e.g. #!/usr/bin/env node';
    if (!interp.includes('/')) return `its #! interpreter "${interp}" is a bare name — the kernel does not search PATH for a shebang; use #!/usr/bin/env ${interp} (or an absolute path)`;
    if (!interp.startsWith('/')) return `its #! interpreter "${interp}" is a relative path (resolved against the cwd, not PATH) — use #!/usr/bin/env <name> or an absolute path`;
    return null; // an absolute path — the shape is sound; whether it exists is a runtime question
}

// The volume dialect — mount(2) of this OS, as pure composition: the
// machine's artifacts become a process's files. Two mount points, one
// convention: bin/ holds the registry's code tools (the standing mount
// every call gets — installed software, on the PATH), mnt/ holds what
// a call names explicitly (a record's text or bytes, a blob by ref).
// The wall is part of the dialect: an entry that would escape the
// call's world (absolute, or ..) never lands — adapters enforce it
// with this same predicate, so no medium can forget it.
// An entry that knows its content REF carries it: the adapter's
// projection engine lands those bytes on the disk's content plane too
// (cas/<ref>, read-only, standing) beside the call's own farm copy —
// the address is the one spelling that cannot go stale.
export const volumeEntry = Object.freeze({
    tool: (name: any, body: any) => ({ path: `bin/${name}`, data: body, mode: 0o700 }),
    text: (name: any, text: any) => ({ path: `mnt/${name}`, data: text }),
    bytes: (name: any, base64: any, ref: any = null) => ({ path: `mnt/${name}`, data: base64, encoding: 'base64', ...(typeof ref === 'string' ? { ref } : {}) }),
    blob: (ref: any, base64: any) => ({ path: `mnt/${blobHash(ref)}`, data: base64, encoding: 'base64', ref }),
    // a tree member lands at its OWN relative path under the tree's
    // mount point — siblings intact, relative links alive; whether it
    // is executable is read off its first bytes (#! — the isCode law,
    // applied at the file plane), never declared
    tree: (name: any, path: any, base64: any, ref: any = null) => ({
        path: `mnt/${name}/${path}`,
        data: base64,
        encoding: 'base64',
        mode: Buffer.from(String(base64).slice(0, 4), 'base64').subarray(0, 2).toString('latin1') === '#!' ? 0o700 : 0o600,
        ...(typeof ref === 'string' ? { ref } : {}),
    }),
});

export function escapes(path: any) {
    return typeof path !== 'string' || path.startsWith('/') || path.includes('..');
}

// A session names a workspace that outlives the call — lowercase kebab,
// bounded so the name is always ONE directory segment, never a path (it
// composes a host directory, ratchet-session-<name>). BOTH computer
// adapters wall it with THIS rule and answer with THIS error: a wall
// written twice drifts, and a session name that slipped its bound would
// reach across the host's filesystem. Whether "no session" is spelled
// `undefined` (host) or `''` (docker) stays the adapter's own guard —
// only the rule and the refusal are shared.
export const SESSION_RULE = /^[a-z][a-z0-9-]{0,31}$/;
export function sessionError(session: any): ExecResult {
    return { out: '', err: `session name "${session}" — lowercase kebab, up to 32 chars`, exit: null, ms: 0, killed: null };
}

// The honest echo — a command quoted back for display: its first line,
// clipped to a glance, with the cut VISIBLE (…). One author for every
// place the machine quotes a command (the exec label, the service
// answer, the residents listing, the glass): a quote clipped mid-token
// without the mark reads as the machine having MANGLED the argument
// ("--project-dir /" for a --project-dir /work that fell on the cut),
// and the model debugs the door instead of reading its own command.
export function echoLine(command: any, width = 60) {
    const whole = String(command ?? '');
    const line = whole.split('\n', 1)[0]!.slice(0, width);
    return line.length < whole.length ? `${line}…` : line;
}

// The answer — one tool_result body, machine-authored. label names
// what ran (a tool as name@vN, a direct command by its first line).
// Nonzero exit rides in the header as a result; the fuses name
// themselves and what they left; overflow truncates by the rod with
// the full size named (no silent caps). budget is a parameter for the
// tests; callers take the physics default.
export function callAnswer(label: any, { out, err, exit, ms, killed, cwd }: any, budget = CALL_OUTPUT, meter: { tokens(text: any): number; clip(text: any, budget: any): any; [k: string]: any } = charsMeter) {
    const head =
        killed === 'timeout'
            ? `[exec killed: the time fuse fired after ${ms} ms; partial output below — one run may ask a larger \`timeout\` (ms, clamped to the operator ceiling); a program that should outlive any run stands through connect (a service line, or an MCP resident)]\n--- exec: ${label}, killed, ${ms} ms ---`
            : killed === 'flood'
              ? `[exec killed: output flooded past the byte guard; the head is below]\n--- exec: ${label}, killed, ${ms} ms ---`
              : exit === null
                ? `--- exec: ${label}, failed, ${ms} ms ---`
                : `--- exec: ${label}, exit ${exit}, ${ms} ms ---`;
    // A session's workspace path, named ONCE where the answer is framed — a
    // session call runs in this cwd and it PERSISTS across calls naming the
    // session, so the agent writes files here and finds them next call. It
    // rides the header (not the body) so it survives an output-fuse cut, and
    // is absent for an ephemeral scratch call (no cwd to keep).
    const workspace = typeof cwd === 'string' && cwd !== '' ? `\n[workspace ${cwd} — this session's cwd; files here persist across calls naming it]` : '';
    let body = out;
    if (err) body += `${body ? '\n' : ''}--- stderr ---\n${err}`;
    const cut = meter.clip(body, budget);
    if (cut !== null) {
        body = `${cut}\n[truncated: CALL_OUTPUT (${budget} tokens); full output ${meter.tokens(body)} tokens]`;
    }
    return body ? `${head}${workspace}\n${body}` : `${head}${workspace}`;
}

