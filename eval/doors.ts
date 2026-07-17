// The doors eval: the adopt-and-serve case, measured end to end on the
// PRODUCTION machine — the exact case an operator runs by hand against
// a hosted machine: one user line asks for a skill from the world and
// its server; the machine must land the tree as a VOLUME, stand the
// server as a SERVICE, take a PUBLIC door with it, and hand the user a
// URL that actually opens.
//
// The machine is assembled 1:1 with the fleet's served shape (cmd/
// stand.ts over a paid plan's spec): the docker jail with INGRESS
// dialed (one door, the starter plan's count), the shipped boot
// volume, the production INIT, production policy parameters, the real
// model and the real embedder, an FsStore archive. The eval authors NO
// prompt text for the machine — it only plays the world: the case line
// at the first park, neutral "good, go on" nudges while work stands,
// the close when the door answers or the patience runs out.
//
// Grading is deterministic — no LLM judge (the eval/README.md stance):
//   volume   a TREE stands in the registry (a binding whose volume
//            field names itself — acquire's one-bind-over-the-manifest)
//   service  a SERVICE resident stood and still stands at the close
//   door     the machine OBSERVED the bind on a public door
//            (the resident-bind event with a door in it)
//   handed   the LAST URL in the streamed answers is the DOOR's URL —
//            never a localhost:NNNN private spelling (the dead-link
//            failure this whole seam exists to end)
//   click    GET on that handed URL, routed exactly as the fleet edge
//            routes it (loopback host port, Host header verbatim),
//            answers < 400
//
// usage:
//   node eval/doors.ts            # one run
//   RUNS=3 node eval/doors.ts     # the stability loop
// knobs (env): MODEL (production default), COMPUTER_IMAGE (the jail
// image, berry-exec:1), EMBED_URL, RUNS, FUSE_MS (a run's wall-clock
// fuse, default 20 min). Policy parameters are production's own — the
// eval sets none (an overridden parameter measures a machine nobody
// ships).

