import { sealPercept } from './crossing.ts';
import { knob } from './policy.ts';
import { toolContent, wakeName, notifyText, MCP_TIMEOUT } from '../core/mcp/index.ts';
import { asScript, RESIDENT_LINE, echoLine } from '../core/computer/index.ts';
import { isCode, afterHead } from '../core/registry/index.ts';
import { landMedia } from '../core/blob/index.ts';
import { DAEMON } from '../core/store/index.ts';
import { windowCounter, HOUR } from '../core/std/index.ts';
import type { Store } from '../core/store/index.ts';
import type { Clock } from '../core/clock/index.ts';
import type { ConnectMcp } from '../core/mcp/index.ts';

// How many letters one resident's undelivered spool may hold — enough
// for a startup burst and a death letter, small enough that a flood
// spoken into deaf air stays context-cheap when the ears arrive.
const UNHEARD_SPOOL = 32;

// URLs in a service's voice — harvested for the link letter (#inspect):
// the last few are kept, newest wins. `]` stays IN the match (the
// mangled composition wraps the host in brackets mid-URL); a log's own
// closing bracket or punctuation strips off the tail instead.
const URL_RX = /https?:\/\/[^\s"'`<>)]+/g;
const URL_TAIL = /[\].,;:!?)]+$/;
const PRINTED_KEPT = 8;
// How many voice lines the late-link watch stays armed past the bind
// letter: long enough for a server that announces its URL a few lines
// after binding, short enough that an access log echoing request URLs
// hours later never draws a letter.
const LINK_WATCH_LINES = 20;

// The bind watch's CLOCK arm — probe moments after a service stands,
// from the machine's own clock. The voice arm (a line pulses a probe)
// is cheap immediacy, but a watch clocked ONLY by the voice never
// observes a silent server (--silent, stderr-only logging, a log file)
// — the observed live failure: no bind letter, no THE-LINK, no door on
// the glass, while the server answers the world perfectly. The clock
// arm makes observation the MACHINE's act: bounded probes whatever the
// server says, silence after (a watcher that never binds must not buy
// probes forever). The tail is long enough for an ecosystem runner's
// cold install (npx/uvx fetching before the server even starts).
const WATCH_MS = [500, 2000, 5000, 12000, 30000];

// The PUBLIC SPELLING of a printed link — the ingress promise made
// mechanical (docs/INGRESS.md: the machine says the working link; the
// model only relays it). A server told $PORT and $PUBLIC_URL composes
// its printed URL from the pieces it was given, and the composition
// mangles in many shapes — localhost:8080, the public host glued to
// the private port, the whole $PUBLIC_URL inserted into the host slot
// of its own template (http://[public:url]:8080/… — an IPv6-bracket
// wrap no URL parser accepts). A model relaying any of these hands a
// dead link. Two honest anchors resolve every shape: a print that
// PARSES is the same socket when its port is the bound jail port (or
// already the door's own origin); a print that does NOT parse still
// carries the door's own coordinates when the software glued
// $PUBLIC_URL in — the path?query after them grafts. Newest print
// wins; a print already in the door's spelling passes through whole.
function publicSpelling(printed: string[], door: { port: number; url: string | null }): string | null {
    if (door.url === null) return null;
    let doorUrl: URL;
    try {
        doorUrl = new URL(door.url);
    } catch {
        return null;
    }
    const graft = (tail: string) => {
        try {
            return new URL(tail, doorUrl).href;
        } catch {
            return null;
        }
    };
    for (let i = printed.length - 1; i >= 0; i--) {
        const candidate = printed[i]!;
        let parsed: URL | null = null;
        try {
            parsed = new URL(candidate);
        } catch {
            /* a mangled composition — anchored below */
        }
        if (parsed !== null) {
            if (parsed.origin === doorUrl.origin) return parsed.href;
            if (Number(parsed.port) !== door.port) continue;
            return graft(parsed.pathname + parsed.search + parsed.hash);
        }
        // the mangled composition: the door's own host inside the
        // print is the anchor — the first /path?query after it is the
        // server's own graft material, whatever wrapper it mangled
        // the host with
        const at = candidate.lastIndexOf(doorUrl.host);
        if (at === -1) continue;
        const slash = candidate.indexOf('/', at + doorUrl.host.length);
        return graft(slash === -1 ? '/' : candidate.slice(slash));
    }
    return null;
}

// The injected physics, named one by one (the MachineDeps precedent):
// the organ sees exactly what it may touch, nothing rides along.
export interface ResidentDeps {
    mcp: ConnectMcp | null; // the client connector (adapters/mcp-sdk), or null: residents refuse honestly
    clock: Clock; // stamps since and the flood counter
    policy: Record<string, any>; // the walls (DAEMON_MAIL)
    on: (event: string, data?: any) => void; // the glass
    journal: (record: any) => void; // the archive tap (DAEMON records)
    store: Store | undefined; // the blob plane for a tool's inline media
    computer: any; // the stdio transport, or absent
    lookup: (name: string) => any; // the registry read pair a stdio body
    resolve: (binding: any) => string | null; //   resolves through
    installed: () => any[]; // the standing volume mount
    ears: (name: string) => any[]; // the agents whose kit WEARS this resident (live mailboxes only) — the ears follow the kit (machine/names.ts wearsServer), never the author
    alive: (id: number) => any | null; // an agent by id, live mailbox only — the STANDER's address for the machine's own letters (#say); null when dead or parked shut
}

// The attach answer — a verdict, never a bare boolean (§5: the refusal
// names the cause): 'wire' — no MCP connector mounted on this machine;
// 'transport' — the computer holds no residents; 'body' — nothing
// runnable under the name; 'handshake' — the server ran and died (tail
// carries its last stderr words) or never spoke MCP; 'start' — a
// SERVICE died as it started (its stderr tail rides as evidence).
export type AttachVerdict =
    | { stood: true }
    | { stood: false; why: 'wire' | 'transport' | 'body' | 'handshake' | 'start'; tail?: string; exit?: number | null };

