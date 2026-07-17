#!/usr/bin/env node
import { createServer, request as httpRequest } from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { standMachine } from './stand.ts';
import { parseEnv } from './wizard.ts';
import { sameSecret } from '../actors/index.ts';
import { openEmbedder } from '../adapters/embed-http/index.ts';
import { tiktokenMeter } from '../adapters/meter-tiktoken/index.ts';
import { ConsoleLog } from '../adapters/log-console/index.ts';
import { noopLog } from '../core/log/index.ts';

// The pod — a host process for SEVERAL machines. Each machine is stood
// from its own env file (the same file cmd/serve.ts would read as
// process.env) and answers on its own port exactly as if it ran alone;
// what the machines share is the process: one runtime, one embedder
// client, one meter. Isolation between machines holds —
// one archive each, one keyring each, one wire credential each,
// and executed code runs in the computer adapter's own jail, never in
// this process.
//
// The control door (POD_PORT, bearer POD_TOKEN):
//   POST /stand {"dir": <machine directory>}   read dir/env, stand it → {port}
//   POST /park  {"dir": <machine directory>}   close it (registers park to its archive)
//   GET  /machines                             [{dir, port}]
//   GET  /healthz                              'ratchet-pod'
//
// Whoever supervises pods (a process manager, an orchestrator) speaks
// this door over HTTP — the pod itself neither spawns nor decides,
// it only stands and parks what it is told.
//
// The data-plane hop (SCALING's k8s-friendly shape — ONE exposed port
// per pod): a request carrying X-Machine (a machine's dir) and the
// pod bearer in X-Pod-Token is proxied VERBATIM to that machine's own
// loopback port — Authorization stays the caller's (the machine
// re-authorizes; the fleet's session law is untouched), streams flow
// both ways, and a remote pod's machines never bind past its own
// loopback. X-Door proxies a jail door the same way (an "ip:port" on
// THIS pod's host). The hop wears its own header, never the bearer:
// the caller's Authorization must ride through untouched.
const PORT = Number(process.env.POD_PORT ?? 9490);
const HOST = process.env.POD_HOST ?? '127.0.0.1';
const TOKEN = process.env.POD_TOKEN;
if (TOKEN === undefined || TOKEN === '') {
    console.error('pod: refusing to start open — set POD_TOKEN (the control door\'s bearer)');
    process.exit(1);
}

const log = process.env.LOG === 'json' ? new ConsoleLog() : noopLog;

// The blast radius wall. K machines share this process, so an escaped
// exception must not take the whole shard down for one tenant's fault.
// Each machine is stood inside its own AsyncLocalStorage context — the
// context rides every timer, socket and continuation the machine
// creates, so at the moment an exception reaches the top the store
// still names the tenant. Attribution is best-effort by nature: a
// BLAMED fault buries that one machine (a park to its own archive — a
// replay, never a loss) and the pod stands; an UNATTRIBUTED fault is
// the process's own and exits honestly for the supervisor to restart.
const blame = new AsyncLocalStorage<{ dir: string }>();
const fatal = (event: string, err: any) => {
    const dir = blame.getStore()?.dir;
    if (dir !== undefined && standing.has(dir)) {
        log.emit('error', event, { dir, message: String((err as any)?.message ?? err) });
        console.error(JSON.stringify({ ts: new Date().toISOString(), level: 'error', event: 'pod.buried', dir, reason: String((err as any)?.message ?? err) }));
        void park(dir).catch(() => {});
        return;
    }
    log.emit('error', event, { message: String((err as any)?.message ?? err) });
    console.error(`[fatal: ${(err as any)?.stack ?? err}]`);
    process.exit(1);
};
process.on('uncaughtException', err => fatal('uncaught', err));
process.on('unhandledRejection', err => fatal('unhandled-rejection', err));

// Shared hardware — the pod's whole point: one embedder client and one
// meter serve every machine (both are stateless over the wire).
const embedder = await openEmbedder();
const shared = { embedder, meter: tiktokenMeter };

type Stood = { dir: string; port: number; close: () => Promise<any> };
const standing = new Map<string, Stood>(); // dir -> the stood machine
const boots = new Map<string, Promise<Stood>>(); // one boot per dir, however many requests race it
const closings = new Map<string, Promise<void>>(); // dir -> the in-flight close

async function stand(dir: string): Promise<Stood> {
    // A machine still CLOSING under this dir finishes first: a plan
    // change parks and the very next request re-stands — without this
    // await the new life would race the old one onto the same port and
    // the same journal (two writers, one archive: corruption, not a
    // restart). The loop, because a park may land again while we wait.
    for (let closing = closings.get(dir); closing !== undefined; closing = closings.get(dir)) {
        await closing;
    }
    const held = standing.get(dir);
    if (held !== undefined) return held;
    let boot = boots.get(dir);
    if (boot === undefined) {
        boot = (async () => {
            const env = parseEnv(readFileSync(`${dir}/env`, 'utf8'));
            // stood INSIDE its blame context (the blast radius wall
            // above): everything this machine ever schedules inherits it
            const stood = await blame.run({ dir }, () => standMachine(env, shared));
            const entry: Stood = { dir, port: stood.port, close: () => stood.close() };
            standing.set(dir, entry);
            console.error(JSON.stringify({ ts: new Date().toISOString(), level: 'info', event: 'pod.stood', dir, port: stood.port }));
            return entry;
        })().finally(() => boots.delete(dir));
        boots.set(dir, boot);
    }
    return boot;
}

