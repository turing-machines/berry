// One machine, stood from a TABLE of knobs — the same composition
// cmd/serve.ts performs over process.env, extracted so a host process
// can stand SEVERAL machines side by side (cmd/pod.ts), each from its
// own table. The keys are the served machine's knobs (docs/CONFIG.md);
// a RESOURCES spec folds into a COPY of the table first — the caller's
// table is never mutated and process.env is never touched. Faults
// throw (the caller owns its exit); nothing here reads the ambient
// environment except adapters that are deliberately process-wide (the
// shared embedder, the operator's env keyring).
import { readFileSync, statSync } from 'node:fs';
import { armResources } from './resources.ts';
import { openSession } from '../actors/session.ts';
import { compactThreshold, CONTEXT_WINDOW_DEFAULT, readVolume } from '../machine/index.ts';
import { serve } from '../actors/server.ts';
import { openScheduler } from '../actors/scheduler.ts';
import { openHarness } from '../actors/harness.ts';
import { openMitm } from '../adapters/egress-mitm/index.ts';
import { openNotifier } from '../actors/notify.ts';
import { openTasks } from '../actors/tasks.ts';
import { Metrics } from '../core/metrics/index.ts';
import { openLanes } from '../core/lane/index.ts';
import { systemClock } from '../adapters/clock-system/index.ts';
import { FsStore } from '../adapters/store-fs/index.ts';
import { PgStore } from '../adapters/store-pg/index.ts';
import { SignedStore } from '../adapters/store-sign/index.ts';
import { ShreddedStore, parseKek } from '../adapters/store-shred/index.ts';
import { openModel } from '../adapters/model/index.ts';
import { openEmbedder } from '../adapters/embed-http/index.ts';
import { tiktokenMeter } from '../adapters/meter-tiktoken/index.ts';
import { HostComputer } from '../adapters/computer-host/index.ts';
import { connectMcp } from '../adapters/mcp-sdk/index.ts';
import { openSecrets, openVaults, layered } from '../adapters/secret/index.ts';
import { DockerComputer } from '../adapters/computer-docker/index.ts';
import { ConsoleLog } from '../adapters/log-console/index.ts';
import { betterAuthSessions, withAuthCache } from '../adapters/auth-better/index.ts';
import { noopLog } from '../core/log/index.ts';

type Table = Record<string, string | undefined>;
const number = (value: string | undefined) => (value === undefined || value === '' ? undefined : Number(value));
// Drop the undefined entries so optional knobs stay ABSENT, not
// `undefined` (exactOptionalPropertyTypes) — a table row that is not
// there means the adapter's own default.
const named = (entries: Record<string, unknown>): any => Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined && value !== ''));

// The jail's public doors off the TABLE — exported pure (the bend worth
// pinning): a pod's machines each carry their OWN env table, so the
// adapter's process.env fallback is blind here — a spec-declared door
// dropped at this seam is a door the surface denies, and the machine
// stands a server nobody outside can visit.
export function ingressOf(env: Table): { ingress?: Array<number | string>; ingressUrls?: string[] } {
    return named({
        // two dialects, both live: "ip:port" strings (a machine's own
        // loopback address) and bare port numbers (the shared-loopback
        // shape older specs keep replaying)
        ingress:
            env.COMPUTER_INGRESS !== undefined
                ? String(env.COMPUTER_INGRESS)
                      .split(',')
                      .map(s => s.trim())
                      .filter(s => s !== '')
                      .map(s => (s.includes(':') ? s : Number(s)))
                      .filter(entry => typeof entry === 'string' || (Number.isInteger(entry) && entry > 0))
                : undefined,
        ingressUrls: env.INGRESS_URL !== undefined ? String(env.INGRESS_URL).split(',').map(s => s.trim()).filter(s => s !== '') : undefined,
    });
}

