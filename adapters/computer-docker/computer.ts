import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, writeFile, mkdir, rm, readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { CALL_TIMEOUT as DEFAULT_TIMEOUT, CALL_TIMEOUT_MAX as DEFAULT_TIMEOUT_MAX, CALL_OUTPUT as DEFAULT_OUTPUT, escapes, lineDecoder, SESSION_RULE, sessionError } from '../../core/computer/index.ts';
import type { ExecResult, ExecOptions, TransportWires, VolumeEntry } from '../../core/computer/index.ts';
import type { Keyring } from '../../core/secret/index.ts';
import { alive, readBlob } from '../std/index.ts';
import { DiskProjection } from '../std/index.ts';

interface CliResult {
    code: number | null;
    stdout: string;
    stderr: string;
}

interface DockerOptions {
    image?: string;
    docker?: string;
    disk?: string;
    memory?: string;
    cpus?: string;
    pidsLimit?: number;
    diskMb?: number;
    idleMs?: number;
    timeout?: number;
    timeoutMax?: number;
    output?: number;
    sessions?: number;
    secrets?: Keyring | null;
    ingress?: Array<number | string>; // publish addresses, slot i -> jail port 8080+i: "ip:port" strings (a per-machine loopback address), bare numbers = ports on 127.0.0.1 (COMPUTER_INGRESS)
    ingressUrls?: string[]; // the public URL per slot, told on the surface (INGRESS_URL)
    network?: string; // the jail's wire (COMPUTER_NET): 'own' | 'none' | an operator network's name
    proxy?: string; // the egress proxy's URL (COMPUTER_PROXY), ridden into every call's and resident's env
}

// The operator's walls: each adapter reads its OWN env override of the
// core's pure defaults — adapters never depend on each other (an
// optional install may not require its sibling).
const CALL_TIMEOUT = Number(process.env.CALL_TIMEOUT ?? DEFAULT_TIMEOUT);
const CALL_TIMEOUT_MAX = Number(process.env.CALL_TIMEOUT_MAX ?? DEFAULT_TIMEOUT_MAX);

// The jailed computer — the machine's PC as ONE standing container.
// One jail, one disk, for the mounted computer's whole life: a host
// directory (`disk`, COMPUTER_DISK — the machine's persistent disk;
// an ephemeral temp dir when the operator names none) bind-mounted at
// /work, and a single long-lived container (`sleep infinity` under
// --init) that every call `docker exec`s into. The world is WHOLE the
// way a PC is whole:
//   /work/cN        a call's fresh scratch cwd — dies with the call
//                   (the host adapter's exact contract);
//   /work/s-<name>  a NAMED session's workspace — the SAME cwd every
//                   call that names it, standing until retired;
//   /work/d-<name>  a resident's workspace — cursors survive restarts;
//   /work/home      $HOME for every call and resident — caches (uv,
//                   npm) persist, so ecosystem shims warm up once;
//   /tmp            container-lifetime, shared by all of the above —
//                   lost only when the jail reboots (a PC's own /tmp).
// Residents run INSIDE the same jail (docker exec, not a sibling
// container): they see the same disk the calls see — what a call
// clones, a resident serves. A standing resident PINS the jail awake
// (the idle TTL arms only when none stand).
//
// Containment is layered (a wall is a wall):
//   in-container `timeout -s KILL`  kills a too-slow CALL, the jail
//                                   survives;
//   the host backstop + byte guard  kill the JAIL (a wedged wall, a
//                                   stream flood) — the machine's PC
//                                   crashes and reboots: the next call
//                                   stands a fresh container over the
//                                   SAME disk; standing residents die
//                                   with it and their death letters
//                                   say so (a real PC, honestly);
//   idle TTL                        a jail nobody called for idleMs
//                                   powers down — sleep, not amnesia:
//                                   the disk keeps every workspace;
//   the boot reaper                 containers labeled ratchet.exec
//                                   whose owner pid is dead are
//                                   removed when the next
//                                   DockerComputer boots (a self-made
//                                   ephemeral disk goes with them; a
//                                   named disk is the machine's own
//                                   and stays).
//
// Runs as the invoking user (--user uid:gid): /work leftovers stay
// ours; the trade against in-container root (system package managers)
// is taken deliberately — operators who need more build it into their
// image (infra/exec/Dockerfile is the canonical one).
const BYTE_GUARD = 1_000_000;
// Named workspaces are directories on the one disk — the same wall as
// the host adapter's, counted over the disk's own s-* entries.
const SESSIONS = Number(process.env.COMPUTER_SESSIONS ?? 16);
const BACKSTOP_MS = 15_000; // the host wall sits ABOVE the in-container one
// A resident's message may be large (a tool result), but an UNTERMINATED
// frame must not grow memory forever — the MCP stdio default guards at
// 10 MB. A frame past it is a faulting server; the buffer is cleared.
const MESSAGE_MAX = 10 * 1024 * 1024;

// The keyring at the exec boundary (core/secret — the wall's shape,
// SECURITY.md): every provisioned secret rides every call's env by
// NAME, resolved at the point of use — never through M, never onto
// the journal (§10: the archive is forever, and a key the model must
// SPEAK is a key archived). The flag is a BARE `-e NAME`: docker
// forwards the value from the CLIENT's own environment, so a secret
// never appears in argv (argv is a
// `ps`-visible leak); the jail never inherits the host's whole
// environment either.
async function unlock(secrets: any) {
    const held: Record<string, any> = {};
    for (const name of secrets?.names ?? []) {
        const value = await secrets.get(name);
        if (value !== undefined) held[name] = value;
    }
    return held;
}

