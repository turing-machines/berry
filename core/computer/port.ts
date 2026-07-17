// The computer PORT — the second executor's contract (CANON §9: a
// future Rust trait). This file is the trait's crib alone — the
// fuse defaults and the shapes every adapter answers in;
// test/computer-conformance.ts is its law, adapters/computer-host
// its reference implementation, adapters/computer-docker the jailed
// second. The mechanism and the wire descriptors live beside it in
// computer.ts; the doctrine in docs/COMPUTER.md.

// The physics, none negotiable by the model. Each executor is metered
// in its own unit: the model in tokens, a subprocess in wall-clock
// milliseconds — CALL_TIMEOUT is the time fuse (the fuse canon from
// BURST_BUDGET: sized below the machine's real calls it strangles it,
// and the model is TOLD the number when it fires). The output lands on
// the context, so CALL_OUTPUT is priced in the context's unit —
// tokens, measured by the rod, truncated tail-first with an honest
// label. The byte guard is the adapter's own hardware limit: a flooding
// process is killed, never silently drained.
// Pure defaults — core reads no env (CANON §1); the adapters own the
// operator's overrides (CALL_TIMEOUT/CALL_OUTPUT env) and carry them on
// their own surface: a computer adapter may expose `timeout` and
// `output`, and the machine honors the mounted hardware's numbers.
export const CALL_TIMEOUT = 30_000;
export const CALL_OUTPUT = 4096;
// The fuse's ceiling: one call may ask its OWN `timeout` (the schema
// below) — a fetch or a build legitimately outlives the default fuse,
// and the model must not have to guess-park around a wall it can see.
// The ask is honored up to HERE and clamped past it: the ceiling stays
// the operator's (CALL_TIMEOUT_MAX env on the adapters), never the
// model's — work that outlives any ceiling belongs in a resident.
export const CALL_TIMEOUT_MAX = 600_000;
// A resident's line is mail onto a context, so it is priced like
// CALL_OUTPUT — in the context's unit; adapters cap at roughly this
// many characters-per-token-free chars (the meter lives machine-side,
// a stream splitter counts bytes) and mark the cut honestly.
export const RESIDENT_LINE = 8192;

// The exec contract (docs/COMPUTER.md). Every failure path answers a
// named result — a fired fuse is a RESULT, not a throw.
export interface ExecResult {
    out: string;                 // stdout, up to the output fuse
    err: string;                 // stderr (and the executor's own faults)
    exit: number | null;         // the process's exit code; null when the executor itself failed
    ms: number;                  // wall-clock of the call
    killed: string | null;       // the fuse that fired, or null for an honest exit
    leaked?: number;             // processes the call left RUNNING, reaped at its end — processes die with the call (the one standing shape is the resident); counted so the door can say it (§5) and point at connect
}

// A mount descriptor — a file the machine lays into the call's
// working dir before the run (bin/ tools, mnt/ data and blobs).
export interface VolumeEntry {
    path: string;
    data: string;
    encoding?: string;
    mode?: number;
    ref?: string; // the content ADDRESS, when the bytes have one — the projection lands them on the disk's cas plane too
}

export interface ExecOptions {
    args?: string[];
    stdin?: string;
    timeout?: number;
    volume?: VolumeEntry[];
}

// A resident's transport — the duplex pipe a resident speaks over
// (docs/TRANSPORT.md). The medium-blind half of the port: the
// stdio adapter frames it as newline-delimited JSON over a subprocess's
// stdio; a network adapter frames it as HTTP POST + SSE. `send` puts one
// framed JSON-RPC message on the wire (the protocol dialect); `write`
// types one RAW line onto the process's stdin (the voice dialect's
// inbound half — the trailing newline supplied when missing, so a
// line-reading loop never sees an unterminated line); `close` ends the
// connection with a cause the exit wire phrases. Optional like
// transport itself: a pipe that cannot reach a stdin (a remote
// endpoint) simply lacks `write`, and the door refuses honestly.
// Messages arrive PUSHED to the wires the pipe was opened
// with — never returned from a method (spawn-argument style: the consumer
// exists before the pipe, so no message races the wiring).
export interface Transport {
    send(message: any): void;
    write?(text: string): void;
    close(cause?: string): void;
    // the GRANT — the public door leased to this resident (its env
    // carries it as $PORT / $PUBLIC_URL), null when every door is
    // leased or no ingress stands; absent on an adapter without doors.
    // The lease is taken synchronously at the spawn and freed by the
    // death, so no two residents are ever offered one door.
    door?: { port: number; url: string | null } | null;
}

// The wires a transport is opened with — the pipe's DIALECT rides in
// their shape, exactly one of the two:
//   `message` hears one inbound JSON-RPC message (the adapter has
//   already de-framed and JSON-parsed it; a line that fails to parse
//   is a stray log print, dropped) — the PROTOCOL pipe, an MCP server;
//   `line` hears one complete stdout line VERBATIM, no parse, no drop
//   — the VOICE pipe, a service (stdout is the service's voice; the
//   machine seals each line as mail).
// `close` fires EXACTLY ONCE for every end and is the machine's single
// author of death — `killed` carries the cause a close(cause) recorded
// ('stopped' | 'flood' | 'power-off'), null killed is the process's own
// exit, null exit an executor fault; `tail` is the stderr's last words,
// the death letter's evidence.
export interface TransportWires {
    message?(msg: any): void;
    line?(text: string): void;
    // A SIGN OF LIFE with no payload — the adapter rings it on stderr
    // activity and on its own early after-spawn beats (an ephemeral
    // stopwatch inside the adapter: the port's own hardware). The bind
    // inspection rides it: a server that announces itself on stderr,
    // or nowhere at all, must still draw the machine's eyes — stdout
    // silence must never mean an unobserved bind. Never a letter: the
    // pulse carries no bytes to deliver.
    pulse?(): void;
    close(info: { exit: number | null; killed: string | null; tail: string }): void;
}