// The members book, read per request off its file (MEMBERS=<path> —
// the sharing wall, actors/server.ts; the hosted fleet writes the file,
// a self-hosted operator writes it by hand: the same code, a different
// writer). The read is mtime-cached so the door pays one stat, not one
// parse, per request. FAIL-CLOSED at every fault: an absent file is the
// EMPTY book (the owner alone holds a seat — the file appears with the
// first grant), and a torn or unparseable book reads empty too — a wall
// that fails open on a bad byte is not a wall. The shape is the book's
// `members` section: { "<principal>": { "role", "name"?, "email"? } };
// unknown top-level keys are the writer's own (invites ride there until
// they convert) and are not the machine's business.
function bookReader(path: string): () => Record<string, { role?: string; name?: string; email?: string }> {
    let held: { mtime: number; members: Record<string, any> } | null = null;
    return () => {
        let seen;
        try {
            seen = statSync(path);
        } catch {
            held = null;
            return {};
        }
        if (held !== null && held.mtime === seen.mtimeMs) return held.members;
        let members: Record<string, any> = {};
        try {
            for (const [principal, entry] of Object.entries(JSON.parse(readFileSync(path, 'utf8'))?.members ?? {})) {
                if (entry !== null && typeof entry === 'object') members[principal] = entry;
            }
        } catch {
            members = {};
        }
        held = { mtime: seen.mtimeMs, members };
        return members;
    };
}