async function park(dir: string): Promise<boolean> {
    // A park may not outrun the boot it closes: a machine mid-stand is
    // let finish, then parked — the alternative is a "parked" answer
    // with a live machine still holding the port behind it.
    const boot = boots.get(dir);
    if (boot !== undefined) await boot.catch(() => undefined);
    const held = standing.get(dir);
    if (held === undefined) return false;
    standing.delete(dir);
    // The close is REGISTERED before it runs, so a concurrent stand of
    // the same dir queues behind it instead of racing it (above). A
    // failed close is SAID and released — a stand waiting on it must
    // proceed, not inherit the fault.
    const closing = Promise.resolve(held.close()) // parks registers to that machine's own archive
        .then(
            () => undefined,
            (cause: any) => {
                console.error(JSON.stringify({ ts: new Date().toISOString(), level: 'error', event: 'pod.close.fault', dir, reason: String(cause?.message ?? cause) }));
            },
        )
        .finally(() => closings.delete(dir));
    closings.set(dir, closing);
    await closing;
    console.error(JSON.stringify({ ts: new Date().toISOString(), level: 'info', event: 'pod.parked', dir }));
    return true;
}

// The hop itself: dial the target, headers verbatim minus the hop's
// own three, pipes both ways, the close propagated — the same proxy
// discipline the fleet's own routing keeps.
function hop(req: any, res: any, target: { host: string; port: number }, hostHeader: string | null) {
    const headers: any = { ...req.headers };
    delete headers['x-machine'];
    delete headers['x-door'];
    delete headers['x-pod-token'];
    if (hostHeader !== null) headers.host = hostHeader;
    const forward = httpRequest({ host: target.host, port: target.port, path: req.url, method: req.method, headers }, answer => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
    });
    forward.on('error', () => {
        if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' }).end('{"error":"nothing answers behind this hop"}');
    });
    res.on('close', () => forward.destroy());
    req.pipe(forward);
}

const control = createServer(async (req, res) => {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    // the hop reads BEFORE the pod's own doors: a hopped /healthz must
    // answer as the MACHINE ('ratchet'), never as the pod
    const machineHop = req.headers['x-machine'];
    const doorHop = req.headers['x-door'];
    if (typeof machineHop === 'string' || typeof doorHop === 'string') {
        // the hop's own gate — X-Pod-Token, so the caller's
        // Authorization rides to the machine untouched
        if (!sameSecret(String(req.headers['x-pod-token'] ?? ''), TOKEN)) return void res.writeHead(404).end();
        if (typeof machineHop === 'string') {
            const stood = standing.get(machineHop);
            if (stood === undefined) {
                return void res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":"no machine stands under that dir on this pod — stand it first"}');
            }
            return hop(req, res, { host: '127.0.0.1', port: stood.port }, `127.0.0.1:${stood.port}`);
        }
        const at = String(doorHop).lastIndexOf(':');
        const target = { host: String(doorHop).slice(0, at), port: Number(String(doorHop).slice(at + 1)) };
        if (at <= 0 || !Number.isInteger(target.port) || target.port <= 0) {
            return void res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"X-Door must be ip:port"}');
        }
        return hop(req, res, target, null); // a door's Host stays verbatim — the ingress law
    }
    if (path === '/healthz') return void res.writeHead(200).end('ratchet-pod');
    // Timing-safe — the one idiom (actors/server.ts sameSecret).
    if (!sameSecret((req.headers.authorization ?? '').replace(/^Bearer /, ''), TOKEN)) {
        return void res.writeHead(404).end(); // the control door answers its holder only
    }
    if (req.method === 'GET' && path === '/machines') {
        return void res
            .writeHead(200, { 'content-type': 'application/json' })
            .end(JSON.stringify([...standing.values()].map(({ dir, port }) => ({ dir, port }))));
    }
    if (req.method === 'GET' && path === '/stats') {
        // the pressure read — the fleet's ops eye folds these per pod:
        // RSS against the heap cap, standing machines against the shard
        return void res
            .writeHead(200, { 'content-type': 'application/json' })
            .end(JSON.stringify({ rss_mb: Number((process.memoryUsage().rss / 1048576).toFixed(1)), standing: standing.size }));
    }
    if (req.method === 'POST' && (path === '/stand' || path === '/park')) {
        const chunks: Buffer[] = [];
        req.on('data', chunk => chunks.push(chunk));
        await new Promise(done => req.on('end', done));
        let dir = '';
        try {
            dir = String(JSON.parse(Buffer.concat(chunks).toString()).dir ?? '');
        } catch {
            /* refused below */
        }
        if (dir === '') return void res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"body must be {\\"dir\\": string}"}');
        try {
            if (path === '/stand') {
                const stood = await stand(dir);
                return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ dir: stood.dir, port: stood.port }));
            }
            const parked = await park(dir);
            return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ parked }));
        } catch (cause: any) {
            console.error(JSON.stringify({ ts: new Date().toISOString(), level: 'error', event: 'pod.fault', dir, reason: String(cause?.message ?? cause) }));
            return void res.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({ error: String(cause?.message ?? cause) }));
        }
    }
    res.writeHead(404).end();
});
control.listen(PORT, HOST, () => {
    console.error(`pod: control on http://${HOST}:${PORT} (POST /stand, /park; GET /machines) — 0 machine(s) standing`);
});

// The process's close parks every machine it hosts — each to its own
// archive, so a pod restart is a replay, never a loss.
let closing = false;
const shutdown = async () => {
    if (closing) process.exit(130);
    closing = true;
    control.close();
    await Promise.allSettled([...standing.keys()].map(dir => park(dir)));
    process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// The orphan guard: when a supervisor names itself (POD_PARENT_PID),
// a pod that outlives it — a SIGKILLed parent never delivers SIGTERM —
// parks its machines and leaves instead of squatting the ports.
const parent = Number(process.env.POD_PARENT_PID ?? NaN);
if (Number.isFinite(parent)) {
    setInterval(() => {
        if (process.ppid !== parent) void shutdown();
    }, 5000).unref();
}
