import { createServer } from 'node:http';
import { createHash, timingSafeEqual, randomBytes } from 'node:crypto';

// The timing-safe secret compare — both sides sha256-hashed first, so
// equal lengths hold by construction and the compare leaks nothing,
// not even how long a secret is. The one idiom for every bearer door
// this repo stands (the pod's control door imports it; the server's
// own principal table pre-hashes with the same digest below).
export function sameSecret(presented: string, held: string) {
    return timingSafeEqual(createHash('sha256').update(presented).digest(), createHash('sha256').update(held).digest());
}

// The server — a TRANSPORT ADAPTER over the session door (the
// reference stack's server canon, its RFC-0028): it owns who (bearer
// tokens), wire (JSON in, SSE out), and limits — and nothing else. It
// never sees a store, a model or a computer; the session is the one
// handle it holds. It REFUSES TO START OPEN: no tokens, no server —
// an operator must decide who may speak before anything listens.
// TLS is the reverse proxy's business (the deployment's wall, not the
// adapter's); the health door is content-free and auth-free, the
// metrics door is not.
//
//   POST /input   {"text", attachments?, to?}  the world speaks — the focused agent's mailbox, or (to) a standing service's stdin   202
//   POST /attach  raw bytes         a ref out (needs an archive)  201
//   GET  /blob/<ref>                the bytes back, typed by their own magic
//   GET  /stream                    tokens + glass as SSE
//   GET  /backlog?before=&limit=    older feed pages off the journal
//   GET  /artifacts                 the registry's live names, read-only
//   GET  /artifact/<name>?v=N       one artifact at a pin: body or ref
//   GET  /vault                     the caller's vault: names + quarantine hints, never values
//   PUT  /vault/<NAME>              seal a value ({"value"} in the body; write-only)   201
//   DELETE /vault/<NAME>            forget one   204
//   POST /vault/quarantine/<id>     name a quarantined credential ({"name"})   201
//   DELETE /vault/quarantine/<id>   discard it unsealed   204
//   GET  /metrics                   the exhaust's fold, Prometheus text
//   GET  /healthz                   200, content-free, no auth
// host is named only when a deployment pins one — unset binds the
// platform default (dual-stack '::'), the reference stack's own shape:
// a single-stack loopback bind was measured unreachable over a Windows
// browser's ::1-first localhost (the WSL2 relay does not forward IPv6
// loopback onto an IPv4-only listener). The wall is the bearer token,
// never the bind — serve refuses to start without one.
export function serve({ session, metrics, tokens, sessions, owner, book, authPublic, origins = [], scheduler, harness, tasks, vaults, walls = {}, port = 9420, host, ready }: { session?: any; metrics?: any; tokens?: any; sessions?: any; owner?: string | undefined; book?: (() => Record<string, { role?: string; name?: string; email?: string }>) | undefined; authPublic?: string | undefined; origins?: any[]; scheduler?: any; harness?: any; tasks?: any; vaults?: any; walls?: { streams?: number; attachMb?: number }; port?: number; host?: any; ready?: Promise<any> }) {
    // The wire's own walls (§11.1), handed in by the composition root:
    // how many live /stream subscribers may stand, and how large one
    // /attach upload may be. 0 disarms the stream wall.
    const STREAMS = Number(walls.streams ?? 16);
    const ATTACH_MB = Number(walls.attachMb ?? 10);
    let streaming = 0;
    if (!Array.isArray(tokens) || tokens.length === 0) {
        throw new Error('server: refusing to start open — provide at least one bearer token');
    }
    // Multi-principal, statically (the reference stack's own fail-closed
    // form, its RFC-0028/0029 — "tok=name" names who speaks; ":admin" is
    // this machine's lean substitute for its per-record readers): a bare
    // token is the operator (admin — every prior deployment keeps
    // working); a named token is a MEMBER unless :admin says otherwise.
    // Members speak, watch and upload; the operator doors (tasks,
    // schedule, metrics, the harness socket) stay the admin's.
    // Provenance and door-scoping, not tenancy — one machine, one
    // register set, many mouths. A name is recognized only when the '='
    // tail LOOKS like one — so a secret's own '=' (base64 padding) stays
    // part of the secret, never a parse. Tokens are sha256-hashed before
    // compare (the reference's move): equal lengths by construction, the
    // comparison leaks nothing — not even how long a secret is.
    const NAME = /^[a-z0-9._-]+(:(admin|member))?$/i;
    const digest = (value: any) => createHash('sha256').update(value).digest();
    const principals = tokens.map(entry => {
        const eq = entry.indexOf('=');
        const tail = eq === -1 ? null : entry.slice(eq + 1);
        if (tail === null || !NAME.test(tail)) return { token: digest(entry), principal: 'operator', role: 'admin' };
        const [principal, role] = tail.split(':');
        return { token: digest(entry.slice(0, eq)), principal, role: role === 'admin' ? 'admin' : 'member' };
    });
    const statically = (req: any) => {
        // harnesses speak x-api-key (the Anthropic convention); windows
        // speak Bearer — one token set guards both doors
        const header = req.headers.authorization ?? '';
        const raw = header.startsWith('Bearer ') ? header.slice(7) : (req.headers['x-api-key'] ?? '');
        if (raw === '') return null;
        const presented = digest(raw);
        return principals.find(p => timingSafeEqual(p.token, presented)) ?? null;
    };
    // The chain (the reference stack's RFC-0043 §3): static tokens are
    // the first link and keep working unchanged; when a sessions link is
    // mounted (cmd/serve wires it from AUTH_URL), an identity-service
    // session admits its account holder — always a MEMBER, so the
    // operator doors stay behind tokens the operator handed out. The
    // link is fail-closed by construction — but a REFUSED session (401)
    // and an UNREACHABLE service (the link THROWS; 503 below) are
    // different answers: a 401 tells the human their token is wrong and
    // no window retries it; a booting auth child once wore that 401 and
    // froze every window on a truth that healed itself two seconds later.
    const authorized = async (req: any) => {
        const found = statically(req);
        if (found !== null) return { principal: found.principal, role: found.role };
        if (sessions === undefined) return null;
        const principal = await sessions({ authorization: req.headers.authorization });
        if (principal === undefined) return null;
        // The owner seam: a machine provisioned FOR an account holder
        // is theirs to operate, so the named owner's session is the
        // admin, not a guest — listed in the book or not.
        if (owner !== undefined && principal === owner) return { principal, role: 'admin' };
        // The members book (the sharing wall, cloud/SHARING.md): when a
        // book is mounted it GOVERNS the sessions — a listed principal
        // holds exactly its granted seat, an unlisted one holds none
        // (role null; the door refuses in words below). Fail-closed
        // twice: whoever routed the bytes here, the machine re-decides.
        // No book mounted keeps the shared-machine default verbatim:
        // every session a member.
        if (book === undefined) return { principal, role: 'member' };
        const held = book()[principal];
        if (held === undefined) return { principal, role: null };
        const name = held.name ?? held.email;
        return {
            principal,
            role: held.role === 'admin' ? 'admin' : held.role === 'viewer' ? 'viewer' : 'member',
            ...(typeof name === 'string' && name !== '' ? { name } : {}),
        };
    };
    const MEMBER_DOORS = new Set(['/input', '/stream', '/attach', '/agents', '/doors', '/residents', '/focus', '/kill', '/backlog', '/planes', '/roster', '/artifacts', '/vault', '/whoami']);
    // members see what they may send; /artifact/<name> rides with
    // /artifacts, and the vault doors are member doors BY DESIGN — every
    // principal manages exactly their own vault (the door scopes by the
    // token it already holds).
    const memberDoor = (path: any) => MEMBER_DOORS.has(path) || path.startsWith('/blob/') || path.startsWith('/artifact/') || path.startsWith('/vault/');
    // The viewer's seat is a SUBTRACTION from the member set — the watch
    // doors alone, no line in, no mutation, no vault (a viewer executes
    // nothing, so it has nothing to seal). Every door here is a read.
    const VIEWER_DOORS = new Set(['/stream', '/agents', '/doors', '/residents', '/backlog', '/planes', '/roster', '/artifacts', '/whoami']);
    const viewerDoor = (path: any) => VIEWER_DOORS.has(path) || path.startsWith('/blob/') || path.startsWith('/artifact/');

    // The wire's ONE mouth: every JSON door drinks its body here — the
    // byte guard is part of the drink, so a door cannot forget it (a
    // guard repeated per route was six chances to omit one; a new door
    // without a cap would buffer without bound). Bytes as Buffers ride
    // for the raw door (/attach); everyone else takes the string.
    const drink = (req: any, limit: any, raw = false) =>
        new Promise<any>(resolve => {
            const chunks: any[] = [];
            let size = 0;
            req.on('data', (chunk: any) => {
                size += chunk.length;
                if (size > limit) req.destroy(); // the wire's own byte guard
                else chunks.push(chunk);
            });
            req.on('end', () => resolve(raw ? Buffer.concat(chunks) : Buffer.concat(chunks).toString()));
        });

    // Readiness, distinct from liveness: the archive replay may still be
    // folding when the listener stands — a router that routes on
    // /healthz alone lands requests on a machine that accepts but cannot
    // yet answer. /readyz says 503 until the replay's fold completes; a
    // replay that FAULTS leaves it 503 honestly (the machine is up but
    // not whole). No ready promise handed in = ready at listen.
    let replayed = ready === undefined;
    ready?.then(() => (replayed = true), () => undefined);

    // No door may kill the process: an escaped throw — a line arriving
    // exactly while the session parks, a fault inside a detached
    // body-drink chain — would surface as an unhandled rejection; in a
    // pod that is an UNATTRIBUTED fault and buries the whole shard for
    // one caller's timing. Every handler and every detached chain lands
    // here instead: the truth in one answer, the process standing.
    const answered = (res: any, work: Promise<any>) =>
        work.catch((cause: any) => {
            const message = String(cause?.message ?? cause);
            const parking = message.includes('closed');
            if (!res.headersSent) {
                res.writeHead(parking ? 503 : 500, { 'content-type': 'application/json' }).end(
                    JSON.stringify({ error: parking ? 'the machine is parking — retry against its next stand' : message }),
                );
            } else res.end();
        });

    const server = createServer((req, res) => void answered(res, handle(req, res)));
    // The harness socket's three wire paths — the only doors the
    // /w/<name> attribution prefix may dress (below): a worker prefix
    // must never alias a machine door.
    const HARNESS_DOORS = new Set(['/v1/messages', '/v1/chat/completions', '/chat/completions']);
    // The lane a socket call lands on, resolved once for both wire
    // dialects: the /w/<name> path attribution wins; x-berry-agent
    // names a native context (the cooperative door lane); x-berry-plane
    // is the older cooperative worker id.
    const laneOf = (worker: string | null, headers: any) => {
        if (worker !== null) return { name: worker };
        const agent = Array.isArray(headers['x-berry-agent']) ? headers['x-berry-agent'][0] : headers['x-berry-agent'];
        if (typeof agent === 'string' && /^\d{1,9}$/.test(agent)) return { agent: Number(agent) };
        return { header: headers['x-berry-plane'] };
    };
    async function handle(req: any, res: any) {
        let path = new URL(req.url ?? '/', 'http://x').pathname;
        // The self-wire's attribution (the adapter bakes /w/<name> into
        // a service's base_url, so the machine itself named the caller —
        // no harness cooperation): the prefix is peeled here and rides
        // the request as the worker's name; the door logic below sees
        // the bare harness path it always saw.
        let worker: string | null = null;
        const wired = /^\/w\/([^/]+)(\/.+)$/.exec(path);
        if (wired !== null && HARNESS_DOORS.has(wired[2]!)) {
            try {
                worker = decodeURIComponent(wired[1]!);
            } catch {
                worker = wired[1]!;
            }
            path = wired[2]!;
        }
        // Browsers stay out unless origins are named (the reference
        // stack's RFC-0032 §2): "*" for dev, a comma-separated list for
        // production. The concrete origin is reflected, never the
        // literal "*" — and BEFORE every early door: the app's
        // heartbeat reads /healthz cross-origin too. The preflight
        // carries no token by the browser's own rules, so it is
        // answered before the door asks for one.
        const origin = req.headers.origin;
        if (origin !== undefined && (origins.includes('*') || origins.includes(origin))) {
            res.setHeader('access-control-allow-origin', origin);
            res.setHeader('access-control-allow-headers', 'authorization, content-type, x-api-key, anthropic-version');
            res.setHeader('access-control-allow-methods', 'GET, POST, PUT, DELETE, OPTIONS');
            res.setHeader('vary', 'origin');
        }
        if (req.method === 'OPTIONS') {
            return res.writeHead(204).end();
        }
        if (path === '/healthz') {
            // The body names WHO answers: the installer's port probe must
            // tell this machine from any dev server that 200s every path
            // (observed live: a foreign server answered /healthz and was
            // mistaken for us). Callers that only read res.ok keep working.
            return res.writeHead(200).end('ratchet');
        }
        if (path === '/readyz') {
            // auth-free like /healthz: readiness probes carry no tokens
            return replayed
                ? res.writeHead(200).end('ratchet')
                : res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":"the archive is still replaying — not ready"}');
        }
        if (req.method === 'GET' && path === '/auth-config') {
            // The sign-in discovery — public like /healthz: a window asks
            // the MACHINE how one signs in here, and gets the identity
            // service's address (accounts) or null (tokens-only). One
            // window codebase then works identically against any
            // machine, wherever it resides — the
            // difference is the machine's answer, never the window's code.
            return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ auth: authPublic ?? null }));
        }
        let who;
        try {
            who = await authorized(req);
        } catch {
            // the door's second link is down, not the token wrong — 503
            // names the true state (fail-closed either way: nobody is
            // admitted), and a window knocks at a 503 where a 401 would
            // rightly stop it
            return res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":"the auth link is unreachable — the door stays shut"}');
        }
        if (who === null) {
            return res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"unauthorized"}');
        }
        if (who.role === null) {
            // a valid session, no seat: the book governs and does not
            // name this principal — 403, not 401 (the token is fine,
            // the machine is not theirs)
            return res.writeHead(403, { 'content-type': 'application/json' }).end('{"error":"this machine\'s book does not name you — ask its owner for a seat"}');
        }
        if (who.role !== 'admin' && !memberDoor(path)) {
            return res.writeHead(403, { 'content-type': 'application/json' }).end('{"error":"the operator doors are the admin\'s"}');
        }
        if (who.role === 'viewer' && !viewerDoor(path)) {
            return res.writeHead(403, { 'content-type': 'application/json' }).end('{"error":"a viewer\'s seat is read-only"}');
        }
        if (req.method === 'GET' && path === '/whoami') {
            // The mirror: who this token speaks as — the server's own
            // knowledge (it held the token; the same fact it stamps on
            // /input lines). A window uses it to draw the caller's own
            // letters as the caller, not as mail from a stranger.
            return res.writeHead(200, { 'content-type': 'application/json' }).end(
                JSON.stringify({ principal: who.principal, role: who.role, ...(who.name !== undefined ? { name: who.name } : {}) }),
            );
        }
        if (req.method === 'POST' && path === '/input') {
            void answered(res, drink(req, 1_000_000).then(async body => {
                let text, attachments, to;
                try {
                    ({ text, attachments, to } = JSON.parse(body));
                } catch {
                    return res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"body must be {\\"text\\": string}"}');
                }
                // ONE channel in, the addressee named at the branch (the
                // session door decides, never a second wire door): absent
                // `to`, the line is the world speaking to the focused
                // agent — the standing shape below; `to` names a STANDING
                // SERVICE and the line types onto its stdin (TRANSPORT §5,
                // the guest worker's ear — the same seam the connect
                // door's stdin operand crosses). A typed line is bytes:
                // attachments ride the machine's own mailbox only, and
                // nothing is journaled here — a worker whose model calls
                // cross the harness socket surfaces the line as witnessed
                // trajectory the moment it speaks it back (a record minted
                // HERE would be a turn the guest never consumed).
                if (typeof to === 'string' && to !== '') {
                    if (typeof text !== 'string' || text === '') {
                        return res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"a typed line needs text"}');
                    }
                    if (Array.isArray(attachments) && attachments.length > 0) {
                        return res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"a stdin line is bytes — attachments ride the machine\'s own mailbox (drop \\"to\\")"}');
                    }
                    const verdict = await session.send(text, undefined, undefined, to);
                    if (verdict === 'ok') return res.writeHead(202, { 'content-type': 'application/json' }).end('{"accepted":true}');
                    if (verdict === 'missing') return res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"no service stands under that name"}');
                    return res.writeHead(409, { 'content-type': 'application/json' }).end(JSON.stringify({ error: `the service has no ear for a typed line (${verdict})` }));
                }
                // A wordless ATTACHMENT line is a real line: the labels the
                // session composes speak for it (kind, address, filename) —
                // only a line with neither words nor refs says nothing.
                if (typeof text !== 'string' || (text.length === 0 && !(Array.isArray(attachments) && attachments.length > 0))) {
                    return res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"body must be {\\"text\\": string} (empty only with attachments)"}');
                }
                // The intake — the wire's metal detector, and the ONE
                // point where a pasted credential is not yet on the
                // eternal journal (§10: past this line there is no
                // redaction). A NAME=value paste seals into the
                // sender's vault, a bare credential quarantines, and
                // the LINE THE MACHINE RECEIVES already says where the
                // value went. Fail-open on the vault's own fault: a
                // line is never dropped — it passes unredacted and the
                // sentry (machine/pin.ts) still guards the echo.
                let sealed = [];
                let quarantined = [];
                if (vaults) {
                    try {
                        ({ text, sealed, quarantined } = vaults.intake(who.principal, text));
                    } catch {
                        // the vault medium failed, not the wire — the line rides as sent
                    }
                }
                // The ADMIN's line is the operator's: plain text, user
                // role, NO envelope — the machine is theirs and their
                // voice is the bare voice. A MEMBER's line lands as a
                // LETTER wearing the sender's identity (CANON §6 — the
                // room hears WHO speaks, and the model can no more forge
                // a member's line than the operator's): via 'member',
                // from the principal, the display name when the book
                // holds one. The role decides the dress, whichever door
                // the caller came through — a named token's member and a
                // session's member speak identically.
                try {
                    if (who.role === 'admin') session.send(text, attachments);
                    else session.send(text, attachments, { via: 'member', from: who.principal, ...(who.name !== undefined ? { name: who.name } : {}) });
                } catch (cause: any) {
                    const message = String(cause?.message ?? cause);
                    // the INTAKE wall is backpressure, not a fault: 429
                    // tells the sender to retry after the drain; every
                    // other throw rides the answered() net (a parking
                    // machine → 503)
                    if (message.includes('INTAKE')) {
                        return res.writeHead(429, { 'content-type': 'application/json' }).end(JSON.stringify({ error: message }));
                    }
                    throw cause;
                }
                return res.writeHead(202, { 'content-type': 'application/json' }).end(
                    JSON.stringify({ accepted: true, ...(sealed.length + quarantined.length > 0 ? { sealed, quarantined } : {}) }),
                );
            }));
            return;
        }
        if (req.method === 'POST' && path === '/attach' && session.attach) {
            // The upload door: raw bytes in, a content-identity ref out —
            // the world composes the ref into a later /input line. The
            // magic-byte wall stands where bytes always land, behind the
            // session's attach; the door owns only the wire and its
            // ATTACH_MB wall (10 MB default). No archive mounted — no door (404 below, the
            // absent-plane convention).
            void answered(res, drink(req, ATTACH_MB * 1_000_000, true).then(async bytes => {
                try {
                    const declared = req.headers['content-type'] ?? 'application/octet-stream';
                    const minted = await session.attach(bytes.toString('base64'), declared);
                    res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify(minted));
                } catch (e: any) {
                    res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: String(e.message ?? e) }));
                }
            }));
            return;
        }
        if (req.method === 'GET' && path.startsWith('/blob/') && session.blob) {
            // The egress half of the upload door: content identity means
            // the answer never changes — the cache may keep it forever.
            return session.blob(path.slice('/blob/'.length)).then((held: any) => {
                if (held === null) {
                    return res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"the blob plane does not hold it"}');
                }
                const bytes = Buffer.from(held.data, 'base64');
                return res.writeHead(200, {
                    'content-type': held.media_type,
                    'content-length': bytes.length,
                    'cache-control': 'private, max-age=31536000, immutable',
                }).end(bytes);
            });
        }
        if (req.method === 'GET' && path === '/artifacts' && session.artifacts) {
            // The registry, read-only — the viewer's list: every live
            // name at its current version; media artifacts carry ref
            // and type so the list says what a name IS in one trip. The
            // session joins the archive replay first — awaited here.
            return Promise.resolve(session.artifacts())
                .then(listed => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(listed)))
                .catch(() => res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"the registry did not answer"}'));
        }
        if (req.method === 'GET' && path.startsWith('/artifact/') && session.artifact) {
            // One artifact at a pin — the viewer's read: ?v=N walks the
            // version line (v1..current answer forever — the ratchet),
            // no pin reads the latest. One shape either way: text rides
            // as body, media as its ref through the blob door.
            const query = new URL(req.url ?? '/', 'http://x').searchParams;
            const v = Number(query.get('v'));
            return Promise.resolve(
                session.artifact(decodeURIComponent(path.slice('/artifact/'.length)), Number.isInteger(v) && v > 0 ? v : null),
            )
                .then(found => {
                    if (found === null) {
                        return res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"no artifact answers that name and pin"}');
                    }
                    return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(found));
                })
                .catch(() => res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"the registry did not answer"}'));
        }
        if (req.method === 'GET' && path === '/agents' && session.agents) {
            // Who runs now — the agents pane's truth, sampled at the door.
            return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(session.agents()));
        }
        if (req.method === 'GET' && path === '/doors' && session.doors) {
            // The standing public doors — [{name, links}]: the window's
            // browser pane SEEDS from this read (a reloaded window must
            // not lose a dashboard that still serves); the live opens
            // ride the glass (resident-bind / resident-link).
            return Promise.resolve(session.doors())
                .then((listed: any) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(listed)))
                .catch(() => res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"the doors did not answer"}'));
        }
        if (req.method === 'GET' && path === '/residents' && session.residents) {
            // The standing residents — [{name, kind, since}]: the
            // parking question. A hypervisor that would park this
            // machine asks HERE first — a park takes standing residents
            // down, and what cannot be seen must not be parked.
            return Promise.resolve(session.residents())
                .then((listed: any) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(listed)))
                .catch(() => res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"the residents did not answer"}'));
        }
        if (req.method === 'GET' && path === '/planes' && session.foreignPlanes) {
            // The foreign planes — the guest workers' rail (M3): each a
            // distinct plane id with its name when the self-wire granted
            // one, count + last-seen, whether its service stands (an
            // open ear for /speak), and its VISITS — the worker's
            // conversations as the socket demultiplexed them, each with
            // a label. The window lists chats off this one read and
            // pages one with backlog?plane=&visit=. Derived off the
            // journal, read-only.
            return Promise.resolve(session.foreignPlanes())
                .then((listed: any) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(listed)))
                .catch(() => res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"the planes did not answer"}'));
        }
        if (req.method === 'GET' && path === '/roster' && session.roster) {
            // THE ROSTER — the one list (docs/RESIDENT.md §F): every
            // life on the machine as one shape, name-keyed, no kind.
            // The window draws its whole rail from this single read;
            // /agents and /planes keep serving until every window moved.
            return Promise.resolve(session.roster())
                .then((listed: any) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(listed)))
                .catch(() => res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"the roster did not answer"}'));
        }
        if (req.method === 'GET' && path === '/backlog' && session.backlog) {
            // The look back's older pages — the window's infinite
            // scroll: frames BEFORE a trajectory coordinate (the seq
            // the oldest shown frame carries), whole records only. No
            // cursor pages the tail — the same view /stream replays.
            // Empty means the journal's beginning: the scroll's end.
            const query = new URL(req.url ?? '/', 'http://x').searchParams;
            const before = Number(query.get('before'));
            const limit = Number(query.get('limit'));
            // `plane` selects a foreign plane (the harness socket's guest
            // trajectory) instead of the live foreground — ABSENT must
            // stay foreground, so a bare read is unchanged: Number(null)
            // is 0 (a real plane id), so presence is tested on the raw
            // string, never the coerced number. Attributed planes are
            // NEGATIVE ids — the signed form is a lawful selection.
            // `visit` cuts the plane to one of the guest's conversations.
            const planeRaw = query.get('plane');
            const plane = planeRaw !== null && /^-?\d+$/.test(planeRaw) ? Number(planeRaw) : null;
            const visitRaw = query.get('visit');
            const visit = visitRaw !== null && /^\d+$/.test(visitRaw) ? Number(visitRaw) : null;
            return session
                .backlog(
                    Number.isInteger(limit) && limit > 0 ? Math.min(limit, 500) : 50,
                    Number.isInteger(before) && before > 0 ? before : null,
                    plane,
                    visit,
                )
                .then((past: any) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(past)))
                .catch(() => res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"the journal did not answer"}'));
        }
        if (req.method === 'POST' && path === '/focus' && session.focus) {
            // The window's job control (the TUI's /fg over the wire):
            // focus decides whose mailbox the world's lines land in and
            // whose tokens stream — a member door, because watching IS
            // the member's right and the machine is one room.
            void answered(res, drink(req, 10_000).then(body => {
                let agent;
                try {
                    ({ agent } = JSON.parse(body));
                } catch {
                    return res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"body must be {\\"agent\\": number}"}');
                }
                if (!Number.isInteger(agent) || !session.focus(agent)) {
                    return res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"no such agent"}');
                }
                return res.writeHead(200, { 'content-type': 'application/json' }).end('{"focused":true}');
            }));
            return;
        }
        if (req.method === 'POST' && path === '/kill' && session.kill) {
            // The window's close button on one agent (the TUI's /kill
            // over the wire) — a member door like /focus: one room, and
            // closing a pane is the watcher's right. The machine's own
            // wall still refuses the last live agent (409 — the machine
            // is closed, never emptied).
            void answered(res, drink(req, 10_000).then(body => {
                let agent;
                try {
                    ({ agent } = JSON.parse(body));
                } catch {
                    return res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"body must be {\\"agent\\": number}"}');
                }
                if (!Number.isInteger(agent) || !session.agents().some((held: any) => held.agent === agent)) {
                    return res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"no such agent"}');
                }
                if (!session.kill(agent)) {
                    return res.writeHead(409, { 'content-type': 'application/json' }).end('{"error":"the last live agent stays — close the machine instead"}');
                }
                return res.writeHead(200, { 'content-type': 'application/json' }).end('{"killed":true}');
            }));
            return;
        }
        if (path === '/vault' && vaults) {
            // The vault manager's list — NAMES and quarantine hints,
            // never values (the port's own law, held at the door too:
            // a sealed value is write-only over the wire).
            if (req.method === 'GET') {
                return vaults
                    .quarantined(who.principal)
                    .then((quarantine: any) =>
                        res.writeHead(200, { 'content-type': 'application/json' }).end(
                            JSON.stringify({ names: vaults.names(who.principal), quarantine }),
                        ),
                    )
                    .catch(() => res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"the vault did not answer"}'));
            }
        }
        if (path.startsWith('/vault/quarantine/') && vaults) {
            // Naming what arrived bare: adopt seals the quarantined
            // value under a lawful name; discard forgets it unsealed.
            const id = decodeURIComponent(path.slice('/vault/quarantine/'.length));
            if (req.method === 'POST') {
                void answered(res, drink(req, 10_000).then(async body => {
                    try {
                        await vaults.adopt(who.principal, id, JSON.parse(body).name);
                        res.writeHead(201, { 'content-type': 'application/json' }).end('{"sealed":true}');
                    } catch (e: any) {
                        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: String(e.message ?? e) }));
                    }
                }));
                return;
            }
            if (req.method === 'DELETE') {
                vaults.discard(who.principal, id);
                return res.writeHead(204).end();
            }
        }
        if (path.startsWith('/vault/') && vaults) {
            const name = decodeURIComponent(path.slice('/vault/'.length));
            if (req.method === 'PUT') {
                // the value rides the body, never the path — a URL is
                // logged by every proxy on the way (the stdin canon of
                // cmd/secret.ts, translated to the wire)
                void answered(res, drink(req, 100_000).then(body => {
                    try {
                        vaults.seal(who.principal, name, JSON.parse(body).value);
                        res.writeHead(201, { 'content-type': 'application/json' }).end('{"sealed":true}');
                    } catch (e: any) {
                        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: String(e.message ?? e) }));
                    }
                }));
                return;
            }
            if (req.method === 'DELETE') {
                vaults.forget(who.principal, name);
                return res.writeHead(204).end();
            }
        }
        if (req.method === 'GET' && path === '/stream') {
            // the subscriber wall: every open stream is a held socket and
            // a write per frame — past the wall the door refuses honestly
            // instead of degrading every window at once
            if (STREAMS > 0 && streaming >= STREAMS) {
                return res.writeHead(429, { 'content-type': 'application/json' }).end('{"error":"too many open streams — the STREAMS wall; close a window and retry"}');
            }
            streaming += 1;
            // The slot's release stands BEFORE any await: a client that
            // hangs up during the look back below would otherwise close
            // before the handler is registered — the slot leaks, and a
            // few such hang-ups wedge the wall at 429 with nobody
            // actually watching. One release, idempotent, whatever the
            // order of close, replay and subscription.
            let off: any = null;
            let heartbeat: any = null;
            let released = false;
            const release = () => {
                if (released) return;
                released = true;
                streaming -= 1;
                if (heartbeat !== null) clearInterval(heartbeat);
                if (off !== null) off();
            };
            req.on('close', release);
            res.writeHead(200, {
                'content-type': 'text/event-stream',
                'cache-control': 'no-cache',
                connection: 'keep-alive',
            });
            // The door introduces itself at once: node holds headers back
            // until the first write, and a client awaiting them over a
            // quiet machine would wait forever. An SSE comment is the
            // protocol's own hello.
            res.write(':connected\n\n');
            // The look back: a reopened window continues instead of
            // starting blank — the last feed lines replayed off the
            // journal BEFORE the live subscription. Chronology over
            // completeness: a frame born during the replay is missed;
            // the journal still holds it. A broken journal must not
            // kill the live wire.
            if (session.backlog) {
                try {
                    const past = await session.backlog(50);
                    if (past.length > 0) {
                        res.write(`data: ${JSON.stringify({ type: 'event', event: 'backlog', n: past.length })}\n\n`);
                        for (const entry of past) res.write(`data: ${JSON.stringify({ type: 'past', ...entry })}\n\n`);
                    }
                } catch {
                    // the past is a courtesy; the stream lives on
                }
            }
            if (released) return; // the client left during the look back
            // per-token 'seed' frames stay off the wire — they aggregate
            // at 'begin', exactly as the human window renders them
            off = session.stream((frame: any) => {
                if (frame.type === 'event' && frame.event === 'seed') return;
                res.write(`data: ${JSON.stringify(frame)}\n\n`);
            });
            // The run-state marker: who runs NOW, said in stream order. A
            // window (re)opening mid-turn must not assume rest until the
            // next frame happens by — an agent deep in a long call emits
            // nothing for minutes, and a reload without the marker shows
            // a finished machine over a working one. Sampled in the same
            // synchronous breath as the subscription above, so every
            // frame before this line is older than the sample and every
            // frame after it is newer — no race by construction.
            if (session.agents) {
                const held = session.agents();
                const marker = {
                    type: 'event',
                    event: 'running',
                    fg: held.find((a: any) => a.focused)?.agent ?? null,
                    agents: held.filter((a: any) => a.resting !== true).map((a: any) => a.agent),
                    // the computer-act counter: a resubscribing window
                    // compares and catches up on acts its torn stream
                    // never delivered (the browser pane's re-read)
                    ...(typeof session.acts === 'function' ? { acts: session.acts() } : {}),
                };
                res.write(`data: ${JSON.stringify(marker)}\n\n`);
            }
            // The unfinished burst rides right behind the marker: words
            // the foreground has said that are not yet on M (the journal
            // replay above cannot hold them). One token frame seeds the
            // subscriber's live bubble; the live tokens that follow grow
            // it — a window reopening mid-sentence sees the sentence.
            if (typeof session.spoken === 'function') {
                const partial = session.spoken();
                if (partial !== '') res.write(`data: ${JSON.stringify({ type: 'token', token: partial })}\n\n`);
            }
            // The keepalive: an SSE comment every 30 s. A half-open
            // socket (a closed laptop, a dead NAT entry) never says
            // close on its own — the write is what surfaces the death,
            // and the death is what frees the slot.
            heartbeat = setInterval(() => res.write(':hb\n\n'), 30_000);
            heartbeat.unref?.();
            return;
        }
        if (path === '/schedule' && scheduler) {
            if (req.method === 'GET') {
                return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(scheduler.list()));
            }
            if (req.method === 'POST') {
                void answered(res, drink(req, 100_000).then(async body => {
                    try {
                        const id = await scheduler.add(JSON.parse(body));
                        res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ id }));
                    } catch (e: any) {
                        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: String(e.message ?? e) }));
                    }
                }));
                return;
            }
        }
        if (req.method === 'DELETE' && path.startsWith('/schedule/') && scheduler) {
            return scheduler.retire(path.slice('/schedule/'.length)).then((gone: any) =>
                res.writeHead(gone ? 204 : 404).end(),
            );
        }
        if (req.method === 'POST' && path === '/v1/messages' && harness) {
            // harness contexts are large; the guard is generous
            void answered(res, drink(req, 50_000_000).then(async body => {
                let request;
                try {
                    request = JSON.parse(body);
                } catch {
                    return res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"type":"invalid_request_error","message":"body must be JSON"}}');
                }
                // the lane this caller lands on — the self-wire's own
                // /w/<name> attribution when the prefix rode the path;
                // x-berry-agent names a NATIVE context (the cooperative
                // door lane, RESIDENT §D — the shipped harness's own
                // wire, admin-gated with the rest of this door); else
                // the cooperative x-berry-plane header. The socket alone
                // resolves the foreign spellings into the negative space.
                const lane = laneOf(worker, req.headers);
                try {
                    if (request.stream) {
                        // the protocol's own event stream: start, one text
                        // block streamed, tool_use blocks whole, delta, stop
                        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
                        const event = (type: any, data: any) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
                        let opened = false;
                        const reply = await harness.complete(request, (token: any) => {
                            if (!opened) {
                                opened = true;
                                event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
                            }
                            event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: token } });
                        }, lane);
                        const envelope = harness.envelope(request, reply);
                        // message_start rides after completion here — the
                        // envelope needs the usage; clients buffer by event
                        // type, not arrival order, and the text deltas
                        // already flowed live above
                        event('message_start', { type: 'message_start', message: { ...envelope, content: [], stop_reason: null, usage: { ...envelope.usage, output_tokens: 0 } } });
                        if (opened) event('content_block_stop', { type: 'content_block_stop', index: 0 });
                        let index = opened ? 1 : 0;
                        for (const block of reply.content.filter((b: any) => b.type === 'tool_use')) {
                            event('content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } });
                            event('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input ?? {}) } });
                            event('content_block_stop', { type: 'content_block_stop', index });
                            index++;
                        }
                        event('message_delta', { type: 'message_delta', delta: { stop_reason: envelope.stop_reason, stop_sequence: null }, usage: { output_tokens: envelope.usage.output_tokens } });
                        event('message_stop', { type: 'message_stop' });
                        return res.end();
                    }
                    const reply = await harness.complete(request, undefined, lane);
                    return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(harness.envelope(request, reply)));
                } catch (e: any) {
                    const failed = JSON.stringify({ type: 'error', error: { type: 'api_error', message: String(e?.message ?? e) } });
                    if (res.headersSent) res.end(`event: error\ndata: ${failed}\n\n`);
                    else res.writeHead(500, { 'content-type': 'application/json' }).end(failed);
                    return;
                }
            }));
            return;
        }
        if (req.method === 'POST' && (path === '/v1/chat/completions' || path === '/chat/completions') && harness) {
            // The harness socket's OpenAI FACE (M4): a foreign harness on
            // the OpenAI wire, decoded into the machine's block dialect,
            // run on the machine's OWN model (harness.complete), encoded
            // back into an OpenAI completion. Same foreign plane, same
            // wallet — the harness runs on the machine's provider/model
            // whatever it asked for. The transport owns the OpenAI wire
            // shapes here, as it owns the Anthropic ones above.
            void answered(res, drink(req, 50_000_000).then(async body => {
                let payload;
                try {
                    payload = JSON.parse(body);
                } catch {
                    return res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"message":"body must be JSON","type":"invalid_request_error"}}');
                }
                const lane = laneOf(worker, req.headers);
                const request = harness.decodeOpenAI(payload);
                try {
                    if (payload.stream) {
                        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
                        const id = `chatcmpl-${randomBytes(12).toString('hex')}`;
                        const created = Math.floor(Date.now() / 1000);
                        const asked = request.model ?? 'model';
                        const chunk = (delta: any, finish: any = null, usage: any = undefined) =>
                            res.write(
                                `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: asked, choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`,
                            );
                        chunk({ role: 'assistant', content: '' }); // the opening frame the OpenAI wire expects
                        const reply = await harness.complete(request, (token: any) => chunk({ content: token }), lane);
                        const envelope = harness.openaiEnvelope(request, reply);
                        const message = envelope.choices[0].message;
                        // tool_calls ride whole after the text (the Anthropic route's own shape, in this dialect)
                        (message.tool_calls ?? []).forEach((call: any, i: number) => chunk({ tool_calls: [{ index: i, id: call.id, type: 'function', function: call.function }] }));
                        chunk({}, envelope.choices[0].finish_reason, payload.stream_options?.include_usage ? envelope.usage : undefined);
                        res.write('data: [DONE]\n\n');
                        return res.end();
                    }
                    const reply = await harness.complete(request, undefined, lane);
                    return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(harness.openaiEnvelope(request, reply)));
                } catch (e: any) {
                    const failed = JSON.stringify({ error: { message: String(e?.message ?? e), type: 'api_error' } });
                    if (res.headersSent) res.end(`data: ${failed}\n\n`);
                    else res.writeHead(500, { 'content-type': 'application/json' }).end(failed);
                    return;
                }
            }));
            return;
        }
        if (path === '/tasks' && tasks) {
            if (req.method === 'GET') {
                return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(tasks.list()));
            }
            if (req.method === 'POST') {
                void answered(res, drink(req, 1_000_000).then(async body => {
                    try {
                        const id = await tasks.create(JSON.parse(body));
                        res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ id }));
                    } catch (e: any) {
                        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: String(e.message ?? e) }));
                    }
                }));
                return;
            }
        }
        if (path.startsWith('/tasks/') && tasks) {
            const id = path.slice('/tasks/'.length);
            if (req.method === 'GET') {
                const task = tasks.get(id);
                if (!task) return res.writeHead(404).end();
                return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(task));
            }
            if (req.method === 'DELETE') {
                return tasks.cancel(id).then((gone: any) => res.writeHead(gone ? 204 : 404).end());
            }
        }
        if (req.method === 'GET' && path === '/metrics') {
            return res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' }).end(metrics.render(session.stats()));
        }
        res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not found"}');
    }

    return new Promise<any>(resolve => {
        server.listen(port, host, () => resolve(server));
    });
}