export async function standMachine(given: Table, shared: { log?: any; embedder?: any; meter?: any } = {}) {
    const env: Table = { ...given };
    // The machine spec (docs/CONFIG.md, the resources section): named
    // keys win over the table's own; an unreadable spec refuses the
    // whole stand — a provisioned machine never runs unwalled.
    if (env.RESOURCES !== undefined && env.RESOURCES !== '') {
        let spec: any;
        try {
            spec = JSON.parse(readFileSync(env.RESOURCES, 'utf8'));
        } catch (cause: any) {
            throw new Error(`resources: cannot read the machine spec at ${env.RESOURCES} (${String(cause?.message ?? cause)}) — refusing to stand unwalled`);
        }
        const unknown = armResources(env, spec);
        if (unknown.length > 0) console.error(`resources: unknown spec key(s) ignored: ${unknown.join(', ')} — the knowable keys are in docs/CONFIG.md`);
    }

    const tokens = (env.RATCHET_TOKENS ?? '').split(',').map(t => t.trim()).filter(Boolean);
    if (tokens.length === 0) throw new Error('refusing to stand open — set RATCHET_TOKENS (comma-separated bearer tokens)');

    let log = shared.log ?? (env.LOG === 'json' ? new ConsoleLog() : noopLog);
    const notifier = env.NOTIFY_URL ? openNotifier({ url: env.NOTIFY_URL, quota: Number(env.NOTIFY_QUOTA ?? 30), log }) : undefined;
    if (notifier) log = notifier.wrap(log);

    const metrics = new Metrics();
    // STORE selects the archive by shape; decorators stack in ONE order —
    // shred OUTSIDE, sign INSIDE (cmd/serve.ts has the story).
    let store: any = env.STORE
        ? env.STORE.startsWith('postgres://') || env.STORE.startsWith('postgresql://')
            ? new PgStore(env.STORE)
            : new FsStore(env.STORE)
        : undefined;
    if (store && env.SIGN) store = new SignedStore(store, { keys: env.SIGN });
    if (store && env.SHRED)
        store = new ShreddedStore(store, {
            keys: env.SHRED,
            ...(env.SHRED_KEK
                ? {
                      kek: parseKek(env.SHRED_KEK),
                      retired: (env.SHRED_KEK_RETIRED ?? '').split(',').map(s => s.trim()).filter(Boolean).map(parseKek),
                  }
                : {}),
        });

    const secrets = openSecrets();
    const vaults =
        typeof env.KEYRING_KEY === 'string' && env.KEYRING_KEY !== ''
            ? openVaults({
                  dir: `${env.KEYRING ?? 'keyring'}/users`,
                  passphrase: env.KEYRING_KEY,
                  ...(env.VAULT_QUOTA ? { quota: Number(env.VAULT_QUOTA) } : {}),
              })
            : undefined;
    const ring = vaults ? layered(secrets, vaults.ring) : secrets;
    const dials = named({
        timeout: number(env.CALL_TIMEOUT),
        timeoutMax: number(env.CALL_TIMEOUT_MAX),
        output: number(env.CALL_OUTPUT),
    });
    const computer =
        env.COMPUTER === 'off'
            ? undefined
            : env.COMPUTER === 'docker'
              ? new DockerComputer({
                    secrets: ring,
                    ...dials,
                    ...named({
                        image: env.COMPUTER_IMAGE,
                        // the machine's persistent disk rides the TABLE like
                        // every other knob — a pod's machines each get their
                        // own; two jails over one ambient disk would fight
                        // for the same /work
                        disk: env.COMPUTER_DISK,
                        memory: number(env.COMPUTER_MEMORY_MB) !== undefined ? `${number(env.COMPUTER_MEMORY_MB)}m` : undefined,
                        cpus: env.COMPUTER_CPUS,
                        pidsLimit: number(env.COMPUTER_PIDS),
                        diskMb: number(env.COMPUTER_DISK_MB),
                        idleMs: number(env.COMPUTER_IDLE_MS),
                        // the wire, its proxy and the model self-wire
                        // ride the TABLE like the disk does — a pod's
                        // machines each declare their own; the adapter's
                        // process.env fallback is blind to a per-machine
                        // env file
                        network: env.COMPUTER_NET,
                        proxy: env.COMPUTER_PROXY,
                        selfWire: env.COMPUTER_SELF_WIRE,
                        selfWireKey: env.COMPUTER_SELF_WIRE_KEY,
                        ...ingressOf(env),
                    }),
                })
              : new HostComputer({ secrets: ring, ...dials, ...named({ selfWire: env.COMPUTER_SELF_WIRE, selfWireKey: env.COMPUTER_SELF_WIRE_KEY }) });

    let session: any; // the scheduler's fire closes over it (fire time is always later)
    const scheduler = env.SCHEDULE
        ? await openScheduler({
              file: env.SCHEDULE,
              log,
              ...(env.SCHEDULE_QUOTA ? { quota: Number(env.SCHEDULE_QUOTA) } : {}),
              ...(env.SCHEDULE_FLOOR ? { floor: env.SCHEDULE_FLOOR } : {}),
              // Every fired intent is a LINE into a CONTEXT, nothing else
              // (cmd/serve.ts carries the full story of this seam). Which
              // context is the intent's own operand: spawn — a FRESH one
              // born under the type (the cron-job shape; declined while
              // the previous run still lives — runs never overlap, and
              // the child's number rides the fired record so the check
              // survives a restart); else the ADDRESSEE's mailbox —
              // intent.to, defaulting to the author (§10: absence reads
              // as the old meaning); coalescing follows the same target.
              fire: (intent: any, now: any) => {
                  if (intent.spawn !== undefined) {
                      if (intent.child !== undefined && session.agents().some((a: any) => a.agent === intent.child)) return false;
                      return session.spawn(intent.spawn, intent.text, { by: intent.by ?? 0, background: true });
                  }
                  const target = intent.to ?? intent.by;
                  if (target === undefined) return session.send(intent.text);
                  if (session.holds(target, intent.id)) return false;
                  const minute = new Date(Math.floor(now / 60_000) * 60_000).toISOString().slice(0, 16) + 'Z';
                  return session.deliverIntent(target, { id: intent.id, fired: minute, by: intent.by }, intent.text);
              },
          }).open()
        : undefined;

    // The model — this machine's own wire: model id, key and burst
    // budget ride the table (openModel), so machines standing side
    // by side in one process each speak with their own credential.
    const model = openModel(
        named({
            model: env.MODEL,
            url: env.MODEL_URL,
            key: env.MODEL_KEY,
            budget: number(env.BURST_BUDGET ?? env.APPEND_BUDGET),
            temperature: number(env.TEMPERATURE),
            reasoningOff: env.REASONING !== undefined ? env.REASONING === 'off' : undefined,
        }),
    );

    const CONTEXT_WINDOW = Number(env.CONTEXT_WINDOW ?? CONTEXT_WINDOW_DEFAULT);
    const COMPACT_THRESHOLD = Number(env.COMPACT_THRESHOLD ?? compactThreshold(CONTEXT_WINDOW, model.budget));

    // The lane ledger — ONE allocator of foreign planes, shared between
    // the machine (a standing body's voice on its own lane) and the
    // harness socket (witnessed model calls): one name, one plane, one
    // seq, whoever appends (core/lane).
    const lanes = openLanes({ store, clock: systemClock, warn: (kind: any) => log.emit('warn', 'store-down', { kind, plane: 'foreign' }) });
    session = openSession({
        scheduler,
        model,
        lanes,
        embedder: shared.embedder ?? (await openEmbedder()),
        meter: shared.meter ?? tiktokenMeter,
        init: env.INIT,
        // BOOT=<dir> mounts a different boot volume — a folder of record
        // files (name.md, head over body) replacing the shipped boot/
        boot: env.BOOT ? readVolume(env.BOOT) : undefined,
        store,
        computer,
        mcp: connectMcp,
        policy: {
            ...(env.GATE ? { GATE: env.GATE } : {}),
            ...(env.DAEMONS ? { DAEMONS: Number(env.DAEMONS) } : {}),
            ...(env.DAEMON_MAIL ? { DAEMON_MAIL: Number(env.DAEMON_MAIL) } : {}),
            ...(env.BOOT_RESIDENTS !== undefined && env.BOOT_RESIDENTS !== '' ? { BOOT_RESIDENTS: Number(env.BOOT_RESIDENTS) } : {}),
            ...(env.AGENTS ? { AGENTS: Number(env.AGENTS) } : {}),
            ...(env.TURNS ? { TURNS: Number(env.TURNS) } : {}),
            ...(env.ARTIFACTS ? { ARTIFACTS: Number(env.ARTIFACTS) } : {}),
            ...(env.MAILBOX_DEPTH ? { MAILBOX_DEPTH: Number(env.MAILBOX_DEPTH) } : {}),
            ...(env.CURES !== undefined && env.CURES !== '' ? { CURES: Number(env.CURES) } : {}),
            COMPACT_THRESHOLD,
            CONTEXT_WINDOW,
            PREEMPT: env.PREEMPT === '1',
        },
        on: (event: any, d: any) => {
            metrics.fold(event);
            if (event === 'seed') return;
            // The op event carries the tool pair VERBATIM — a user's file
            // contents, recalled memories, pasted lines. That is
            // trajectory, not exhaust: at info the log keeps the fact and
            // the shape (who, which door, how big) and drops the words —
            // an info pipeline that stores every tool result verbatim is
            // a privacy exposure and an unbounded volume cost.
            // LOG_VERBOSE=1 is the operator's explicit choice to log
            // content too, at debug, never the default.
            if (event === 'op') {
                const { input, content, ...shape } = d ?? {};
                log.emit('info', event, {
                    ...shape,
                    input_chars: JSON.stringify(input ?? {}).length,
                    content_chars: String(content ?? '').length,
                });
                if (env.LOG_VERBOSE === '1') log.emit('debug', 'op-content', d);
                return;
            }
            log.emit('info', event, d);
        },
    });

    // The socket's pulse rides the session's own wire (session.guest →
    // every /stream subscriber): a window watching the planes rail
    // refreshes live on guest completions instead of polling.
    const harness =
        env.HARNESS === 'off'
            ? undefined
            : openHarness({
                  model,
                  store,
                  meter: shared.meter ?? tiktokenMeter,
                  log,
                  lanes,
                  on: (d: any) => session.guest?.(d),
                  // the cooperative door lane (RESIDENT §D): a native
                  // context asked through the socket gets its doors run
                  // machine-side — the session's one socketTurn act
                  doors: { turn: (agent: number, input: any, onToken?: (token: string) => void) => session.socketTurn(agent, input, onToken) },
              });
    const tasks = env.TASKS
        ? await openTasks({ session, file: env.TASKS, log, ...(env.TASKS_QUOTA ? { quota: Number(env.TASKS_QUOTA) } : {}) }).open()
        : undefined;

    const authCacheMs = Number(env.AUTH_CACHE_MS ?? 0);
    let sessions = env.AUTH_URL ? betterAuthSessions({ url: env.AUTH_URL, fetch: globalThis.fetch }) : undefined;
    if (sessions && authCacheMs > 0) sessions = withAuthCache(sessions, { ttlMs: authCacheMs });

    const port = Number(env.PORT ?? 9420);
    const server = await serve({
        session,
        metrics,
        tokens,
        sessions,
        owner: env.OWNER,
        ...(env.MEMBERS !== undefined && env.MEMBERS !== '' ? { book: bookReader(env.MEMBERS) } : {}),
        authPublic: env.AUTH_PUBLIC_URL ?? env.AUTH_URL,
        origins: (env.CORS_ORIGINS ?? '').split(',').map(o => o.trim()).filter(Boolean),
        scheduler,
        harness,
        tasks,
        vaults,
        walls: {
            ...(env.STREAMS ? { streams: Number(env.STREAMS) } : {}),
            ...(env.ATTACH_MB ? { attachMb: Number(env.ATTACH_MB) } : {}),
        },
        port,
        host: env.HOST,
        ready: session.ready(), // /readyz turns 200 when the replay's fold completes
    });
    // The egress MITM (STATION-PLAN M5) — the transparent-capture face of
    // the harness socket, for a foreign harness that ignores base_url and
    // dials a provider directly (Codex): it terminates TLS for the model
    // hosts under a CA the jail trusts and forwards to the machine's OWN
    // socket, so the harness runs on the machine's model without ever
    // reaching the provider. The jail reaches it as its egress proxy
    // (COMPUTER_PROXY = the MITM) and trusts its CA (baked into the jail
    // image's system store — the one irreducible image touch; docs/CONFIG).
    // Off unless MITM=on; the CA is minted once under MITM_DIR so a
    // restart keeps the jail's trust stable. It injects the machine's own
    // admin token (tokens[0]) at the wire — the harness carries none.
    const mitm =
        env.MITM === 'on'
            ? openMitm({
                  target: `http://127.0.0.1:${port}`,
                  ...(tokens[0] ? { token: tokens[0] } : {}),
                  ...(env.MITM_HOSTS ? { hosts: env.MITM_HOSTS.split(',').map(h => h.trim()).filter(Boolean) } : {}),
                  ...(env.MITM_DIR ? { dir: env.MITM_DIR } : {}),
                  log,
              })
            : undefined;
    if (mitm) {
        const mitmPort = Number(env.MITM_PORT ?? 8091);
        await mitm.listen(mitmPort, env.MITM_HOST ?? '0.0.0.0');
        log.emit('info', 'mitm', { port: mitmPort, forwards: `127.0.0.1:${port}` });
    }

    // Resurrect now, not on the first world line: parked agents wake,
    // residents reattach, scheduled intents find their author driving.
    session.resume();

    return {
        session,
        server,
        port,
        async close() {
            server.close();
            mitm?.close();
            scheduler?.close();
            tasks?.close();
            return session.close();
        },
    };
}