// The residents — the connect door's carrier, the machine's ears and hands
// (docs/TRANSPORT.md): a resident is a STANDING PROCESS over a transport,
// speaking one of two dialects — an MCP server (tools on the wire,
// notifications as mail) or a SERVICE (a voice: every stdout line as
// mail) — and this organ owns its whole life either way: the standing
// table, the bridge bindings, the attach, the close wire, the flood
// wall, the delivery to the wearers. The door's WALLS and phrasing stay
// at the dispatch (doors.ts); the adapters own the wire (mcp-sdk the
// protocol client, the computer port the pipe); core/mcp owns the
// protocol vocabulary (wakeName, notifyText, toolContent). This file
// is the machine-side mechanics between them.
//
// Standing state like the board's, journaled as DAEMON records:
// name -> { by, spec, client (an McpClient), tools, since, stamps,
// version }. A death has ONE author — the close wire inside attach (the
// agent table's kill precedent: one mechanism for every hand): every hand
// only REQUESTS through client.close(cause), and the wire reports —
// tombstone, event, letter, and it drops the bridges — or reports nothing
// for 'power-off', which is a park, not a death (restore stands the
// residents up again at the tool's current version).
export class Residents {
    // The residents table: name -> held. Exposed as a Map the views and
    // doors READ (has/get/size/entries); every WRITE goes through this
    // organ's own acts.
    standing = new Map();
    // The bridge bindings — a standing resident's MCP tools surfaced as
    // names "resident/tool" -> { resident, tool, schema }.
    // EPHEMERAL (the machine-views precedent, never journaled): they
    // stand only while their resident does, are dropped on its close,
    // and re-derived from tools/list on restore. lookup reads a tool's
    // schema here; the promoted dispatch (machine/tools.ts bridgeLane)
    // frames tools/call over the resident's client — the wire is the one
    // invocation surface.
    #bridges = new Map();
    // The UNDELIVERED spool — letters that arrived while NOBODY wore the
    // resident. The attention law holds whole (external bytes never land
    // on a context that did not dress for them): the bytes WAIT outside
    // every context, bounded, and land the moment a kit dresses — so
    // WEARING AND STANDING COMMUTE, and a server's early lines survive
    // the connect-then-wear order a model naturally takes. What no
    // longer waits here is the MACHINE's own word about a live stander's
    // resident (the bind verdict, THE LINK): trust self routes it to the
    // stander directly (#say) — the spool holds external bytes, and
    // machine letters whose stander is gone. Ephemeral like the bridges
    // (never journaled); keyed by NAME so a death letter outlives its
    // held entry; overflow drops oldest and the drop is SAID at the
    // flush (§5).
    #undelivered = new Map<string, { letters: Array<{ attrs: any; text: string }>; dropped: number }>();
    #deps: ResidentDeps;

    constructor(deps: ResidentDeps) {
        this.#deps = deps;
    }

    // The bridge resolver — the doors and the views read a resident's
    // live tools here (lookup a schema, list them, detect a call target).
    bridge(name: any) {
        return this.#bridges.get(name) ?? null;
    }

    // The standing links — which residents hold a public door and the
    // working URL(s) the machine composed (#inspect fills them at the
    // observed bind, #hearLinks refines the spelling). A window's pane
    // seeds from this read: the glass events that opened it live are
    // ephemeral, and a reloaded window must not lose a dashboard that
    // still serves. Links repopulate after restore the way they were
    // born — at the re-stood service's first voice lines.
    doors() {
        return [...this.standing.entries()]
            .filter(([, held]: [any, any]) => Array.isArray(held.links) && held.links.length > 0)
            .map(([name, held]: [any, any]) => ({ name, links: [...held.links] }));
    }