export interface Computer {
    // THE GROUND — the persistent home directory every call (and every
    // service) stands on by default, in the executor's own coordinates
    // (the jail's /work/home; a host path on the host adapter). A
    // surface fact like `cas`: stable for the adapter's whole life, so
    // it is taught once instead of riding every answer. The law it
    // carries (docs/COMPUTER.md §2): processes die with the call;
    // files live on the ground.
    ground?: string;
    exec(body: string, opts?: ExecOptions): Promise<ExecResult>;
    // OPTIONAL: read a produced file's BYTES back off the computer, out of
    // band from a call's output budget (a call truncates at CALL_OUTPUT; a
    // 260 KB audio would never survive it). This is the OUTPUT twin of
    // mount's INPUT: mount lays machine artifacts into a call, read lifts a
    // call's product back onto the blob plane. The door (record by file)
    // owns typing and the wall; the adapter owns the medium (the host reads
    // its FS, a jailed adapter reads its container). An adapter that cannot
    // simply lacks the method, and record refuses honestly — transport's
    // precedent. A miss answers `{ error }` NAMING the cause (nothing at
    // the path, a directory, past the read cap, outside the machine's
    // disk) — §5: a refusal that conflates its causes breeds confabulated
    // rules at the door; `null` stays the aging generic miss. A size cap
    // is the adapter's (a blob is not unbounded). media_type is the
    // adapter's best guess (extension); the door sniffs the bytes to
    // confirm it.
    read?(path: string): Promise<{ data: string; media_type: string } | { error: string } | null>;
    // OPTIONAL: the machine's EYES on the bind seam — which ports
    // actually answer (LISTEN) on the computer right now. The ingress
    // doors are declared; whether a server TOOK one is a runtime fact,
    // and unobserved it becomes a dead link handed to the user (a
    // private-port URL composed as if it were public). The resident
    // organ reads this at a service's first voice lines and mails the
    // verdict (the bind letter). Best-effort: an adapter without eyes
    // simply lacks the method and no letter rides.
    listening?(): Promise<number[]>;
    // OPTIONAL: the bind seam's OWNER eyes — the LISTEN table scoped to
    // ONE resident's own process tree (§11 test 2: whose socket a port
    // is, is read, never inferred). With this method the resident organ
    // attributes binds exactly — two services standing in parallel each
    // get their own verdict; without it, the organ falls back to
    // diffing listening() against a stand-time snapshot, which can hand
    // one resident the other's port when their windows overlap. Null
    // means "cannot answer" (fall back); an EMPTY answer means the
    // resident verifiably listens on nothing.
    boundBy?(name: string): Promise<{ open: number[]; loopback: number[] } | null>;
    // OPTIONAL: the standing door LEASES — door port -> the resident
    // holding it. The letters read this to name the holders when the
    // doors run out (an exhausted offer without names sends the model
    // hunting; "8080 is leased to vc-server" is one stop away from a
    // free door).
    leases?(): Array<{ port: number; holder: string }>;
    // OPTIONAL: the LOOK THROUGH THE DOOR — one bounded application-
    // level read on a public door's own publish address (the exact
    // path the edge forwards; Host as the door's URL spells it), so
    // the bind letter vouches only for what was READ (§11: the truth
    // about the world is read, never inferred — a LISTEN socket over
    // an empty directory answers 404, and an unprobed THE-LINK hands
    // that 404 to the user). Answers: { status } — the door speaks
    // HTTP and this is what GET / returned; { raw: true } — the
    // socket accepts but does not speak HTTP (a raw-protocol server,
    // legitimate); null — the probe could not see (best-effort eyes,
    // never a wall; the letter says nothing extra). Never throws.
    knock?(port: number): Promise<{ status: number } | { raw: true } | null>;
    // OPTIONAL: an adapter that cannot spawn a resident simply lacks the
    // method, and the connect door refuses honestly. Runs a recorded #!
    // body as an MCP server over stdio and returns its transport; the
    // machine layers the MCP client (core/mcp) on top. The workspace
    // persists across starts of the same name (a cursor file survives a
    // restart) — the deliberate session-shaped exception.
    // opts.door is the resident's PORT ASK: true leases any free public
    // door (the grant rides back as the transport's `door`, and the
    // resident's env carries it as $PORT/$PUBLIC_URL); a NUMBER
    // re-claims that exact door — the journal's recorded lease at a
    // restore, so a resident that served the world comes back on the
    // SAME address in any restore order; absent means NO door — a
    // resident that serves nobody outside spends none.
    // opts.ground names the GROUND the resident stands on ('home' — a
    // SERVICE's cwd is the same home every call runs on, so what the
    // author wrote it serves at the same relative paths); absent, the
    // resident stands in its own per-name workspace — the old meaning,
    // which is how a DAEMON record from before the field replays
    // (§10). The harness (body, bin/, the session handle) lives in
    // the per-name directory either way.
    transport?(body: string, opts: { name: string; args?: string[]; volume?: VolumeEntry[]; door?: number | true | null; ground?: string | null; wires: TransportWires }): Promise<Transport>;
}