export class DockerComputer {
    timeout = CALL_TIMEOUT; // the adapter's own walls, on its surface
    timeoutMax = CALL_TIMEOUT_MAX; // how far one call's OWN `timeout` ask is honored
    output = Number(process.env.CALL_OUTPUT ?? DEFAULT_OUTPUT);
    cas = '/cas'; // the content plane's in-jail spelling — read-only, addressed, standing; the doors phrase around it
    // The platform's port offer, on the surface (the mounts precedent):
    // every RESIDENT's env carries these two names ready-made — PORT a
    // free public door, PUBLIC_URL its public face — so the doors and
    // the letters can phrase "$PORT" truthfully. Absent ingress, the
    // names are absent too (transport injects nothing).
    assigns = { port: 'PORT', url: 'PUBLIC_URL' };
    // The adapter's PHYSICS on its surface — /machine says it verbatim,
    // so the model plans with the world instead of probing it. The
    // ingress truth rides here too: a published port the model is not
    // TOLD about is a capability it can only discover by probing.
    // The toolchain is NAMED, not just promised: "the image carries the
    // toolchain" without the names reads as a constraint, and a model
    // fills the silence by inventing lacks ("no npm here") — refusing
    // capability it holds. The list is the adapter's CONTRACT on any
    // mounted image (infra/exec builds to it; the machine's own
    // teaching — npx/uvx shims, git clones — stands on it), so the
    // surface states the contract, never a guess.
    get shape() {
        const base =
            'A JAILED computer, standing as ONE machine-long container: a call gets a fresh scratch cwd that dies with it, but the disk is whole and persistent — a NAMED session (exec(..., session)) is the same workspace every call, $HOME survives calls and reboots (caches warm up once), /tmp lives while the jail stands, and residents run inside the same jail and see the same disk. The machine itself reads /work ALONE — record(file:) and acquire answer only /work paths (a session workspace is the right home for files they read); /tmp and the rest are the image\'s own world. No root, no system package install — but the image carries the everyday toolchain whole: node with npm and npx, uv with uvx (both ecosystem runners — a shim runs npx/uvx packages without installing anything), git, curl, jq, ripgrep, python3, chromium (headless — a browser server drives it: lookup("browser-skill")). An explicit mount (exec(mount: […])) answers at mnt/<name> in the call\'s own cwd, for that call alone — the farm is torn down when the call ends; a blob mounted by ref ALSO stands read-only at /cas/sha256-…, every call, forever (an address cannot go stale).';
        // the wire's truth rides the surface ONLY when a dial bends it —
        // the default wire adds no words, so the default surface stays
        // the exact prose the machine's teaching and evals stand on
        const wire =
            this.#net === 'none'
                ? ' NO NETWORK: the jail has no wire at all — nothing outbound answers (no fetch, no clone, no package install); the disk and the image are the whole world.'
                : this.#proxy !== null
                  ? " EGRESS RIDES A PROXY: every call's and resident's env carries HTTP_PROXY/HTTPS_PROXY ready-made — the everyday tools (curl, git, npm, uv, pip) honor them by themselves; a host the proxy refuses does not answer (a hang toward one is the wall, not a fault), and traffic that sidesteps the proxy reaches nothing."
                  : '';
        if (this.#ingress.length === 0) return `${base}${wire} No ingress: nothing outside can reach a port in the jail.`;
        const doors = this.#ingress.map(({ port, url }) => `jail port ${port} is PUBLIC${url ? ` at ${url}` : ''}`).join('; ');
        return `${base}${wire} INGRESS: ${doors} — a server bound to it (0.0.0.0) is reachable by the user, and the server takes the door ITSELF through its own port knob (a flag or an env — every server has one; the machine LEASES a door into each resident's env as $PORT ($PUBLIC_URL its public face; the lease frees at its death — every door leased means $PORT absent, and the connect answer says so), so point the knob at $PORT; never bridge a private port with a relay of your own: the door forwards verbatim, a relay breaks the server's Host/Origin checks); stand it as a SERVICE (connect(<name>, command: <its foreground start line>), wear "<name>/*" — its stdout lines arrive as your MAIL and wake you; lookup("service-skill") is the whole shape). The machine WATCHES the bind: when your service starts listening, a machine letter says whether it took a public door (with THE LINK to hand the user — relay it verbatim; every URL the server itself prints is a private spelling of the same socket) or squats a private port nobody outside reaches. ONLY these ports reach the outside — a server on any other port answers nobody — and only a service survives your calls: an exec call's whole process tree is reaped at its end, so a backgrounded server dies with the call that started it. The public URL answers from the USER'S side only — from inside the jail it loops back to the jail itself, so hand it out exactly as printed above (grafting on any path?query the server prints — the localhost:NNNN it prints is its private bind) and verify the service on 127.0.0.1:<jail port>, never by fetching the public URL from here.`;
    }
    #image;
    #docker;
    #memory;
    #cpus;
    #pids;
    #fsize;
    #idleMs;
    // THE jail: one container over one disk. `container` empty while
    // powered down; `booting` de-dupes concurrent boots; `calls` names
    // the scratch cwds; `net` is the jail's SELF-MADE wire when the
    // mode is 'own' — taken down with the container it carried.
    #jail: { container: string | null; net: string | null; booting: Promise<string> | null; calls: number } = { container: null, net: null, booting: null, calls: 0 };
    #disk: string | null; // the machine's disk (bind-mounted at /work); resolved at first boot
    #own = false; // self-made ephemeral disk — removed at close(); a named disk is the operator's
    #projection: DiskProjection | null = null; // the disk's projection engine (cas plane + per-call farms); stood at boot

    // The keyring's NAMES on the adapter surface (like timeout and
    // output): the machine honors the mounted hardware and never
    // reads an environment or a broker itself — /machine prints this.
    get keyring() {
        return this.#secrets?.names ?? [];
    }

    // Read a produced file's bytes back off the jail, out of band from
    // any call's output budget — the OUTPUT twin of mount. The bind
    // mount's two faces are ONE directory, so a read resolves on the
    // host side with no container round-trip — and it answers even
    // while the jail sleeps (the disk outlives the container). Only
    // /work answers: that is the machine's whole disk — the rest of a
    // jail path is the image's own world, not somewhere the machine's
    // files live. Every miss NAMES its cause (§5): "outside /work" and
    // "nothing at this path" are different mistakes with different
    // cures, and a conflated refusal breeds a confabulated rule.
    read(path: string): Promise<{ data: string; media_type: string } | { error: string } | null> {
        if (typeof path !== 'string') return Promise.resolve(null);
        const real = resolve('/', path); // collapse any ../ by the jail's own root
        if (real !== '/work' && !real.startsWith('/work/')) {
            return Promise.resolve({ error: "outside the machine's disk — the machine reads /work ALONE; /tmp and the rest are the jail image's own world (a session workspace under /work is the right home)" });
        }
        if (this.#disk === null) return Promise.resolve({ error: 'nothing exists at this path' });
        return readBlob(join(this.#disk, real.slice('/work/'.length)));
    }
    // Calls are serialized PER NAMED SESSION, not per computer: one
    // workspace is one cwd and its calls must queue (two bodies in one
    // cwd interleave), but anonymous calls each own a fresh scratch and
    // run side by side — a slow build in one workspace must not
    // head-of-line block a quick call in another. The settled tail
    // deletes itself so the table never outgrows the sessions that
    // ever stood.
    #tails = new Map<string, Promise<unknown>>();

    #secrets;

    #wall: number | null; // per-mount override of the workspace wall

    // INGRESS — the jail's public doors, declared at BOOT (docker can
    // only publish ports at `run`; there is no lazy hole). Each entry
    // maps a well-known in-jail service port (8080, 8081, …) to a HOST
    // port the operator's edge proxies to — the wall is STRUCTURAL:
    // no entry, no publish flag, nothing reachable, nothing to filter.
    // The hypervisor (a fleet plan, an operator's env) writes the
    // numbers; this adapter only tells the truth about them (shape).
    #ingress: Array<{ port: number; host: number | string; url: string | null }> = [];

    get ingress() {
        return this.#ingress.map(entry => ({ ...entry }));
    }

    // THE WIRE — the jail's network, chosen at boot (docker's law: a
    // container's network is run-time furniture, never changed under
    // it). null is the daemon's default bridge — open egress, the
    // trade SECURITY.md prices. 'own' stands a bridge of the jail's
    // OWN and takes it down with the jail: two machines on one host
    // share no wire, so tenant isolation is structure, not filtering.
    // 'none' is no wire at all. Any other value joins the operator's
    // named network — the egress net whose only way out is a
    // filtering proxy (infra/egress is the canonical stack; #proxy
    // rides that proxy's address into every env).
    #net: string | null;

    // The egress proxy's names, ready-made in every call's and
    // resident's env: both case spellings (the ecosystem reads both —
    // curl lowercase, many runtimes upper), NO_PROXY pinning the
    // loopback (a private bind answers directly, never through a
    // detour). The values ride the CLIENT env behind bare -e flags,
    // the keyring's exact path — a proxy URL may carry credentials
    // and argv is a ps-visible leak. The env is convenience for
    // lawful traffic; the WALL is the network the operator mounted
    // (#net) — code that sidesteps the proxy answers nobody there.
    #proxy: string | null;

    #proxyNames(): Record<string, string> {
        if (this.#proxy === null) return {};
        const loop = 'localhost,127.0.0.1,::1';
        return { HTTP_PROXY: this.#proxy, HTTPS_PROXY: this.#proxy, http_proxy: this.#proxy, https_proxy: this.#proxy, NO_PROXY: loop, no_proxy: loop };
    }

    constructor({ image, docker, disk, memory, cpus, pidsLimit, diskMb, idleMs, timeout, timeoutMax, output, sessions, secrets, ingress, ingressUrls, network, proxy }: DockerOptions = {}) {
        this.#secrets = secrets ?? null;
        if (timeout !== undefined) this.timeout = timeout;
        if (timeoutMax !== undefined) this.timeoutMax = timeoutMax;
        if (output !== undefined) this.output = output;
        this.#wall = sessions ?? null;
        this.#image = image ?? process.env.COMPUTER_IMAGE ?? 'debian:stable-slim';
        this.#docker = docker ?? 'docker';
        this.#disk = disk ?? process.env.COMPUTER_DISK ?? null;
        // The jail's dials, env-surfaced (docs/CONFIG.md); the ctor
        // args stay for direct composition.
        this.#memory = memory ?? (process.env.COMPUTER_MEMORY_MB !== undefined ? `${Number(process.env.COMPUTER_MEMORY_MB)}m` : '2g');
        this.#cpus = cpus ?? process.env.COMPUTER_CPUS ?? '2';
        this.#pids = pidsLimit ?? Number(process.env.COMPUTER_PIDS ?? 512);
        // The disk wall — RLIMIT_FSIZE on every process in the jail: no
        // single file (on /work's bind mount OR the writable layer) grows
        // past it; a write over the line dies with SIGXFSZ. The portable
        // form of the quota (--storage-opt needs xfs+pquota, a tmpfs
        // /work would blind the host side that writes bodies and mounts
        // in). Residual, named: MANY under-cap files still accumulate —
        // the idle TTL and the reaper bound that in time. 0 disarms.
        this.#fsize = diskMb ?? Number(process.env.COMPUTER_DISK_MB ?? 4096);
        this.#idleMs = idleMs ?? Number(process.env.COMPUTER_IDLE_MS ?? 900_000);
        // Ingress publish addresses ("127.77.0.3:8080" per slot — a
        // machine's own loopback address; bare numbers are ports on
        // 127.0.0.1, the pre-address dialect that keeps replaying),
        // each paired with its optional public URL (INGRESS_URL, same
        // order): slot i publishes jail port 8080+i. Empty = no ingress.
        const hosts = (ingress ??
            (process.env.COMPUTER_INGRESS ?? '')
                .split(',')
                .map(s => s.trim())
                .filter(s => s !== '')
                .map(s => (s.includes(':') ? s : Number(s)))
                .filter(entry => typeof entry === 'string' || (Number.isInteger(entry) && entry > 0))) as Array<number | string>;
        const urls = ingressUrls ?? (process.env.INGRESS_URL ?? '').split(',').map(s => s.trim()).filter(s => s !== '');
        this.#ingress = hosts.map((host, i) => ({ port: 8080 + i, host, url: urls[i] ?? null }));
        const net = network ?? process.env.COMPUTER_NET;
        this.#net = net === undefined || net === '' ? null : net;
        const via = proxy ?? process.env.COMPUTER_PROXY;
        this.#proxy = via === undefined || via === '' ? null : via;
        // A contradictory wire refuses at the ctor, where the mistake
        // was made (§5), never at first boot: 'host' dissolves the
        // jail's network wall (and docker discards published doors on
        // it); 'none' under declared doors would stand a surface that
        // promises ingress no packet can reach.
        if (this.#net === 'host') throw new Error("COMPUTER_NET=host is refused: the host's own stack dissolves the jail's network wall");
        if (this.#net === 'none' && this.#ingress.length > 0) throw new Error('COMPUTER_NET=none contradicts declared ingress doors: a door on a severed wire answers nobody — drop the doors or the none');
        void this.#reap(); // layer: orphans of dead owners go now, best-effort
    }

    async exec(body: string, { args = [], stdin = '', timeout = CALL_TIMEOUT, session = '', volume = [] }: ExecOptions = {}): Promise<ExecResult> {
        if (session !== '' && !SESSION_RULE.test(session)) return sessionError(session);
        // anonymous calls own their scratch — no queue between them
        if (session === '') return this.#run('', body, args, stdin, timeout, volume);
        const run = (this.#tails.get(session) ?? Promise.resolve()).then(() => this.#run(session, body, args, stdin, timeout, volume));
        const settled = run.then(
            () => {},
            () => {},
        );
        this.#tails.set(session, settled);
        void settled.then(() => {
            if (this.#tails.get(session) === settled) this.#tails.delete(session);
        });
        return run;
    }

    async #run(name: string, body: string, args: string[], stdin: string, timeout: number, volume: VolumeEntry[]): Promise<ExecResult> {
        const started = Date.now();
        let container;
        try {
            container = await this.#boot();
        } catch (e: any) {
            return { out: '', err: String(e), exit: null, ms: Date.now() - started, killed: null };
        }
        if (this.#idle !== null) clearTimeout(this.#idle);
        // the workspace wall (COMPUTER_SESSIONS), on NEW names only —
        // counted over the DISK's own standing workspaces, so the wall
        // survives restarts exactly as the workspaces do
        const disk = this.#disk!;
        if (name !== '') {
            const wall = this.#wall ?? SESSIONS;
            if (wall > 0 && !existsSync(join(disk, `s-${name}`))) {
                const standing = (await readdir(disk).catch(() => [])).filter(entry => entry.startsWith('s-')).length;
                if (standing >= wall) {
                    return { out: '', err: `${standing} named workspaces stand — the COMPUTER_SESSIONS wall; reuse one of them`, exit: null, ms: 0, killed: null };
                }
            }
        }
        // a call's world: fresh scratch for the anonymous, the SAME
        // standing workspace for a named session (the host adapter's
        // exact semantics — a session IS its cwd)
        const dir = name === '' ? join(disk, `c${++this.#jail.calls}`) : join(disk, `s-${name}`);
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, 'body'), body, { mode: 0o700 });
        // The machine's mount rides the same bind mount the body does
        // (/work): the projection engine farms the volume into the
        // call's cwd (blobs with refs land on the content plane too)
        // and hands back the teardown — the farm lives exactly one call.
        const unfarm = await this.#projection!.plant(dir, volume);
        const inJail = `/work/${basename(dir)}`;
        const seconds = Math.max(1, Math.ceil(timeout / 1000));
        const held = { ...(await unlock(this.#secrets)), ...this.#proxyNames() };
        // A call's world dies with it — PROCESSES included. The body runs
        // under a thin sh wrapper that, after the body (and its in-jail
        // time fuse) exits, reaps every survivor of the call's own
        // SESSION (the runtime makes each exec'd process a session
        // leader; nohup/disown never leave it) and writes the count to
        // .reaped in the call's cwd — one bind-mount read on the host
        // side, zero extra round-trips. A nohup'd server cannot outlive
        // the call that spawned it: the resident is the one standing
        // shape, held by physics, and the door says what was reaped (§5).
        // (A leaker that called setsid() itself escapes the session — the
        // named residual; the jail reboot and the idle TTL still bound it.)
        const wrapper =
            `timeout -s KILL ${seconds} ${inJail}/body "$@"\n` +
            'rc=$?\n' +
            'if command -v pgrep >/dev/null 2>&1; then\n' +
            '  n=0\n' +
            '  for p in $(pgrep -s $$); do\n' +
            '    if [ "$p" != "$$" ]; then kill -KILL "$p" 2>/dev/null && n=$((n+1)); fi\n' +
            '  done\n' +
            `  [ "$n" -gt 0 ] && echo "$n" > ${inJail}/.reaped\n` +
            'fi\n' +
            'exit $rc';
        try {
            const result = await new Promise<ExecResult>(resolve => {
                const child = spawn(
                    this.#docker,
                    // bin/ rides the TAIL of the PATH: the jail image's
                    // own binaries answer first — the registry EXTENDS
                    // the world, never silently replaces it (a record
                    // named `git` must not shadow /usr/bin/git for every
                    // later call). HOME is the disk's own /work/home —
                    // one home for every call and resident, so caches
                    // persist — and its .local/bin rides the tail too:
                    // what `uv tool install` (or pip --user) lands in a
                    // PERSISTENT home must answer by name, or the home
                    // is a lie. The keyring rides as BARE -e flags
                    // (values live in the client env below, never in
                    // argv); PATH is set last so no secret name can
                    // shadow it.
                    ['exec', '-i', ...Object.keys(held).flatMap(key => ['-e', key]),
                     '-e', 'HOME=/work/home',
                     '-e', `PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/work/home/.local/bin:${inJail}/bin`,
                     `--workdir=${inJail}`, container,
                     'sh', '-c', wrapper, 'sh', ...args],
                    { env: { ...process.env, ...held } },
                );
                const out: any[] = [];
                const errs: any[] = [];
                let bytes = 0;
                let killed: any = null;
                let done = false;
                const finish = (exit: any) => {
                    if (done) return;
                    done = true;
                    clearTimeout(fuse);
                    // the workspace is reported in the JAIL's own
                    // coordinates — the world the model's bodies run in;
                    // the host-side path is this adapter's private seam
                    resolve({ out: Buffer.concat(out).toString(), err: Buffer.concat(errs).toString(), exit, ms: Date.now() - started, killed, ...(name !== '' ? { cwd: inJail } : {}) });
                };
                // The host wall: it fires only for a stream flood or a
                // wedged in-container timeout — and then it kills the
                // JAIL; the machine's PC reboots over the same disk.
                const kill = (why: any) => {
                    killed ??= why;
                    void this.#discard();
                    try {
                        child.kill('SIGKILL');
                    } catch {}
                };
                const fuse = setTimeout(() => kill('timeout'), timeout + BACKSTOP_MS);
                const collect = (sink: any) => (chunk: any) => {
                    sink.push(chunk);
                    bytes += chunk.length;
                    if (bytes > BYTE_GUARD) kill('flood');
                };
                child.stdout.on('data', collect(out));
                child.stderr.on('data', collect(errs));
                child.on('error', e => {
                    if (errs.length === 0) errs.push(Buffer.from(String(e)));
                    finish(null);
                });
                child.on('close', code => {
                    // 137 past the wall's age = the in-container timeout
                    // fired: the CALL was killed, the jail survives.
                    // 125 is the docker CLI's own failure — the run never
                    // happened, and the jail cannot be trusted.
                    if (killed === null && code === 137 && Date.now() - started >= timeout) killed = 'timeout';
                    if (code === 125) void this.#discard();
                    finish(killed ? null : code);
                });
                child.stdin.on('error', () => {});
                child.stdin.end(stdin);
            });
            // the reap's count — the wrapper wrote it inside the jail;
            // the bind mount makes it one host-side read
            let leaked = 0;
            try {
                leaked = Number((await readFile(join(dir, '.reaped'), 'utf8')).trim()) || 0;
            } catch {
                /* nothing leaked */
            }
            return leaked > 0 ? { ...result, leaked } : result;
        } finally {
            // the farm dies with its call — the projection's own law,
            // held on every exit path; anonymous scratch dies whole; a
            // named workspace stands — only the body (and the reap's
            // count) leaves (the next call rewrites them)
            await unfarm().catch(() => {});
            if (name === '') await rm(dir, { recursive: true, force: true }).catch(() => {});
            else {
                await rm(join(dir, 'body'), { force: true }).catch(() => {});
                await rm(join(dir, '.reaped'), { force: true }).catch(() => {});
            }
            this.#arm();
        }
    }

    #idle: any = null;

    // Sleep, not amnesia: the idle TTL powers the CONTAINER down and
    // keeps the disk whole — and it never arms while a resident
    // stands (a standing resident IS use; killing the jail under it
    // would be a lie the death letter has to explain).
    #arm() {
        if (this.#idle !== null) clearTimeout(this.#idle);
        if (this.#standing.size > 0 || this.#jail.container === null) return;
        this.#idle = setTimeout(() => void this.#discard(), this.#idleMs);
        this.#idle.unref(); // an idle timer must not hold the owner open
    }

    async #boot(): Promise<string> {
        if (this.#jail.container) return this.#jail.container;
        if (this.#jail.booting) return this.#jail.booting;
        this.#jail.booting = (async () => {
            if (this.#disk === null) {
                this.#disk = await mkdtemp(join(tmpdir(), 'ratchet-exec-'));
                this.#own = true;
            } else {
                await mkdir(this.#disk, { recursive: true });
            }
            const disk = this.#disk;
            // the disk's standing furniture: one home for everyone;
            // stray anonymous scratch from a crashed life is garbage
            // by definition — swept before the counter restarts.
            // cas/ is the CONTENT PLANE's host side — made here, as our
            // own uid, BEFORE the read-only bind below (docker would
            // otherwise mint it root-owned and no blob could land). A
            // life that ended without its teardowns leaves farms in the
            // standing workspaces — swept here too, the boot backstop;
            // the legacy /mnt plane is a dead surface and leaves whole.
            await mkdir(join(disk, 'home'), { recursive: true });
            await mkdir(join(disk, 'cas'), { recursive: true });
            await rm(join(disk, 'mnt'), { recursive: true, force: true }).catch(() => {});
            for (const entry of await readdir(disk).catch(() => [] as string[])) {
                if (/^c\d+$/.test(entry)) await rm(join(disk, entry), { recursive: true, force: true }).catch(() => {});
                if (entry.startsWith('s-')) await DiskProjection.sweep(join(disk, entry));
            }
            this.#projection = new DiskProjection(join(disk, 'cas'));
            this.#jail.calls = 0;
            const suffix = randomBytes(6).toString('hex');
            const container = `ratchet-jail-${suffix}`;
            // The jail's OWN wire stands first (a run cannot join a
            // network that does not exist) and a failed boot takes it
            // back down — a wire without its jail is an orphan only
            // the reaper would ever own.
            let own: string | null = null;
            if (this.#net === 'own') {
                own = `ratchet-net-${suffix}`;
                const wire = await this.#cli(['network', 'create', '--label=ratchet.exec=1', `--label=ratchet.exec.owner=${process.pid}`, own]);
                if (wire.code !== 0) {
                    this.#jail.booting = null;
                    throw new Error(`docker: ${wire.stderr.trim() || `network create exit ${wire.code}`}`);
                }
            }
            const uid = process.getuid?.();
            const gid = process.getgid?.();
            const boot = await this.#cli([
                'run', '-d', '--init',
                `--name=${container}`,
                '--label=ratchet.exec=1',
                `--label=ratchet.exec.owner=${process.pid}`,
                // the dir label marks a SELF-MADE ephemeral disk for the
                // reaper; a named disk is the machine's own and never
                // rides the label (the reaper must not eat a machine's
                // persistent disk)
                ...(this.#own ? [`--label=ratchet.exec.dir=${disk}`] : []),
                '--security-opt=no-new-privileges',
                `--memory=${this.#memory}`,
                `--cpus=${this.#cpus}`,
                `--pids-limit=${this.#pids}`,
                // the ingress doors — published at boot, docker's own
                // law (no lazy hole exists); bound to loopback (a
                // machine's own 127.x.y.z address, or the shared
                // 127.0.0.1 for the bare-port dialect): the operator's
                // edge (a fleet, a reverse proxy) is the one public
                // face, never the raw host interface
                ...this.#ingress.map(({ port, host }) => `--publish=${typeof host === 'number' ? `127.0.0.1:${host}` : host}:${port}`),
                // the wire (#net): the jail's own bridge, the operator's
                // named network, or none — absent, the daemon's default
                ...(this.#net !== null ? [`--network=${own ?? this.#net}`] : []),
                ...(this.#fsize > 0 ? [`--ulimit=fsize=${Math.floor(this.#fsize * 1024 * 1024)}`] : []),
                ...(uid !== undefined ? [`--user=${uid}:${gid}`] : []),
                `--volume=${disk}:/work:rw`,
                // the content plane: addressed, immutable, READ-ONLY —
                // the jail can read every landed blob at /cas/sha256-…
                // and can tamper with none (the host writes the plane;
                // the bind mode is the wall)
                `--volume=${join(disk, 'cas')}:/cas:ro`,
                '--workdir=/work',
                this.#image,
                'sleep', 'infinity',
            ]);
            if (boot.code !== 0) {
                if (own !== null) await this.#cli(['network', 'rm', own]);
                this.#jail.booting = null;
                throw new Error(`docker: ${boot.stderr.trim() || `exit ${boot.code}`}`);
            }
            this.#jail.container = container;
            this.#jail.net = own;
            this.#jail.booting = null;
            return container;
        })();
        return this.#jail.booting;
    }

    // Power-down: the container goes, the disk stays. Every standing
    // resident dies with the jail (its exec client closes and the
    // death letter says so) — a PC crash, reported honestly.
    async #discard() {
        const container = this.#jail.container;
        if (container === null) return;
        this.#jail.container = null;
        const net = this.#jail.net; // a self-made wire goes with its jail; an operator's named network is never ours to remove
        this.#jail.net = null;
        // every resident died with the jail — their finishes free the
        // leases one by one, but the sweep here is the belt: a wedged
        // exec client must not strand a door forever
        this.#leases.clear();
        if (this.#idle !== null) clearTimeout(this.#idle);
        await this.#cli(['rm', '-f', container]);
        if (net !== null) await this.#cli(['network', 'rm', net]);
    }

    #standing = new Set<string>(); // standing resident NAMES — they pin the jail awake

    // The door LEASES — door port -> the resident holding it. Taken
    // synchronously at the transport spawn (no two stands can be
    // offered one door), freed by the death (finish) and swept whole
    // at a jail power-down (every resident died with the jail). The
    // surface (`leases()`) lets the letters name the holders when the
    // doors run out.
    #leases = new Map<number, string>();

    leases() {
        return [...this.#leases.entries()].map(([port, holder]) => ({ port, holder }));
    }

    // The jail's LISTEN table — which ports actually answer inside,
    // read off /proc/net/tcp{,6} (present on any Linux image, procps
    // or not). This is the machine's EYES on the bind seam: the doors
    // (ingress) are declared at boot, but whether a server took one is
    // a runtime fact only the jail knows — and unobserved, a server on
    // a private port reads as "up" while every URL composed for it is
    // a dead link handed to the user. The ADDRESS is read, not just
    // the port: a bind to 127.0.0.1 inside the jail is invisible to
    // the published door (docker forwards to the jail's interface,
    // never its loopback), so a loopback-only LISTEN answered as
    // "open" would draw a THE-LINK letter for a socket the world
    // cannot reach — the exact lie these eyes exist to end. Such
    // ports ride `loopbacks()` instead, and the bind letter names the
    // cure (bind 0.0.0.0). A sleeping jail listens on nothing; a
    // probe failure reads as nothing (best-effort eyes, never a wall).
    async listening(): Promise<number[]> {
        return (await this.#listens()).open;
    }

    async loopbacks(): Promise<number[]> {
        return (await this.#listens()).loopback;
    }

    async #listens(): Promise<{ open: number[]; loopback: number[] }> {
        const container = this.#jail.container;
        if (container === null) return { open: [], loopback: [] };
        const read = await this.#cli(['exec', container, 'sh', '-c', 'cat /proc/net/tcp /proc/net/tcp6 2>/dev/null']);
        if (read.code !== 0) return { open: [], loopback: [] };
        const open = new Set<number>();
        const loop = new Set<number>();
        for (const line of read.stdout.split('\n')) {
            const cols = line.trim().split(/\s+/);
            // sl local_address rem_address st … — st 0A is LISTEN
            if (cols.length < 4 || !cols[1]?.includes(':') || cols[3] !== '0A') continue;
            const [addr, portHex] = cols[1].split(':') as [string, string];
            const port = parseInt(portHex, 16);
            if (!Number.isInteger(port) || port <= 0) continue;
            // loopback in the kernel's hex spelling: 127.0.0.1 is
            // 0100007F (little-endian v4), ::1 is …01000000 over zeros
            const v4loop = addr.length === 8 && addr === '0100007F';
            const v6loop = addr.length === 32 && addr === '00000000000000000000000001000000';
            (v4loop || v6loop ? loop : open).add(port);
        }
        // a port bound BOTH ways (:: and ::1) answers the world — open wins
        for (const port of open) loop.delete(port);
        return { open: [...open].sort((a, b) => a - b), loopback: [...loop].sort((a, b) => a - b) };
    }

    // The transport — the contract's optional half (core/computer),
    // the jail's twin of the host adapter's: a body stands as a
    // standing process INSIDE the machine's one jail (docker exec, not
    // a sibling container) — it sees the same disk every call sees, so
    // what a call clones a resident serves. The pipe's dialect follows
    // the wires: wires.message hears de-framed JSON-RPC (an MCP
    // server), wires.line hears every stdout line verbatim (a
    // service's voice). Its stdin takes framed messages in. No time
    // fuse — a resident outlives one. The workspace is /work/d-<name>
    // on the machine's disk and persists across starts (a cursor file
    // survives a restart; the body is rewritten fresh each start, so
    // the CURRENT version always runs).
    async transport(body: string, { name, args = [], volume = [], wires }: { name: string; args?: string[]; volume?: VolumeEntry[]; wires: TransportWires }) {
        const container = await this.#boot();
        if (this.#idle !== null) clearTimeout(this.#idle);
        const dir = join(this.#disk!, `d-${name}`);
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, 'body'), body, { mode: 0o700 });
        // a resident's volume is its own working set for its whole
        // life — written plainly, never farmed (the resident owns it)
        for (const entry of volume) {
            if (escapes(entry?.path)) continue;
            const file = join(dir, entry.path);
            await mkdir(dirname(file), { recursive: true });
            await writeFile(file, entry.encoding === 'base64' ? Buffer.from(entry.data, 'base64') : entry.data, {
                mode: entry.mode ?? 0o600,
            });
        }
        const inJail = `/work/${basename(dir)}`;
        const held = { ...(await unlock(this.#secrets)), ...this.#proxyNames() };
        // THE PLATFORM'S PORT OFFER — the doors are the machine's, so
        // the machine LEASES one: PORT names a public door neither
        // leased to another resident nor already listened on (the
        // twelve-factor convention the world's software reads),
        // PUBLIC_URL its public face. The lease is taken SYNCHRONOUSLY
        // here — two services standing in parallel can never be offered
        // the same door — and freed by the death (finish), so doors
        // recycle by physics. Doors exhausted → NO offer, never a busy
        // door (an EADDRINUSE fight between two told-the-same-port
        // servers is the exact instability leases exist to end); the
        // letters and the connect answer name the holders honestly.
        // a door port bound even loopback-only is still EADDRINUSE for
        // the next 0.0.0.0 bind — the lease must skip it either way
        const taken = this.#ingress.length > 0 ? await this.#listens().then(t => new Set([...t.open, ...t.loopback])) : null;
        const door = taken !== null ? (this.#ingress.find(entry => !this.#leases.has(entry.port) && !taken.has(entry.port)) ?? null) : null;
        if (door !== null) this.#leases.set(door.port, name);
        // The body runs under a thin sh wrapper that records its own
        // SESSION id (.sid in the resident's persistent cwd, one
        // bind-mount read away) before exec'ing the body in the same
        // pid: the runtime makes every exec'd process a session/group
        // leader and children inherit the group, so the recorded sid is
        // the ONE handle that reaps the resident's whole tree — at a
        // deliberate stop AND at a self-death (a body that backgrounds
        // a server and exits must not leave it squatting the port).
        const child = spawn(
            this.#docker,
            ['exec', '-i', ...Object.keys(held).flatMap(key => ['-e', key]),
             ...(door !== null ? ['-e', `PORT=${door.port}`, ...(door.url !== null ? ['-e', `PUBLIC_URL=${door.url}`] : [])] : []),
             '-e', 'HOME=/work/home',
             '-e', `PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/work/home/.local/bin:${inJail}/bin`,
             `--workdir=${inJail}`, container,
             'sh', '-c', `echo $$ > ${inJail}/.sid\nexec ${inJail}/body "$@"`, 'sh', ...args],
            { env: { ...process.env, ...held } },
        );
        // Signal the resident's whole in-jail process GROUP by the
        // recorded sid — best-effort: a group already gone, a jail
        // already discarded, and a missing .sid all read as done.
        const reap = (signal: string) => {
            if (this.#jail.container !== container) return;
            void this.#cli(['exec', container, 'sh', '-c', `s=$(cat ${inJail}/.sid 2>/dev/null) && [ -n "$s" ] && kill -s ${signal} -- "-$s"`]);
        };
        this.#standing.add(name);
        let killed: any = null;
        let done = false;
        // The stdio framing — identical to the host adapter's (the shared
        // line framer holds the multibyte seam). A protocol pipe
        // (wires.message) JSON-parses each line — one that fails to parse
        // is a stray stdout print, dropped, never a crash; a voice pipe
        // (wires.line) hears every complete line verbatim — a service's
        // stdout IS its payload.
        const voice = typeof wires.line === 'function';
        const frames = lineDecoder();
        child.stdout.on('data', (chunk: any) => {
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
                    continue;
                }
                wires.message?.(msg);
            }
            if (frames.pending > MESSAGE_MAX) frames.reset();
        });
        // The death letter's evidence: the last words only. The docker
        // CLI's own faults (a missing image, a dead daemon) land here
        // too — exactly what the exit wire should phrase. stderr
        // activity is also a SIGN OF LIFE (wires.pulse): many servers
        // announce their bind there and say nothing on stdout — the
        // bind inspection must not go blind on stdout silence.
        const errText = new TextDecoder();
        let tail = '';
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
            this.#standing.delete(name);
            // the lease dies with its holder — the door recycles by
            // physics (the name guard scopes the release: a restart may
            // hold the door anew before the old death lands)
            if (door !== null && this.#leases.get(door.port) === name) this.#leases.delete(door.port);
            // the death reaps the tree, whoever caused it: a deliberate
            // stop already TERM'd the group (close below); a SELF-death
            // — the body exited on its own — must not orphan what it
            // left running inside the jail
            reap('KILL');
            this.#arm();
            wires.close({ exit: code, killed, tail: tail.trim() });
        };
        child.on('error', e => {
            tail = tail || String(e);
            finish(null);
        });
        child.on('close', code => finish(killed !== null ? null : code));
        child.stdin.on('error', () => {});
        return {
            // the GRANT, said on the pipe: which door this resident's
            // env carries as $PORT (null when every door is leased or
            // no ingress stands) — the connect answer states it at the
            // stand, so the model never guesses what the env holds
            door: door !== null ? { port: door.port, url: door.url } : null,
            // the resident's own persistent cwd, in the jail's own
            // coordinates — the answer says it verbatim: a relative
            // path in the command resolves HERE, not in the caller's
            // workspace (the observed live death: `node server.cjs`
            // written for another directory)
            cwd: inJail,
            send: (message: any) => {
                if (done || killed !== null || !child.stdin.writable) return;
                child.stdin.write(JSON.stringify(message) + '\n');
            },
            // The duplex's inbound half, the host adapter's exact
            // contract: one RAW line typed onto the standing process's
            // stdin (docker exec -i pipes it through to the in-jail
            // process), trailing newline supplied when missing.
            write: (text: string) => {
                if (done || killed !== null || !child.stdin.writable) return;
                child.stdin.write(text.endsWith('\n') ? text : `${text}\n`);
            },
            // The shutdown sequence, the host adapter's exact contract:
            // close stdin (a graceful MCP server exits on EOF), SIGTERM
            // the resident's whole PROCESS GROUP inside the jail (by the
            // recorded sid), SIGKILL backstop after ~2 s. The group is
            // taken WHOLE — a service line spawns children (a web
            // server, a tail -F) and they share the leader's group:
            // killing the leader alone would orphan a server still
            // holding the public port. Killing the attached client alone
            // stops nothing, and killing the CONTAINER would take the
            // whole PC with one resident.
            close: (cause: any) => {
                killed ??= cause ?? 'stopped';
                try {
                    child.stdin.end();
                } catch {
                    /* already gone */
                }
                reap('TERM');
                const backstop = setTimeout(() => reap('KILL'), 2000);
                if (typeof backstop.unref === 'function') backstop.unref();
            },
        };
    }

    // Clean shutdown; a crash relies on the reaper instead. The jail
    // goes; the disk goes ONLY when self-made — a named disk is the
    // machine's own and outlives every mount.
    async close() {
        await Promise.allSettled([...this.#tails.values()]);
        await this.#discard();
        if (this.#own && this.#disk !== null) await rm(this.#disk, { recursive: true, force: true }).catch(() => {});
    }

    // Orphans: containers labeled ratchet.exec whose owner pid is dead —
    // then the self-made wires of the same dead owners (containers
    // first: a network still carrying one refuses to go).
    async #reap() {
        const list = await this.#cli(['ps', '-aq', '--filter', 'label=ratchet.exec=1']);
        for (const id of list.stdout.split('\n').filter(Boolean)) {
            const inspect = await this.#cli(['inspect', '--format', '{{index .Config.Labels "ratchet.exec.owner"}} {{index .Config.Labels "ratchet.exec.dir"}}', id]);
            const [owner, dir] = inspect.stdout.trim().split(' ');
            if (!owner || alive(Number(owner))) continue;
            await this.#cli(['rm', '-f', id]);
            if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
        }
        const nets = await this.#cli(['network', 'ls', '-q', '--filter', 'label=ratchet.exec=1']);
        for (const id of nets.stdout.split('\n').filter(Boolean)) {
            const inspect = await this.#cli(['network', 'inspect', '--format', '{{index .Labels "ratchet.exec.owner"}}', id]);
            const owner = inspect.stdout.trim();
            if (!owner || alive(Number(owner))) continue;
            await this.#cli(['network', 'rm', id]);
        }
    }

    #cli(args: string[]): Promise<CliResult> {
        return new Promise<CliResult>(resolve => {
            const child = spawn(this.#docker, args, { env: process.env });
            const out: any[] = [];
            const errs: any[] = [];
            child.stdout.on('data', c => out.push(c));
            child.stderr.on('data', c => errs.push(c));
            child.on('error', e => resolve({ code: null, stdout: '', stderr: String(e) }));
            child.on('close', code => resolve({ code, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(errs).toString() }));
        });
    }
}

// pid liveness reads from adapters/std — the ONE home for host guards
// two islands need identically (this reaper and store-fs's fence read
// the same predicate; hand-synced copies would drift).