    bridges() {
        return [...this.#bridges.entries()].map(([binding, b]: any) => ({ binding, ...b }));
    }

    // A resident attaches — the connect door's mechanics (its walls live
    // at the dispatch, doors.ts; restore relaunches through here with
    // journal: false). Three media, the dialect declared by the spec: a
    // stdio MCP server runs the recorded #! body at its CURRENT version,
    // the registry's code tools on its PATH exactly as a call's; a
    // remote one (spec.url) rides the injected network transport; a
    // SERVICE (spec.command) is a shell line standing as a voice pipe —
    // no protocol asked of it (#standService). For the MCP media the
    // machine speaks the handshake (core/mcp), lists the server's tools
    // and surfaces each as a bridge binding, and routes the server's
    // NOTIFICATIONS to mail. The answer is a VERDICT, never a bare
    // boolean: a failure names its cause ('wire' — no MCP connector
    // mounted; 'transport' — the computer holds no residents; 'body' —
    // nothing runnable under the name; 'handshake' — the server started
    // and died or never spoke MCP; 'start' — a service died as it
    // started) and carries the death's stderr tail as EVIDENCE (§5:
    // a fault is SAID — a model shown the server's last words fixes
    // the server; a model shown a shrug re-derives the whole wire).
    // The caller phrases it; this method never throws past the adapter.
    //
    // The close wire (#reap) is the ONE author of a resident's death —
    // the agent table's kill precedent (one mechanism for every hand).
    // Every hand (the door's stop, the flood wall, shutdown) only
    // REQUESTS, through client.close(cause); the wire observes the one
    // death and reports it once: the tombstone, the resident-exit event,
    // the death letter, and it drops the bridges — phrased by the cause
    // the close recorded. 'power-off' reports nothing: a shutdown is a
    // park, not a death, and restore stands the resident up again.
    async attach(name: any, spec: any, by: any, { journal = true } = {}): Promise<AttachVerdict> {
        const { mcp, clock, on, computer, lookup, resolve, installed } = this.#deps;
        const url = typeof spec?.url === 'string' && spec.url !== '' ? spec.url : null;
        const command = typeof spec?.command === 'string' && spec.command !== '' ? spec.command : null;
        // The voice dialect parts here: a service needs no MCP connector —
        // its pipe rides the computer port alone.
        if (command !== null) return this.#standService(name, spec, command, by, journal);
        let version: any = null;
        // The MCP CLIENT is injected (adapters/mcp-sdk connectMcp; a machine
        // may not import an adapter, CANON §9). Absent → this machine cannot
        // stand an MCP resident of either medium, and refuses honestly.
        if (typeof mcp !== 'function') return { stood: false, why: 'wire' };
        let conn: any;
        if (url !== null) {
            // A remote MCP server — the adapter owns the network transport
            // (Streamable HTTP); the machine hands only the url.
            conn = { url };
        } else {
            // A stdio resident — its transport IS the computer PORT, so the
            // resident inherits the machine's execution isolation (host/jail/
            // remote): the recorded #! body at its CURRENT version, the
            // registry's code tools on its PATH exactly as a call's. The
            // adapter shims this opener to the SDK's Transport.
            if (typeof computer?.transport !== 'function') return { stood: false, why: 'transport' };
            const binding = lookup(name);
            // resolve decides the kind: an acquired server (content-plane
            // text) stands exactly as a spoken one; media resolves to null
            const body = binding === null ? null : resolve(binding);
            if (body === null || !isCode(body)) return { stood: false, why: 'body' };
            version = binding.version;
            // the body BELOW the declaration head is the server program
            // (core/registry afterHead) — the head is the wire's business
            conn = { open: (wires: any) => computer.transport(afterHead(body), { name, args: spec?.args ?? [], volume: installed(), wires }) };
        }
        const held: Record<string, any> = {
            by,
            spec: spec ?? {},
            since: clock.now(),
            version,
            kind: 'mcp', // the KIND tag — the resident's dialect, explicit on every held entry ('mcp' | 'service')
            counter: windowCounter(HOUR),
            tools: [],
            subscribed: new Set<string>(),
            stood: false,
            relisting: null, // the ONE roster re-fetch in flight (#relist)
            restale: false, // a list_changed landed mid-flight — the flight runs once more
        };
        // The HOST semantics ride in as handlers — the adapter only wires
        // them to the wire. A notification becomes mail (onnotify); the death
        // becomes the tombstone/event/letter (onclose). Both reference `held`,
        // which is why they are authored here and not in the adapter.
        const onnotify = (method: any, params: any) => {
            // The roster follows the protocol: on tools/list_changed the
            // client re-fetches tools/list (the MCP-prescribed answer). It
            // never becomes mail (HOUSEKEEPING — the machine's business,
            // not the author's), but it is ACTED ON: a stale roster is a
            // stale CONTRACT, and the dispatch adjudicates inputs
            // against the held schema (core/schema) — serving yesterday's
            // schema would refuse today's valid call.
            if (method === 'notifications/tools/list_changed') this.#relist(name, held);
            // The attention filter (core/mcp wakeName): wire upkeep and
            // updates for resources this resident never subscribed to drop
            // here; what survives carries the event's NAME (a custom method,
            // or a watched resources/updated) or none (the generic channel).
            const wake = wakeName(held.subscribed, method, params);
            if (wake === null) return;
            this.#deliver(name, held, notifyText(params), wake.name);
        };
        const onclose = (info: any) => this.#reap(name, held, info);
        // The connect is atomic: the adapter opens the transport, runs the MCP
        // handshake and lists tools, or throws — no half-stood resident to
        // clean up. A death DURING the handshake fires onclose with held.stood
        // still false, which reports no letter — the death rides the VERDICT
        // instead (why: 'handshake', the tail as evidence), and the door
        // phrases it.
        let client;
        try {
            client = await mcp(conn, { timeout: MCP_TIMEOUT, onnotify, onclose });
        } catch (err: any) {
            // the death's own words lead; the adapter's error stands in
            // when the server never ran at all (a network refusal, a
            // handshake timeout with no exit)
            const tail = held.died?.tail || (err !== null && typeof err === 'object' && 'message' in err ? String(err.message) : String(err));
            return { stood: false, why: 'handshake', tail, exit: held.died?.exit ?? null };
        }
        held.client = client;
        held.tools = client.tools ?? [];
        // Resource subscription — the MCP-native "what wakes me" for the
        // resource channel (resources/subscribe): when the server advertises
        // it, subscribe to each resource it exposes, so a resources/updated
        // notification becomes a percept ONLY for a resource actually watched
        // (never a blanket wake). Best-effort — a server that lists none, or
        // refuses one, simply wakes on nothing here; the flood wall still
        // bounds the volume. This is the seam a future agent-driven
        // subscribe-by-URI door writes into (held.subscribed).
        if (client.capabilities?.resources?.subscribe) {
            try {
                for (const resource of await client.listResources()) {
                    if (typeof resource?.uri !== 'string') continue;
                    try {
                        await client.subscribeResource(resource.uri);
                        held.subscribed.add(resource.uri);
                    } catch {
                        /* one refusal does not sink the mount */
                    }
                }
            } catch {
                /* no resources/list — nothing to subscribe */
            }
        }
        held.stood = true;
        this.standing.set(name, held);
        for (const tool of held.tools) this.#bridges.set(`${name}/${tool.name}`, { resident: name, tool: tool.name, schema: tool });
        if (journal) this.#deps.journal({ kind: DAEMON, name, ...(spec?.args?.length ? { args: spec.args } : {}), ...(url ? { url } : {}), by });
        on('connect', { agent: by, name, version, tools: held.tools.length });
        return { stood: true };
    }

    // THE SERVICE — the resident's voice dialect (docs/TRANSPORT.md THE
    // SERVICE): a shell line stands as a standing process with NO
    // protocol asked of it — its native surfaces are the contract.
    // stdout is its VOICE: every complete line is sealed and delivered
    // as the wearers' mail (#deliver — the same walls, the same ears as
    // an MCP notification), clipped at RESIDENT_LINE with the cut said
    // (§5: mail is context weight). stderr is its log — the adapter's
    // tail ring feeds the death letter. exit is its death — the close
    // wire (#reap) reports it once. The line itself is the logged
    // source (the exec-command precedent: only logged text executes —
    // the door's tool_use logged the ask, and the DAEMON record carries
    // the command so restore re-stands the service across the power
    // boundary). No MCP connector is needed: the voice rides the
    // computer port alone, so a machine composed without the mcp
    // dependency still holds services.
    async #standService(name: any, spec: any, command: string, by: any, journal: boolean): Promise<AttachVerdict> {
        const { clock, on, computer, installed } = this.#deps;
        if (typeof computer?.transport !== 'function') return { stood: false, why: 'transport' };
        const held: Record<string, any> = {
            by,
            spec: spec ?? {},
            since: clock.now(),
            version: null, // a service has no registry version — the command is its whole source
            kind: 'service',
            counter: windowCounter(HOUR),
            tools: [],
            subscribed: new Set<string>(),
            stood: false,
        };
        const clip = (line: string) =>
            line.length > RESIDENT_LINE ? `${line.slice(0, RESIDENT_LINE)} [clipped: RESIDENT_LINE (${RESIDENT_LINE} chars); full line ${line.length} chars]` : line;
        // The bind seam's BEFORE snapshot: what already listens on the
        // computer is not this service's doing — the inspection
        // (#inspect) diffs the live LISTEN table against this. The
        // loopback table rides beside it (loopbacks() — jailed
        // computers only): a 127.0.0.1 bind is a different mistake
        // than a private port, and the letter must name it apart.
        try {
            held.ports = typeof computer.listening === 'function' ? await computer.listening() : null;
            held.loops = typeof computer.loopbacks === 'function' ? await computer.loopbacks() : null;
        } catch {
            held.ports = null;
            held.loops = null;
        }
        let pipe: any;
        try {
            // asScript gives a bare shell line its /bin/sh hat (the exec
            // dialect's default); a full #! script rides its own. The
            // volume is the same standing mount every call gets — the
            // registry's code tools answer by name inside the service.
            pipe = await computer.transport(asScript(command), {
                name,
                args: spec?.args ?? [],
                volume: installed(),
                wires: {
                    // a server announces itself AFTER binding, so its
                    // first lines are the honest moment to look at the
                    // bind seam (fire-and-forget — the letter is mail);
                    // the harvest runs FIRST, so a line that both binds
                    // and prints the URL feeds the same letter
                    line: (text: string) => {
                        this.#hearLinks(name, held, text);
                        void this.#inspect(name, held);
                        this.#deliver(name, held, clip(text));
                    },
                    // the sign of life without payload — stderr
                    // announcements and the adapter's early beats: a
                    // server that says nothing on stdout still draws
                    // the eyes, never a letter of its own
                    pulse: () => void this.#inspect(name, held),
                    close: (info: any) => this.#reap(name, held, info),
                },
            });
        } catch (err: any) {
            const tail = held.died?.tail || (err !== null && typeof err === 'object' && 'message' in err ? String(err.message) : String(err));
            return { stood: false, why: 'start', tail, exit: held.died?.exit ?? null };
        }
        // Died between the spawn and here — the close wire kept the
        // evidence (held.stood still false, so it reported no letter);
        // the verdict carries it instead of a ghost "up".
        if (held.died) return { stood: false, why: 'start', tail: held.died.tail ?? '', exit: held.died.exit ?? null };
        // the GRANT rides the held entry — the door answer states which
        // public door this service's env carries as $PORT (or that
        // every door is leased), instead of leaving the env a guess;
        // the cwd beside it, so the answer names where relative paths
        // actually resolve
        held.door = pipe.door ?? null;
        held.cwd = pipe.cwd ?? null;
        // The uniform death handle: every hand (the door's stop, the
        // flood wall, shutdown) requests through client.close(cause),
        // whatever dialect the pipe speaks. The voice pipe's inbound
        // half rides beside it when the transport offers one — the
        // stdin lane (write below) types through it.
        held.client = {
            close: (cause: any) => pipe.close(cause),
            ...(typeof pipe.write === 'function' ? { write: (text: string) => pipe.write(text) } : {}),
        };
        held.stood = true;
        this.standing.set(name, held);
        // The clock arm of the bind watch (WATCH_MS): bounded probes on
        // the machine's own time, so a SILENT server is still observed —
        // the voice arm (line/pulse wires above) only adds immediacy.
        // Each timer re-checks the entry it watches: a death or a
        // restart under the same name ends the chain, a bind ends it by
        // its own flag. unref'd — a watch never holds the process open.
        const watch = (at: number) => {
            if (at >= WATCH_MS.length) return;
            const timer = setTimeout(
                () => {
                    held.watchTimer = null;
                    if (this.standing.get(name) !== held || held.bound) return;
                    void this.#inspect(name, held, true);
                    watch(at + 1);
                },
                WATCH_MS[at]! - (at > 0 ? WATCH_MS[at - 1]! : 0),
            );
            (timer as any).unref?.();
            held.watchTimer = timer;
        };
        watch(0);
        if (journal) this.#deps.journal({ kind: DAEMON, name, command, ...(spec?.args?.length ? { args: spec.args } : {}), by });
        on('connect', { agent: by, name, version: null, tools: 0, service: echoLine(command) });
        return { stood: true };
    }