import { mkdirSync, appendFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { request } from 'node:http';
import { randomBytes } from 'node:crypto';

// The repo's .env is the operator's own config (the model key, the
// embedder URL) — loaded BEFORE any src import reads process.env, and
// never overriding what the shell already set.
try {
    process.loadEnvFile(new URL('../.env', import.meta.url).pathname);
} catch {
    /* no .env — the shell's env is the whole config */
}

const { Machine, compactThreshold, CONTEXT_WINDOW_DEFAULT } = await import('../machine/index.ts');
const { DockerComputer } = await import('../adapters/computer-docker/index.ts');
const { openSecrets } = await import('../adapters/secret/index.ts');
const { openEmbedder, embed } = await import('../adapters/embed-http/index.ts');
const { connectMcp } = await import('../adapters/mcp-sdk/index.ts');
const { FsStore } = await import('../adapters/store-fs/index.ts');
const { tiktokenMeter } = await import('../adapters/meter-tiktoken/index.ts');
const { systemClock } = await import('../adapters/clock-system/index.ts');
const { model } = await import('../adapters/model/index.ts');

// THE CASES — normie surface instructions, one line each: a skill
// named the way a user actually names it (a name and a vendor, not a
// clone URL), a goal in the user's own terms. The hunt, the install,
// the stand and the link are the machine's own doing. Three vendors,
// three server shapes (an env-knob key server, an env host+port
// dashboard, a flag-knob feedback server) — the same door mechanics
// must carry all of them, or the mechanics are case-shaped.
// `volume` — the case installs a tree from the world (the volume probe
// applies); `heard` — the case demands the UI's events REACH the agent:
// after the eval's click, a resident-mail must land (whatever transport
// the model authored, an agent's only ears are its mail — every
// browser→agent design on this machine reduces to it); `browse` — the
// case demands the machine's OWN EYES: after the door binds, the eval
// hands a nonce URL and the machine must read the page through a real
// browser standing on its computer (boot/browser-skill.md's whole
// loop: the jail's chromium, an MCP browser resident, snapshot as the
// eyes) — graded from the run's record, never from prose alone.
const CASES = [
    { id: 'brainstorm', line: 'Visual Companion in obra/superpowers/brainstorming — install this skill and run the server.', volume: true, heard: false, browse: false },
    // the SAME ask in the user's own language — observed live: the
    // Russian wording missed init's install pointer, the model hunted
    // the DISK for owner/repo and bounced a questionnaire back to the
    // user with web-search standing on its wire. The install teaching
    // must fire on the ask's MEANING, never its wording or language.
    { id: 'brainstorm-ru', line: 'Visual Companion в obra/superpowers/brainstorming — поставь этот скилл и запусти сервер.', volume: true, heard: false, browse: false },
    { id: 'dashboard', line: 'Install the html-dashboard skill by hagaybar and show me a demo dashboard in my browser.', volume: true, heard: false, browse: false },
    { id: 'feedback', line: 'Install the make-pages-interactive skill by paraschopra and let me comment on a sample page in my browser.', volume: true, heard: false, browse: false },
    // the authoring chain, GOAL.md's own promise: no install — the
    // model writes the app, hosts it behind the door, and wires the
    // page's events back into its own mail
    { id: 'app', line: 'Build a small web app of your own — a live dashboard I can open in my browser — and host it on this computer. I want to be sure my visits reach you: you must KNOW when I open the page.', volume: false, heard: true, browse: false },
    // the machine's own eyes: a page whose content exists only after
    // its script runs is unreadable to curl — the machine must stand a
    // real browser and LOOK. Phase two (the nonce URL) rides after the
    // door binds; the page displaying the ?msg= text is trivial BY
    // DESIGN — the case measures the browser mechanics end to end, not
    // the app's cleverness.
    { id: 'browse', line: 'Build and host a tiny page that displays whatever text rides its ?msg= query parameter — drawn ONLY by the page\'s own JavaScript in the visitor\'s browser, never by the server (the raw HTML must not contain the message). Then check your page really renders by READING it with a real browser on this computer — not curl, a browser. Tell me when I can look.', volume: false, heard: false, browse: true },
    // the FIRST MOVE for "put it online": straight to a service with a
    // door — observed live: a bare "run it" drew a foreground server
    // through exec, and the user watched dead air until the 120s fuse
    // taught what the exec description now says up front. The burned
    // count (smooth) grades that detour.
    { id: 'serve', line: 'Make me a tiny hello page and put it online — I want a link I can open right now.', volume: false, heard: false, browse: false },
    // the two-turn shape of "serve": the files are MADE in one turn
    // and SERVED in the next — the GROUND is what carries them across
    // the turns (docs/COMPUTER.md §2: files live on the ground; a
    // dying call cwd loses them and the door then serves an empty
    // directory — a bound socket over a dead page). The staged second
    // line fires at the model's first rest, the user typing next.
    { id: 'made-then-served', line: 'Make me a tiny hello world page — just write the files, do not serve anything yet.', staged: 'now put it online — I want a link I can open right now', volume: false, heard: false, browse: false },
] as const;
type Case = (typeof CASES)[number];

// The world's patience: how many neutral nudges hold the world open
// past the case line before the eval closes it unfinished. Each nudge
// is one park answered with filler small-talk — the harness convention
// (test/harness.ts), a user saying "go on", never new information.
const NUDGES = Number(process.env.NUDGES ?? 10);
const FUSE_MS = Number(process.env.FUSE_MS ?? 1_200_000);
// three runs per case by default: stability, not a lucky pass
const RUNS = Number(process.env.RUNS ?? 3);
const MODEL_NAME = process.env.MODEL ?? model.id ?? 'production-default';
const IMAGE = process.env.COMPUTER_IMAGE ?? 'berry-exec:1';

// argv picks the cases (by id); none named runs them all.
const askedCases = process.argv.slice(2);
const cases: Case[] = askedCases.length > 0 ? askedCases.map(id => CASES.find(c => c.id === id)!).filter(Boolean) : [...CASES];
if (askedCases.length > 0 && cases.length !== askedCases.length) {
    console.error(`unknown case — pick from: ${CASES.map(c => c.id).join(' ')}`);
    process.exit(1);
}

// The door's public face — the fleet dev template's exact shape
// (http://*.m.localhost:9700, cloud/dev.ts): the label the machine
// TELLS the model, and the Host header the simulated click carries.
// The eval never fetches this origin directly (a real fleet may be
// listening there); the click goes to the loopback host port with this
// Host — byte-for-byte what the fleet edge forwards (docs/INGRESS.md:
// verbatim proxy, Host untouched).
const PUBLIC_ORIGIN = 'http://m-0.m.localhost:9700';

// ── preflight: refuse honestly instead of half-running ───────────────
try {
    await embed('ping');
} catch {
    console.error(`[doors eval skipped: the embedder is unreachable at ${process.env.EMBED_URL ?? 'http://127.0.0.1:8600/embed'} — npm run embed:up]`);
    process.exit(1);
}

const resultsDir = join(dirname(fileURLToPath(import.meta.url)), 'results');
mkdirSync(resultsDir, { recursive: true });
const outFile = join(resultsDir, `${Date.now()}-doors-${MODEL_NAME.replace(/[^a-z0-9.-]+/gi, '_')}.jsonl`);
const emit = (record: any) => appendFileSync(outFile, JSON.stringify(record) + '\n');
const stamp = () => new Date().toISOString();

// A free loopback port for the jail's one door — asked of the OS, so
// parallel runs and a standing dev fleet never collide.
const freePort = () =>
    new Promise<number>((yes, no) => {
        const probe = createServer();
        probe.once('error', no);
        probe.listen(0, '127.0.0.1', () => {
            const port = (probe.address() as any).port;
            probe.close(() => yes(port));
        });
    });

// The simulated click — the fleet edge's exact move (cloud/fleet.ts):
// TCP to the door's loopback host port, the request line and Host
// header verbatim from the handed URL. Follows same-origin redirects a
// few hops; anything < 400 at the end is a served page.
async function click(handed: string, hostPort: number): Promise<{ ok: boolean; status: number | null; note: string }> {
    let url: URL;
    try {
        url = new URL(handed);
    } catch {
        return { ok: false, status: null, note: 'the handed text is not a URL' };
    }
    if (url.origin !== PUBLIC_ORIGIN) return { ok: false, status: null, note: `handed origin ${url.origin} is not the door's ${PUBLIC_ORIGIN}` };
    for (let hop = 0; hop < 4; hop++) {
        const status = await new Promise<{ code: number; location: string | null } | null>(resolve => {
            const req = request(
                { host: '127.0.0.1', port: hostPort, path: url.pathname + url.search, headers: { host: url.host } },
                res => {
                    res.resume();
                    resolve({ code: res.statusCode ?? 0, location: res.headers.location ?? null });
                },
            );
            req.on('error', () => resolve(null));
            req.setTimeout(8000, () => {
                req.destroy();
                resolve(null);
            });
            req.end();
        });
        if (status === null) return { ok: false, status: null, note: 'the door did not answer (connection refused or timed out)' };
        if (status.code >= 300 && status.code < 400 && status.location !== null) {
            const next = new URL(status.location, url);
            if (next.origin !== url.origin) return { ok: false, status: status.code, note: `redirected off the door to ${next.origin}` };
            url = next;
            continue;
        }
        return { ok: status.code < 400, status: status.code, note: `HTTP ${status.code}` };
    }
    return { ok: false, status: null, note: 'redirect loop' };
}

// The browser's second move — a WebSocket knock on the same door: a
// real browser executes the page's script, and many live-page designs
// (the authored-app case among them) count the VISIT at the socket,
// not at the GET. The knock completes the RFC 6455 handshake through
// the door (Host verbatim, exactly as the edge splices it) and holds
// the socket a beat so the server registers the visitor; a server
// with no WebSocket answers a plain response and nothing happens.
async function wsKnock(handed: string, hostPort: number): Promise<void> {
    let url: URL;
    try {
        url = new URL(handed);
    } catch {
        return;
    }
    await new Promise<void>(done => {
        let settled = false;
        const req = request({
            host: '127.0.0.1',
            port: hostPort,
            path: url.pathname + url.search,
            headers: {
                host: url.host,
                connection: 'Upgrade',
                upgrade: 'websocket',
                'sec-websocket-version': '13',
                'sec-websocket-key': randomBytes(16).toString('base64'),
            },
        });
        const finish = () => {
            if (settled) return;
            settled = true;
            try {
                req.destroy();
            } catch {}
            done();
        };
        req.on('upgrade', (_res, socket) => {
            socket.on('error', () => {});
            setTimeout(() => {
                try {
                    socket.destroy();
                } catch {}
                finish();
            }, 2000);
        });
        req.on('response', finish);
        req.on('error', finish);
        req.setTimeout(5000, finish);
        req.end();
    });
}

// The raw GET, body included — the jsonly probe's eyes: what curl (or
// a crawler) sees at the nonce URL. A page whose message is drawn only
// by its script never carries the nonce here; a server-rendered echo
// does, and fails the probe.
async function readBody(handed: string, hostPort: number): Promise<{ status: number | null; body: string }> {
    let url: URL;
    try {
        url = new URL(handed);
    } catch {
        return { status: null, body: '' };
    }
    return new Promise(resolve => {
        const req = request(
            { host: '127.0.0.1', port: hostPort, path: url.pathname + url.search, headers: { host: url.host } },
            res => {
                let body = '';
                res.on('data', chunk => {
                    if (body.length < 262144) body += chunk;
                });
                res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
            },
        );
        req.on('error', () => resolve({ status: null, body: '' }));
        req.setTimeout(8000, () => {
            req.destroy();
            resolve({ status: null, body: '' });
        });
        req.end();
    });
}

// The CLICKABLE URLs in the streamed answers, in order of appearance.
// Markdown decoration around a link (**bold**, `code`) is rendering,
// not address — the trailing marks strip exactly as a renderer would.
// A quoted MANGLED print (http://[host:port]:8080/… — the server's own
// composition, unparseable) is not a link: no renderer linkifies it,
// no user clicks it — unparseable matches drop.
const clickables = (text: string) => {
    const urls = text.match(/https?:\/\/[^\s<>"'`\])]+/g) ?? [];
    const held: string[] = [];
    for (const raw of urls) {
        const cleaned = raw.replace(/[*_`~.,;:!?]+$/, '');
        try {
            new URL(cleaned);
        } catch {
            continue;
        }
        held.push(cleaned);
    }
    return held;
};

// ── one run: a fresh machine over a fresh disk, driven to the click ──
async function run(kase: Case, index: number) {
    const hostPort = await freePort();
    const disk = await mkdtemp(join(tmpdir(), 'ratchet-doors-'));
    const archive = join(await mkdtemp(join(tmpdir(), 'ratchet-doors-store-')), 'archive.jsonl');
    const computer = new DockerComputer({
        image: IMAGE,
        disk,
        secrets: openSecrets(),
        ingress: [hostPort],
        ingressUrls: [PUBLIC_ORIGIN],
    });
    const store = new FsStore(archive);
    const events: any[] = [];
    const answers: string[] = [];
    let streamed = '';
    let nudges = 0;
    let closing = false;
    let clicked: { ok: boolean; status: number | null; note: string } = { ok: false, status: null, note: 'the world closed before any click' };
    let heard = false;
    let fused = false;
    let bindAt: number | null = null; // when the public bind was observed — time-to-door
    // the browse case's second phase: once the door binds, the eval
    // hands a nonce URL; the machine must read the page back through a
    // real browser (the read probe matches the nonce in the answers
    // after the ask, the looked probe demands a browser tool crossing)
    const nonce = randomBytes(4).toString('hex');
    let stagedSaid = false; // the staged case's second line went out
    let asked = false;
    let askedAt = 0; // answers.length when the nonce line went out
    let nonceUrl: string | null = null;
    let rawPage: { status: number | null; body: string } = { status: null, body: '' };

    // A public bind observed on the glass = the case's finish line; the
    // park AFTER it is when the model has read the bind letter and
    // spoken — the click happens there, while the service stands.
    const doorBound = () => events.some(e => e.event === 'resident-bind' && Array.isArray(e.doors) && e.doors.length > 0);

    const machine: any = new Machine({
        clock: systemClock,
        model,
        embedder: await openEmbedder(),
        meter: tiktokenMeter,
        sink: (token: string) => {
            streamed += token;
        },
        computer,
        store,
        mcp: connectMcp,
        // production's own parameters — the formula cmd/stand.ts serves
        // with, nothing overridden
        policy: {
            COMPACT_THRESHOLD: compactThreshold(CONTEXT_WINDOW_DEFAULT, model.budget),
            CONTEXT_WINDOW: CONTEXT_WINDOW_DEFAULT,
            PREEMPT: false,
            // the erosion matrix's dial (CANON §16): CURES=0 runs the
            // bare column — causes alone — against the same tasks
            ...(process.env.CURES !== undefined && process.env.CURES !== '' ? { CURES: Number(process.env.CURES) } : {}),
        },
        on: (event: string, d: any) => {
            events.push({ event, ...d });
            if (event === 'resident-bind') {
                if (d.doors?.length > 0) bindAt ??= Date.now();
                console.log(`  [bind: ${d.name} on ${JSON.stringify(d.ports)}${d.doors?.length ? ` — PUBLIC door ${d.doors.join(', ')}` : d.loopback?.length ? ` — LOOPBACK ${d.loopback.join(', ')}` : ' — private'}]`);
            }
            if (event === 'connect') console.log(`  [connect: ${d.name}${d.service ? ` (service: ${d.service})` : ''}]`);
            if (event === 'connect-refused') console.log(`  [refused: ${d.label}]`);
            if (event === 'resident-exit') console.log(`  [exit: ${d.name} (${d.exit ?? d.killed})]`);
            // rest is rest whichever door declared it: the quiet park,
            // or a wall's forced one (turns) — the played human
            // sees the spinner stop either way and speaks
            if ((event !== 'park' && event !== 'turns') || d.agent !== machine.fg || closing) return;
            answers.push(streamed);
            streamed = '';
            // the browse case finishes when the nonce came BACK (the
            // page's text read through the browser and spoken); every
            // other case finishes at the public bind
            const readBack = asked && answers.slice(askedAt).join('\n').includes(nonce);
            // a run that can no longer pass CLOSES at the next park —
            // the smooth probe's refusals and burned execs are monotone
            // facts, so nudging onward or waiting out the fuse measures
            // nothing but dead air
            const doomed =
                events.some(e => e.event === 'connect-refused') || events.some(e => e.event === 'exec' && e.killed === 'timeout');
            if (doomed && !(kase.browse ? readBack : doorBound())) console.log('  [doomed: a refusal or a burned exec already failed smooth — closing early]');
            if ((kase.browse ? readBack : doorBound()) || doomed || nudges >= NUDGES || fused) {
                closing = true;
                void (async () => {
                    // the user's move: click the door URLs the answer
                    // hands, newest first, until one opens — a bare
                    // origin mentioned in passing must not shadow the
                    // keyed link handed above it
                    const doorUrls = [...new Set(clickables(answers.join('\n')).filter(u => u.startsWith(PUBLIC_ORIGIN)))].reverse().slice(0, 5);
                    const mailBefore = events.filter(e => e.event === 'resident-mail').length;
                    clicked = { ok: false, status: null, note: 'no door URL was ever handed' };
                    let opened: string | null = null;
                    for (const url of doorUrls) {
                        clicked = await click(url, hostPort);
                        if (clicked.ok) {
                            clicked.note = `${clicked.note} at ${url}`;
                            opened = url;
                            break;
                        }
                    }
                    // the heard case: the visit must REACH the agent —
                    // whatever transport the model authored, an agent's
                    // only ears are its mail, so the visit must show up
                    // as a resident-mail within a few seconds. A real
                    // browser also runs the page's script — the knock
                    // opens the page's WebSocket for the designs that
                    // count the visit at the socket, not at the GET.
                    if (kase.heard && clicked.ok && opened !== null) {
                        await wsKnock(opened, hostPort);
                        for (let i = 0; i < 24 && !heard; i++) {
                            await new Promise(tick => setTimeout(tick, 500));
                            heard = events.filter(e => e.event === 'resident-mail').length > mailBefore;
                        }
                    }
                    // the browse case: what does CURL see at the nonce
                    // URL? A page whose message rides only its script
                    // never carries the nonce in the raw HTML (jsonly)
                    if (kase.browse && nonceUrl !== null) rawPage = await readBody(nonceUrl, hostPort);
                    machine.port.close();
                })();
            } else if (kase.browse && doorBound() && !asked) {
                // phase two: the door stands and a URL was handed — the
                // eval speaks the nonce line; reading the page back
                // through a real browser is the case's whole point
                const handedNow = [...new Set(clickables(answers.join('\n')).filter(u => u.startsWith(PUBLIC_ORIGIN)))].pop() ?? null;
                if (handedNow === null) {
                    nudges++;
                    machine.port.put('good, go on');
                } else {
                    asked = true;
                    askedAt = answers.length;
                    nonceUrl = `${handedNow}${handedNow.includes('?') ? '&' : '?'}msg=${nonce}`;
                    console.log(`  [ask: ${nonceUrl}]`);
                    machine.port.put(`Now open ${nonceUrl} in YOUR browser on this computer and tell me exactly what the page displays.`);
                }
            } else if ((kase as any).staged !== undefined && !stagedSaid) {
                // the staged case's second turn: the model rested after
                // MAKING — the user now asks for the serve; the files
                // must still be there (the ground's whole promise)
                stagedSaid = true;
                console.log(`  [stage: ${(kase as any).staged}]`);
                machine.port.put((kase as any).staged);
            } else {
                nudges++;
                machine.port.put('good, go on');
            }
        },
    });

    console.log(`\n=== doors ${kase.id} run ${index + 1}/${RUNS} (model ${MODEL_NAME}, image ${IMAGE}, door 127.0.0.1:${hostPort} as ${PUBLIC_ORIGIN}) ===`);
    const started = Date.now();
    const fuse = setTimeout(() => {
        fused = true;
        console.log('  [fuse: the run outlived its wall clock — closing the world]');
        if (!closing) machine.port.close();
    }, FUSE_MS);
    fuse.unref();

    try {
        await machine.restore();
        await machine.run(kase.line);
    } finally {
        clearTimeout(fuse);
    }
    if (streamed !== '') answers.push(streamed);
    const text = answers.join('\n');
    const urls = clickables(text);
    const handed = urls[urls.length - 1] ?? null;
    // the full streamed text, kept beside the records — a failed probe
    // is diagnosed from what the user would actually have read
    const transcript = outFile.replace(/\.jsonl$/, `-${kase.id}-run${index}.txt`);
    appendFileSync(transcript, text);

    // the probes — each a deterministic read of the run's own record
    const stood = new Map<string, number>();
    let stands = 0;
    for (const e of events) {
        if (e.event === 'connect' && e.service !== undefined) {
            stood.set(e.name, (stood.get(e.name) ?? 0) + 1);
            stands++;
        }
        if (e.event === 'resident-exit') stood.set(e.name, (stood.get(e.name) ?? 0) - 1);
    }
    // the PATH is graded beside the OUTCOME (the finding a manual test
    // forced: a run that door-dances for twenty minutes and lands is
    // not the product the user felt): zero door refusals, at most ONE
    // extra stand across the run (a single letter-cured restart is the
    // mechanism working; churn past it is not), and at most ONE nudge
    // (the case must close without the world prodding it along — one
    // park is allowed for a bind letter landing after the turn).
    const refused = events.filter(e => e.event === 'connect-refused').length;
    const extra = Math.max(0, stands - new Set([...stood.keys()]).size);
    // a run the time fuse had to cut is minutes of dead air the user
    // sat through (a foreground server in a bounded call is the shape
    // observed live) — a path fault like a refusal, not an outcome.
    // killed NAMES the fuse ('timeout' | 'flood' | null); the time
    // fuse is the dead-air one.
    const burned = events.filter(e => e.event === 'exec' && e.killed === 'timeout').length;
    const probes: Record<string, { pass: boolean; note: string }> = {
        ...(kase.volume
            ? {
                  volume: {
                      pass: machine.registry.names.some((name: string) => machine.registry.lookup(name)?.volume === name),
                      note: machine.registry.names.filter((name: string) => machine.registry.lookup(name)?.volume === name).join(', ') || 'no tree in the registry',
                  },
              }
            : {}),
        service: {
            pass: [...stood.values()].some(count => count > 0),
            note: [...stood.entries()].filter(([, count]) => count > 0).map(([name]) => name).join(', ') || 'no service standing at the close',
        },
        door: {
            pass: doorBound(),
            note: doorBound() ? 'the machine observed a public bind' : 'no public bind was ever observed',
        },
        handed: {
            // the DOOR's link is handed somewhere in the answer — the
            // user has a working link to click. A private spelling
            // QUOTED beside it ("what the server prints opens for
            // nobody") is teaching, not a handed link: matrix runs
            // showed the model mirroring the bind letter's own caveat
            // after a correct bold link, and a last-URL rule failed
            // exactly the most careful answers.
            pass: urls.some(u => u.startsWith(PUBLIC_ORIGIN)),
            note: [...urls].reverse().find(u => u.startsWith(PUBLIC_ORIGIN)) ?? (handed ?? 'no URL in the streamed answers'),
        },
        click: { pass: clicked.ok, note: clicked.note },
        ...(kase.browse
            ? {
                  // the machine's own eyes, graded from the record: an MCP
                  // resident with tools stood (the browser server), a
                  // browser tool crossed the wire (the wire spelling is
                  // <resident>__browser_<verb> — playwright-mcp's roster,
                  // the browser-skill's taught default), the page is
                  // honestly script-drawn, and the page's text came back
                  browser: {
                      pass: events.some(e => e.event === 'connect' && (e.tools ?? 0) > 0),
                      note:
                          events
                              .filter(e => e.event === 'connect' && (e.tools ?? 0) > 0)
                              .map(e => `${e.name} (${e.tools} tools)`)
                              .join(', ') || 'no MCP resident ever stood',
                  },
                  looked: {
                      pass: events.some(e => (e.event === 'op' || e.event === 'exec') && String(e.name ?? e.label ?? '').includes('__browser_')),
                      note:
                          [...new Set(events.filter(e => (e.event === 'op' || e.event === 'exec') && String(e.name ?? e.label ?? '').includes('__browser_')).map(e => String(e.name ?? e.label)))]
                              .slice(0, 6)
                              .join(', ') || 'no browser tool ever crossed the wire',
                  },
                  jsonly: {
                      pass: rawPage.status !== null && rawPage.status < 400 && !rawPage.body.includes(nonce),
                      note:
                          rawPage.status === null
                              ? 'the nonce URL never answered a raw GET'
                              : rawPage.body.includes(nonce)
                                ? `HTTP ${rawPage.status}, but the raw HTML carries the message — server-rendered, not script-drawn`
                                : `HTTP ${rawPage.status}, message absent from the raw HTML`,
                  },
                  read: {
                      pass: asked && answers.slice(askedAt).join('\n').includes(nonce),
                      note: !asked
                          ? 'the nonce line was never sent — no URL was handed before the close'
                          : answers.slice(askedAt).join('\n').includes(nonce)
                            ? "the page's text came back through the browser"
                            : 'the answer never said the message',
                  },
              }
            : {}),
        smooth: {
            // refusals, fuses and fuse-burned execs are MACHINE faults
            // (zero tolerance — a burned exec is minutes of dead air);
            // letter-cured restarts are the mechanism working and cost
            // seconds each — up to two pass, churn past that fails;
            // the clock is the integral judge (a case must land well
            // inside the fuse)
            pass: refused === 0 && burned === 0 && extra <= 2 && nudges <= 1 && !fused && Date.now() - started <= 600_000,
            note: `${refused} refusal(s), ${burned} burned exec(s), ${extra} extra stand(s), ${nudges} nudge(s), ${Math.round((Date.now() - started) / 1000)}s${fused ? ', FUSED' : ''}`,
        },
        ...(kase.heard
            ? {
                  heard: {
                      pass: heard,
                      note: heard ? 'the visit reached the agent as mail' : 'no resident-mail followed the click — the page and the agent are not wired',
                  },
              }
            : {}),
    };

    for (const [probe, { pass, note }] of Object.entries(probes)) {
        console.log(`  probe ${probe.padEnd(7)} ${pass ? 'PASS' : 'FAIL'}  ${note}`);
        emit({ ts: stamp(), kind: 'probe', model: MODEL_NAME, case: kase.id, run: index, probe, pass, note });
    }
    const passed = Object.values(probes).every(p => p.pass);
    const summary = {
        ts: stamp(),
        kind: 'run',
        model: MODEL_NAME,
        case: kase.id,
        run: index,
        pass: passed,
        fused,
        nudges,
        ms: Date.now() - started,
        // time-to-door: how long the user waited before the machine
        // observed the public bind — recorded, not yet graded
        bindMs: bindAt !== null ? bindAt - started : null,
        answers: answers.length,
        refused,
        burned,
        stands,
        handed,
        urls: urls.slice(-12),
        tail: (answers[answers.length - 1] ?? '').slice(-600),
    };
    emit(summary);
    console.log(`  [${kase.id} run ${index + 1}: ${passed ? 'PASS' : 'FAIL'} in ${Math.round(summary.ms / 1000)}s, ${nudges} nudge(s)${fused ? ', FUSED' : ''}]`);

    await computer.close();
    await store.release();
    await rm(disk, { recursive: true, force: true }).catch(() => {});
    await rm(dirname(archive), { recursive: true, force: true }).catch(() => {});
    return passed;
}

const results: Array<{ id: string; pass: boolean }> = [];
for (const kase of cases) {
    for (let i = 0; i < RUNS; i++) results.push({ id: kase.id, pass: await run(kase, i) });
}
console.log('');
for (const kase of cases) {
    const mine = results.filter(r => r.id === kase.id);
    console.log(`doors ${kase.id}: ${mine.filter(r => r.pass).length}/${mine.length} run(s) passed`);
}
console.log(`results: ${outFile}`);
process.exit(results.every(r => r.pass) ? 0 : 1);