    // THE BIND INSPECTION — the port concept's machine half. The offer
    // is the adapter's ($PORT in the resident's env names a free public
    // door); this is the EYES and the LETTER: at a service's first
    // voice lines the machine reads the computer's LISTEN table, diffs
    // it against the snapshot taken at the stand, and MAILS the verdict
    // — the exact public URL when a door was taken (the machine says
    // the working link; the model only relays it), the private-port
    // warning when not (a localhost URL handed to the user opens for
    // nobody — the observed live failure this seam exists to end).
    // A few probes, then silence: a watcher that never binds must not
    // buy a probe per line forever; a verdict is said once per stand.
    // Two arms share this eye — the VOICE (a line pulses a probe;
    // capped, or a chatty server buys one per line) and the CLOCK
    // (timed=true, WATCH_MS — bounded by its own schedule, so a server
    // whose chatter exhausted the voice cap is still observed when the
    // clock fires).
    async #inspect(name: any, held: any, timed = false) {
        const { computer, on } = this.#deps;
        if (held.bound || held.inspecting || (!timed && (held.probes ?? 0) >= 5)) return;
        if (typeof computer?.listening !== 'function') return;
        held.inspecting = true;
        if (!timed) held.probes = (held.probes ?? 0) + 1;
        let after: number[];
        let afterLoop: number[] = [];
        try {
            after = await computer.listening();
            if (typeof computer.loopbacks === 'function') afterLoop = await computer.loopbacks();
        } finally {
            held.inspecting = false;
        }
        if (!Array.isArray(after) || this.standing.get(name) !== held) return; // died or replaced mid-probe
        const before = new Set(held.ports ?? []);
        const beforeLoop = new Set(held.loops ?? []);
        const opened = after.filter((port: number) => !before.has(port));
        const loopOpened = (Array.isArray(afterLoop) ? afterLoop : []).filter((port: number) => !beforeLoop.has(port));
        if (opened.length === 0 && loopOpened.length === 0) return; // nothing bound yet — a later line retries
        held.bound = true;
        const doors = Array.isArray(computer.ingress) ? computer.ingress : [];
        const pub = doors.filter((door: any) => opened.includes(door.port));
        // LOOPBACK-ONLY is its own mistake, named apart (§5): the
        // published door forwards to the jail's interface, never its
        // loopback — a server on 127.0.0.1 is unreachable even on the
        // door's own port, and read as "open" it would draw a THE-LINK
        // letter for a dead socket. The cure is the bind knob, not the
        // port knob.
        if (pub.length === 0 && opened.length === 0) {
            const granted = held.door
                ? ` and point the port knob at $PORT (jail port ${held.door.port}${held.door.url ? `, public at ${held.door.url}` : ''})`
                : '';
            this.#say(name, { via: 'machine', from: name },
                `[service ${name} listens on 127.0.0.1:${loopOpened.join(', 127.0.0.1:')} — LOOPBACK ONLY, inside the jail: the public door forwards to the jail's interface, never its loopback, so nothing outside reaches this server — not even through the granted door. Bind 0.0.0.0 (a --host/--bind flag or a HOST env — the server's docs name the knob)${granted}, then restart: connect("${name}", stop: true), then connect again.]`);
            on('resident-bind', { name, ports: [], loopback: loopOpened, doors: [] });
            return;
        }
        const leases = typeof computer.leases === 'function' ? new Map(computer.leases().map((lease: any) => [lease.port, lease.holder])) : new Map();
        if (pub.length > 0) {
            // THE LINK is composed by the machine, never by the model:
            // the printed path?query grafted onto the door's URL
            // (publicSpelling — the hybrid a server composes from
            // $PUBLIC_URL's host and its own port is re-spelled too).
            // No URL printed yet → the letter teaches the graft and a
            // bounded watch (#hearLinks) mails the exact link the
            // moment the server says its own.
            const said = pub.map((door: any) => `jail port ${door.port}${door.url ? ` — the world reaches it at ${door.url}` : ''}`).join('; ');
            // A door bound past its LEASE is a standing collision: the
            // number was hardcoded while the machine leases doors by
            // $PORT, and the holder's restart will fight this server
            // for the socket. Named AT THE BIND — the one moment the
            // squat is a cheap fact and the cure one restart away, not
            // a dead site diagnosed later.
            const squat = pub.filter((door: any) => leases.has(door.port) && leases.get(door.port) !== name);
            const squatNote = squat.length > 0
                ? ` WARNING: ${squat.map((door: any) => `jail port ${door.port} is LEASED to "${leases.get(door.port)}"`).join('; ')} — this server bound the number directly instead of its $PORT, and the lease holder's restart will fight it for the socket; stop the holder to free the lease, or re-stand this service pointed at its OWN $PORT.`
                : '';
            const link = pub.map((door: any) => publicSpelling(held.printed ?? [], door)).find((ready: any) => ready !== null) ?? null;
            // the working links, one per taken door (the grafted spelling
            // when the server already printed its path, the bare door URL
            // otherwise) — carried on the glass event so a window opens
            // its pane from STRUCTURE; a window regexing the letter's
            // prose for a URL would be a second, drifting reader
            held.links = pub
                .map((door: any) => publicSpelling(held.printed ?? [], door) ?? door.url)
                .filter((url: any) => typeof url === 'string' && url !== '');
            if (link === null) {
                held.linkAwait = pub.find((door: any) => door.url !== null) ?? null;
                held.linkLines = 0;
            }
            // THE LINK rides its own line: a model relaying a long keyed
            // URL inside prose shortens it (a 64-hex key becomes "…" — a
            // dead link handed politely); a whole line copies whole.
            this.#say(name, { via: 'machine', from: name },
                link !== null
                    ? `[service ${name} answers a PUBLIC door: ${said}. THE LINK to hand the user, verbatim:\n${link}\nHand that line WHOLE, character for character — a key shortened to "…" or a re-typed host opens for NOBODY. A key riding this URL is the door's own pass, meant for whoever holds the link — the secrets law guards the operator's keyring, never a link the machine hands you. Every other spelling the server prints (localhost:NNNN, any host with the jail port) is the same socket's PRIVATE face and opens for nobody outside.${squatNote}]`
                    : `[service ${name} answers a PUBLIC door: ${said}. Hand the user THAT URL with any path?query the server prints grafted on — a localhost:NNNN it prints is the same socket's PRIVATE spelling and opens for nobody outside.${squatNote}]`);
        } else {
            // the cure names the service's OWN situation: a granted
            // door it ignored, an exhausted offer (holders named — one
            // stop away from a free door), or a computer without the
            // offer at all
            const assigns = computer.assigns;
            const knob = held.door
                ? ` $PORT in this service's env already names jail port ${held.door.port}${held.door.url ? ` (public at ${held.door.url})` : ''} — the server did not take it; point its own port knob at $PORT (a --port flag, a PORT env: its docs name the knob) and restart: connect("${name}", stop: true), then connect again.`
                : assigns?.port
                  ? ` $${assigns.port} is absent from this service's env — no door stood free at its stand; stop a door-holder to free one, or keep this service private.`
                  : " Point the server's own port knob at a door and restart it.";
            const said = doors.length > 0
                ? `The PUBLIC doors: ${doors.map((door: any) => `jail port ${door.port}${door.url ? ` at ${door.url}` : ''}${leases.has(door.port) && leases.get(door.port) !== name ? ` (leased to ${leases.get(door.port)})` : ''}`).join('; ')}.${knob}`
                : 'NO ingress stands on this machine — nothing outside reaches the jail; say so to the user instead of handing a URL.';
            this.#say(name, { via: 'machine', from: name },
                `[service ${name} listens on port${opened.length === 1 ? '' : 's'} ${opened.join(', ')} — PRIVATE: nothing outside the jail reaches it, and a localhost URL handed to the user opens for NOBODY. ${said}]`);
        }
        // the glass AFTER the letter: a world that closes on this event
        // must already find the verdict in the mailbox
        on('resident-bind', {
            name,
            ports: opened,
            loopback: loopOpened,
            doors: pub.map((door: any) => door.port),
            ...(Array.isArray(held.links) && held.links.length > 0 ? { links: held.links } : {}),
        });
    }

    // The voice's URL harvest — the link letter's eyes. Every service
    // line is scanned for URLs (cheap: one regex, a bounded keep); the
    // newest few ride the held entry so the bind letter (#inspect) can
    // compose THE LINK. When the bind letter went out before the server
    // said its URL, the watch stays armed for a few lines and ONE
    // follow-up letter carries the exact link the moment it exists —
    // then silence (an access log echoing request URLs hours later must
    // never draw letters).
    #hearLinks(name: any, held: any, text: string) {
        const armed = held.linkAwait != null;
        if (armed && ++held.linkLines > LINK_WATCH_LINES) held.linkAwait = null;
        const found = text.match(URL_RX);
        if (found === null) return;
        held.printed = [...(held.printed ?? []), ...found.map(url => url.replace(URL_TAIL, ''))].slice(-PRINTED_KEPT);
        if (held.linkAwait == null) return;
        const door = held.linkAwait;
        const link = publicSpelling(held.printed, door);
        if (link === null) return;
        held.linkAwait = null;
        // the refined spelling replaces the bare door URL wherever it is
        // served — the standing links (the doors view) and the glass both
        // say the same address the letter below hands the user
        held.links = [link, ...(Array.isArray(held.links) ? held.links.filter((url: any) => url !== door?.url && url !== link) : [])];
        this.#say(name, { via: 'machine', from: name },
            `[the URL service ${name} just printed, in its PUBLIC spelling — the exact link to hand the user:\n${link}\nHand that line WHOLE, character for character (a key shortened to "…" opens for nobody; a key riding a URL is the door's own pass, not a keyring secret). The spelling the server printed names its private bind inside the jail and opens for nobody outside.]`);
        // the refined link on the glass too — the same structure the
        // bind event carries, for the window whose pane opened on the
        // bare door URL before the server said its path
        this.#deps.on('resident-link', { name, links: [link] });
    }

    // The stdin lane — the duplex's inbound half (docs/TRANSPORT.md §5):
    // reading a standing process is MAIL, writing it is one raw line
    // typed onto its stdin. SERVICE only: an MCP resident's stdin
    // carries the framed protocol the machine itself speaks, and a raw
    // line injected there corrupts a frame mid-message. The verdict
    // names each refusal apart (§5) and the door phrases them; 'mute'
    // is a transport whose pipe cannot reach a stdin. Nothing beyond
    // the ask's own tool_use block is journaled: a typed line is
    // conversation, not standing state — restore re-stands the
    // command, never the conversation.
    write(name: any, text: string): 'ok' | 'missing' | 'mcp' | 'mute' {
        const held = this.standing.get(name);
        if (held === undefined) return 'missing';
        if (held.kind !== 'service') return 'mcp';
        if (typeof held.client?.write !== 'function') return 'mute';
        held.client.write(text);
        return 'ok';
    }

    // The delivery — the ONE seam every letter of a resident crosses,
    // whatever dialect spoke it (an MCP notification, a service's voice
    // line): the flood wall admits or kills, the EARS resolve live off
    // the kit, and each hearer gets the letter sealed with the machine's
    // own provenance stamp. Factored once so the walls can never drift
    // between dialects.
    #deliver(name: any, held: any, text: string, kind: any = undefined) {
        const { clock, policy, on, ears } = this.#deps;
        // The flood wall (a policy wall, machine-side): a resident that
        // out-talks the wall is killed — mail is context weight, and an
        // unbounded writer would compact its hearers' whole memory away.
        // The wall only REQUESTS; the close wire reports the death and
        // phrases the cause.
        if (!held.counter.admit(clock.now(), knob(policy, 'DAEMON_MAIL'))) {
            this.stop(name, 'flood');
            return;
        }
        // THE EARS FOLLOW THE KIT (machine/names.ts wearsServer): the
        // letter lands on every live agent whose prompt's head WEARS
        // this resident — resolved PER DELIVERY, never frozen at attach,
        // so an edit moves the ears with the kit. Who stood the resident
        // is journal provenance, never a routing input. A letter NOBODY
        // wears WAITS in the undelivered spool — said on the glass (§5)
        // and delivered whole when a kit dresses (flush): attention is
        // not a blanket wake, and external bytes never land on a context
        // that did not dress for them — they wait for the dress.
        const heard = ears(name);
        if (heard.length === 0) {
            this.#spool(name, { via: 'resident', from: name, name: kind }, text);
            return;
        }
        // via="resident" is machine-stamped and unforgeable (trustOf reads
        // it as external — untrusted outside bytes); the source-supplied
        // kind is untrusted data the agent may branch on, never a machine
        // routing input.
        for (const to of heard) {
            to.mailbox.put(sealPercept({ via: 'resident', from: name, name: kind }, text));
            on('resident-mail', { name, to: to.id });
        }
    }

    // The organ's own letter post — ONE seam for every letter the
    // machine itself authors about a resident (the bind verdict with
    // THE LINK, the death letter). The wearers hear first — the kit
    // stays the ears' one source. With NO kit dressed, a letter in the
    // MACHINE's own words (via 'machine' — trust self, not outside
    // bytes, so the attention law's external half does not bind it)
    // lands on the resident's STANDER: the async tail of its own
    // connect returning to its author — the intent precedents (the
    // spawn author's SIGCHLD, the scheduled wake's addressee), read
    // live off the agent table, never a frozen route. Everything else
    // — a dead stander, or a letter QUOTING the resident's own bytes
    // (via 'resident', external taint) — waits in the spool for the
    // kit that dresses, exactly as before. This split is what ends the
    // observed deadlock class: a model stands a service, never dresses,
    // and waits forever for a verdict the spool cannot hand it.
    #say(name: any, attrs: any, text: string, by: any = this.standing.get(name)?.by ?? null) {
        const heard = this.#deps.ears(name);
        if (heard.length > 0) {
            for (const to of heard) to.mailbox.put(sealPercept(attrs, text));
            return;
        }
        const stander = attrs?.via === 'machine' && by != null ? this.#deps.alive(by) : null;
        if (stander !== null) {
            stander.mailbox.put(sealPercept(attrs, text));
            this.#deps.on('resident-mail', { name, to: stander.id });
            return;
        }
        this.#spool(name, attrs, text);
    }

    // The spool's inlet — one bounded box per NAME (the walls: DAEMONS
    // bounds who can speak, UNHEARD_SPOOL bounds how much waits).
    #spool(name: any, attrs: any, text: string) {
        const box = this.#undelivered.get(name) ?? { letters: [], dropped: 0 };
        box.letters.push({ attrs, text });
        if (box.letters.length > UNHEARD_SPOOL) {
            box.letters.shift();
            box.dropped++;
        }
        this.#undelivered.set(name, box);
        this.#deps.on('resident-unheard', { name, spooled: box.letters.length });
    }

    // The spool's outlet — called whenever the EARS may have changed (a
    // registry bind can rewrite any prompt's kit; a birth adds a live
    // wearer): every waiting letter lands on the kit that dressed, in
    // arrival order, sealed with its ORIGINAL provenance; an overflow
    // that dropped letters is said beside them (§5). Cheap by
    // construction: only names that spoke unheard hold a box, and the
    // caps bound both axes.
    flush() {
        const { on, ears } = this.#deps;
        for (const [name, box] of [...this.#undelivered.entries()]) {
            const heard = ears(name);
            if (heard.length === 0) continue;
            this.#undelivered.delete(name);
            for (const to of heard) {
                if (box.dropped > 0) {
                    to.mailbox.put(sealPercept({ via: 'machine', from: name }, `[${box.dropped} earlier letter(s) from ${name} overflowed the unheard spool and were dropped]`));
                }
                for (const letter of box.letters) to.mailbox.put(sealPercept(letter.attrs, letter.text));
                on('resident-mail', { name, to: to.id, spooled: box.letters.length });
            }
        }
    }

    // The close wire — the ONE author of a resident's death, both
    // dialects: a self-death leaves the table by itself (a hand's kill
    // already removed its own entry; the identity check only scopes the
    // removal — a restart may hold the name by now), the bridges drop,
    // and the death is reported exactly once: the tombstone, the
    // resident-exit event, the letter to the wearers.
    #reap(name: any, held: any, { exit: code, killed, tail }: any) {
        const { on, policy, clock } = this.#deps;
        if (held.watchTimer != null) {
            clearTimeout(held.watchTimer); // the bind watch dies with the life it watched
            held.watchTimer = null;
        }
        if (this.standing.get(name) === held) this.standing.delete(name);
        this.#dropBridges(name);
        if (!held.stood) {
            // died before it stood — keep the death's evidence for the
            // verdict the caller phrases (the close wire fires BEFORE
            // the adapter's throw lands in the catch)
            held.died = { exit: code, killed, tail };
            return;
        }
        if (killed === 'power-off') return; // a park, not a death
        this.#deps.journal({ kind: DAEMON, name, tombstone: true, ...(code !== null ? { exit: code } : {}), ...(held.stoppedBy != null ? { by: held.stoppedBy } : {}) });
        on('resident-exit', { name, exit: code, killed, ...(held.stoppedBy != null ? { by: held.stoppedBy } : {}) });
        const quota = knob(policy, 'DAEMON_MAIL');
        // Taint rides the CONTENT, not the messenger's convenience: the
        // flood letter and a tail-less exit are the machine's own words —
        // via 'machine', trust self. An exit letter QUOTING the
        // resident's stderr carries raw outside bytes and stays
        // via 'resident' (external) — the tail is the one part an
        // adversarial process authored.
        const quotes = killed !== 'flood' && Boolean(tail);
        // The letter names the VERSION that died: a stop's letter may
        // arrive AFTER the next incarnation's up-answer, and a bare
        // name reads as the new one dying. A service has no version —
        // its bare name IS its identity, the command its source.
        const service = held.kind === 'service';
        const who = `${service ? 'service' : 'resident'} ${name}${held.version != null ? `@v${held.version}` : ''}`;
        // A service that died on its OWN within seconds of standing has
        // one overwhelmingly likely cause — a start script that
        // backgrounds the real server and exits (the adopted-software
        // shape). The letter teaches the cure at the moment the wall
        // holds; the transport already reaped whatever the command left
        // behind, so the ghost cannot even half-live.
        const lived = clock.now() - (held.since ?? clock.now());
        const hint =
            service && killed === null && lived < 30_000
                ? ` It exited ${Math.max(1, Math.round(lived / 1000))}s after standing — a start script that backgrounds the real server and exits? A service's command must be its FOREGROUND form: the machine itself holds the standing, and whatever the command left running died with it (lookup("service-skill") is the shape).`
                : '';
        const attrs = { via: quotes ? 'resident' : 'machine', from: name };
        const letter =
            killed === 'flood'
                ? service
                    ? `[${who} killed: DAEMON_MAIL (${quota} lines/hour) flooded — stdout is MAIL and the wall holds; route chatter to stderr or a log file, keep stdout for real events, and start it again]`
                    : `[${who} killed: DAEMON_MAIL (${quota} notifications/hour) flooded — the resident out-talked the wall; fix its chatter and start it again]`
                : `[${who} exited (${code !== null ? `exit ${code}` : (killed ?? 'fault')})${hint}${tail ? ` — stderr tail:\n${tail}` : ''}]`;
        // The death letter goes where the life's letters went — the
        // WEARERS (their ears just went deaf; a kit line outlives the
        // resident, so they still resolve). Nobody wearing: a letter in
        // the machine's own words reaches the STANDER (#say — the entry
        // already left the table, so its `by` rides explicitly); a
        // quoting letter, or a dead stander, WAITS in the spool exactly
        // like the life's letters did — a death spoken into deaf air is
        // the one trace the failure leaves, and it must land when the
        // ears arrive.
        this.#say(name, attrs, letter, held.by ?? null);
    }

    // A hand's kill — the door's stop, the flood wall, shutdown's
    // power-off: remove the name from the table (departure is the hand's
    // act — the name frees for a restart at once), drop its bridges, and
    // close the client with its cause. Reporting is deliberately ABSENT
    // here: the close wire is the one author of a death's tombstone,
    // event and letter, so no kill site can double-report. `by` is the
    // stopping AGENT when a door's hand did it (§8: who stopped a shared
    // resident is a journal fact, stamped at the one moment it is known
    // — the close wire carries it onto the tombstone); the machine's own
    // kills (the flood wall, shutdown) carry none.
    stop(name: any, cause = 'stopped', by: any = null) {
        const held = this.standing.get(name);
        if (held === undefined) return false;
        held.stoppedBy = by;
        this.standing.delete(name);
        this.#dropBridges(name);
        held.client.close(cause);
        return true;
    }

    // Shutdown's sweep: every resident parks through the power boundary
    // exactly as agents do — the processes die with the run (an orphan
    // holding a socket past its machine is a zombie), the DAEMON records
    // stand untombstoned, and the next boot's restore stands every one
    // of them up again. The cause says all of it — the close wire reads
    // 'power-off' and reports nothing: a shutdown is a park, not a death.
    stopAll(cause: any) {
        for (const name of [...this.standing.keys()]) this.stop(name, cause);
    }

    // Drop every bridge binding a resident owns — on its close, so a name
    // is callable only while its server stands (the ephemeral-view canon).
    #dropBridges(name: any) {
        for (const key of [...this.#bridges.keys()]) {
            if (this.#bridges.get(key)?.resident === name) this.#bridges.delete(key);
        }
    }

    // The roster re-fetch — tools/list_changed's answer, per the protocol.
    // ONE flight per resident (the repairing/#booted precedent — the
    // memoized promise IS the discipline): a change arriving mid-flight
    // marks the roster stale and the same flight runs once more, so a
    // notification storm coalesces to back-to-back fetches, never a pile —
    // the flood wall needs no new arm. The swap itself is SYNCHRONOUS
    // (fetch first, then drop-and-set in one turn), so no call ever
    // observes a half-rostered bridge table. A resident that died or was
    // replaced mid-flight is left alone — the close wire owned its
    // bridges, and a restart's fresh attach listed its own roster.
    // A fetch that fails is SAID (§5), never silent: the roster stays as
    // held — stale, but the glass names it — and the server's next
    // list_changed retries.
    #relist(name: any, held: any) {
        const { on } = this.#deps;
        if (held.client === undefined) return; // a change during the handshake — the attach's own tools/list is younger than it
        if (held.relisting) {
            held.restale = true;
            return;
        }
        held.relisting = (async () => {
            try {
                do {
                    held.restale = false;
                    const tools = await held.client.listTools();
                    if (this.standing.get(name) !== held) return; // dead or replaced mid-flight — not ours to touch
                    const before = new Set(held.tools.map((tool: any) => tool.name));
                    const after = new Set(tools.map((tool: any) => tool.name));
                    held.tools = tools;
                    this.#dropBridges(name);
                    for (const tool of tools) this.#bridges.set(`${name}/${tool.name}`, { resident: name, tool: tool.name, schema: tool });
                    on('resident-relist', {
                        name,
                        tools: tools.length,
                        added: [...after].filter(tool => !before.has(tool)),
                        removed: [...before].filter(tool => !after.has(tool)),
                    });
                } while (held.restale && this.standing.get(name) === held);
            } catch {
                on('resident-relist-failed', { name });
            } finally {
                held.relisting = null;
            }
        })();
    }

    // Call a standing resident's tool — the request/response lane the raw
    // wire lacked. Returns an ExecResult-shaped answer the promoted lane
    // (machine/tools.ts bridgeLane) frames with callAnswer exactly like a
    // call's; null when the name is not a bridge. Arguments
    // ride as DATA (the MCP tools/call `arguments`), never as code.
    async callBridge(name: any, input: any) {
        const { clock, store } = this.#deps;
        const bridge = this.#bridges.get(name);
        if (bridge === undefined) return null;
        const t0 = clock.now();
        const held = this.standing.get(bridge.resident);
        if (held === undefined) {
            return { out: '', err: `the resident "${bridge.resident}" no longer stands`, exit: null, ms: 0, killed: null };
        }
        try {
            const result = await held.client.callTool(bridge.tool, input ?? {});
            const { text, isError, media } = toolContent(result);
            // Media a resident returns INLINE (an MCP image/audio block) lands
            // on the blob plane here (core/blob landMedia — the one rite) —
            // the tool_result gets the label (so the chat renders it, exactly
            // like a percept'd upload), and EVERY modality rides back as a
            // ref block: structure on M, journaled with the message. Whether
            // the model perceives it is the wire's one decision (core/blob
            // rehydrate) — an image renders, an audio block drops there and
            // its label speaks. Without a store the bytes have nowhere to
            // live — landMedia degrades honestly to a note.
            const { lines, riders } = await landMedia(store, media);
            const out = [text, ...lines].filter(part => part !== '').join('\n');
            return { out, err: '', exit: isError ? 1 : 0, ms: clock.now() - t0, killed: null, media: riders };
        } catch (err: any) {
            const message = err !== null && typeof err === 'object' && 'message' in err ? err.message : String(err);
            return { out: '', err: String(message), exit: null, ms: clock.now() - t0, killed: null };
        }
    }
}
