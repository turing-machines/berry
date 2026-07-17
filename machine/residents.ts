import { sealLetter } from './crossing.ts';
import { cure } from './door.ts';
import { knob } from './policy.ts';
import { toolContent, wakeName, notifyContent, MCP_TIMEOUT } from '../core/mcp/index.ts';
import { asScript, RESIDENT_LINE, echoLine } from '../core/computer/index.ts';
import { isCode, afterHead } from '../core/registry/index.ts';
import { landMedia } from '../core/blob/index.ts';
import { DAEMON } from '../core/store/index.ts';
import { windowCounter, HOUR } from '../core/std/index.ts';
import type { Store } from '../core/store/index.ts';
import type { Clock } from '../core/clock/index.ts';
import type { ConnectMcp } from '../core/mcp/index.ts';
import type { Lanes } from '../core/lane/index.ts';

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
    trigger?: (agent: any, name: string) => RegExp | null; // THE EAR'S TRIGGER (§17, names.ts voiceTrigger): a wearer's declared wake filter over this resident's own bytes; null = every line wakes
    nudge?: () => void; // THE LEASE'S WAKE (§17, machine #nudge): a resident leaving the table was its wearers' hold — the reaping gate re-asks
    alive: (id: number) => any | null; // an agent by id, live mailbox only — the STANDER's address for the machine's own letters (#say); null when dead or parked shut
    lanes?: Lanes | null; // the foreign-plane ledger (core/lane) — a standing body's voice and typed lines land on its OWN plane (RESIDENT §F: its life reads as a chat); absent = the wearers' mail is the only landing
}

// The attach answer — a verdict, never a bare boolean (§5: the refusal
// names the cause): 'wire' — no MCP connector mounted on this machine;
// 'transport' — the computer holds no residents; 'body' — nothing
// runnable under the name; 'handshake' — the server ran and died (tail
// carries its last stderr words) or never spoke MCP; 'start' — a
// SERVICE died as it started (its stderr tail rides as evidence);
// 'doors' — the service DECLARED a public door and none could be
// granted (every door leased, or none stands on this computer): a
// declared need the machine cannot meet refuses the stand whole,
// never a portless server the model believes is public.
export type AttachVerdict =
    | { stood: true }
    | { stood: false; why: 'wire' | 'transport' | 'body' | 'handshake' | 'start' | 'doors'; tail?: string; exit?: number | null };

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
    #undelivered = new Map<string, { letters: Array<{ attrs: any; text: string; riders?: any[] }>; dropped: number }>();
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
            // NO kind tag (RESIDENT §B: types are observed, never
            // declared) — two seam properties carry everything a branch
            // ever keyed on: `wire` is the voice wire's DIALECT (§A, a
            // property of the wire — framed JSON-RPC here, raw lines on
            // a service), `source` is the STANDING SOURCE (a land fact:
            // 'kit' — a live kit's wear governs this stand, the demand
            // law reconciles it; 'world' — the world's own demand, the
            // connect door alone stands and stops it).
            wire: 'framed',
            source: 'kit',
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
            // Media rides mail exactly as it rides a tool result: a
            // notification whose params.content carries image/audio
            // blocks (core/mcp notifyContent — the tools/call dialect)
            // lands its bytes on the blob plane (landMedia, the one
            // rite) and the letter arrives with the label in its text
            // and the ref block beside it — the wearer SEES the sticker
            // a bridge relays, no download-record-lookup dance. The
            // landing is async, so letters CHAIN per resident (mailing)
            // and arrival order holds; the plain-text fast path stays
            // synchronous while no chain is in flight.
            const { text, media } = notifyContent(params);
            if (media.length === 0 && held.mailing === undefined) {
                this.#deliver(name, held, text, wake.name);
                return;
            }
            const { store } = this.#deps;
            const tail = (held.mailing ?? Promise.resolve()).then(async () => {
                let lines: string[] = [];
                let riders: any[] = [];
                if (media.length > 0) {
                    try {
                        ({ lines, riders } = await landMedia(store, media));
                    } catch {
                        lines = [`[${media.length} media block(s) could not land on the blob plane]`]; // said, never dropped silently (§5)
                    }
                }
                this.#deliver(name, held, [text, ...lines].filter(part => part !== '').join('\n'), wake.name, riders);
            });
            held.mailing = tail;
            void tail.then(() => {
                if (held.mailing === tail) held.mailing = undefined;
            });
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
        // notification becomes a letter ONLY for a resource actually watched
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
            wire: 'lines', // the voice wire's DIALECT (RESIDENT §A): raw lines — stdout is speech, stdin takes typed lines
            source: 'world', // the standing source (a land fact): the world's own demand — the connect door alone stands and stops it, the demand law never sweeps it
            counter: windowCounter(HOUR),
            tools: [],
            subscribed: new Set<string>(),
            stood: false,
            // fresh = the author's own act (the connect door); false = a
            // RESTORE re-stand — the machine keeping its record across
            // the power boundary. The bind seam letters the first and
            // stays glass-only on the second (#inspect).
            fresh: journal,
        };
        const clip = (line: string) =>
            line.length > RESIDENT_LINE ? `${line.slice(0, RESIDENT_LINE)} [clipped: RESIDENT_LINE (${RESIDENT_LINE} chars); full line ${line.length} chars]` : line;
        // The bind seam's BEFORE snapshot — the DEGRADED path's
        // baseline only: a computer that cannot attribute owners
        // (no boundBy) gets the inspection's diff of the live LISTEN
        // table against this; a computer with eyes on owners never
        // consults it. The loopback table rides beside it
        // (loopbacks() — jailed computers only): a 127.0.0.1 bind is
        // a different mistake than a private port, and the letter
        // must name it apart.
        try {
            held.ports = typeof computer.listening === 'function' ? await computer.listening() : null;
            held.loops = typeof computer.loopbacks === 'function' ? await computer.loopbacks() : null;
        } catch {
            held.ports = null;
            held.loops = null;
        }
        // THE GROUND — the service's place, decided at the stand and a
        // journal fact from then on (§8): a FRESH stand goes on the
        // ground ('home' — the same home every call works in, so what
        // the author wrote the service serves); a RESTORE re-stands
        // exactly what its DAEMON record says, and a record from before
        // the field carries none — the old per-name cwd (§10: absence
        // reads as the old meaning).
        const ground = journal ? 'home' : typeof spec?.ground === 'string' && spec.ground !== '' ? spec.ground : null;
        let pipe: any;
        try {
            // asScript gives a bare shell line its /bin/sh hat (the exec
            // dialect's default); a full #! script rides its own. The
            // volume is the same standing mount every call gets — the
            // registry's code tools answer by name inside the service.
            // THE PORT ASK rides the spec: `port: true` is the fresh
            // declaration (the connect door's word — lease any free
            // door), `door: <number>` the journal's recorded lease at a
            // restore (re-claim THAT door, any restore order). Absent —
            // the resident serves nobody outside and spends no door.
            pipe = await computer.transport(asScript(command), {
                name,
                args: spec?.args ?? [],
                door: typeof spec?.door === 'number' ? spec.door : spec?.port === true ? true : null,
                ground,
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
        // A DECLARED door the adapter could not grant refuses the stand
        // WHOLE (§5): a server stood portless while its author believes
        // it public is a dead URL handed to the user later — the very
        // failure the declaration exists to end. The pipe is taken back
        // down; the door phrases the refusal with the holders named.
        const asked = typeof spec?.door === 'number' || spec?.port === true;
        if (asked && (pipe.door ?? null) === null) {
            pipe.close('stopped');
            return { stood: false, why: 'doors' };
        }
        // the GRANT rides the held entry — the door answer states which
        // public door this service's env carries as $PORT, instead of
        // leaving the env a guess; the cwd beside it, so the answer
        // names where relative paths actually resolve. Gated on the ASK:
        // an unsolicited door from an adapter dresses nobody.
        held.door = asked ? (pipe.door ?? null) : null;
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
        // A DECLARED door extends the ladder into a steady beat until
        // the bind: the declaration promises a server (a cold start —
        // an npx install — binds minutes late), and a watch that gave
        // up early is THE LINK the author never receives and a
        // hand-composed URL handed in its place. Portless residents
        // keep the bounded ladder — nothing was promised. Each timer
        // re-checks the entry it watches: a death or a restart under
        // the same name ends the chain, a bind ends it by its own
        // flag. unref'd — a watch never holds the process open.
        const watch = (at: number) => {
            const ladder = at < WATCH_MS.length;
            if (!ladder && held.door == null) return;
            const wait = ladder
                ? WATCH_MS[at]! - (at > 0 ? WATCH_MS[at - 1]! : 0)
                : WATCH_MS[WATCH_MS.length - 1]! - WATCH_MS[WATCH_MS.length - 2]!;
            const timer = setTimeout(() => {
                held.watchTimer = null;
                if (this.standing.get(name) !== held || held.bound) return;
                void this.#inspect(name, held, true);
                watch(at + 1);
            }, wait);
            (timer as any).unref?.();
            held.watchTimer = timer;
        };
        watch(0);
        // The DAEMON record carries the LEASE and the GROUND beside the
        // command: both are facts of this standing (§8 — stamped at the
        // one moment they are known), so restore re-claims the SAME
        // port and re-stands on the SAME ground in any order. Absence
        // reads as the old meaning (§10): portless, and the per-name
        // cwd of the records written before the ground existed.
        if (journal) this.#deps.journal({ kind: DAEMON, name, command, ...(spec?.args?.length ? { args: spec.args } : {}), ...(held.door !== null ? { door: held.door.port } : {}), ...(ground !== null ? { ground } : {}), by });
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
        let opened: number[] = [];
        let loopOpened: number[] = [];
        try {
            // OWNERSHIP first (§11 test 2: whose socket a port is, is a
            // fact the computer can READ — the resident's whole tree
            // shares the session its transport records, and the kernel
            // pairs every LISTEN socket with the processes holding it).
            // Two services standing in parallel each get exactly their
            // own binds; a diff of the jail-wide table against a
            // stand-time snapshot hands one resident the other's port
            // whenever their windows overlap — a false verdict mailed
            // with a working URL, or a squat WARNING for a socket the
            // accused never bound. The diff stands ONLY as the degraded
            // path, for a computer without eyes on owners.
            const owned = typeof computer.boundBy === 'function' ? await computer.boundBy(name) : null;
            if (owned !== null) {
                opened = Array.isArray(owned.open) ? owned.open : [];
                loopOpened = Array.isArray(owned.loopback) ? owned.loopback : [];
            } else {
                const after = await computer.listening();
                if (!Array.isArray(after)) return;
                const afterLoop = typeof computer.loopbacks === 'function' ? await computer.loopbacks() : [];
                const before = new Set(held.ports ?? []);
                const beforeLoop = new Set(held.loops ?? []);
                opened = after.filter((port: number) => !before.has(port));
                loopOpened = (Array.isArray(afterLoop) ? afterLoop : []).filter((port: number) => !beforeLoop.has(port));
            }
        } finally {
            held.inspecting = false;
        }
        if (this.standing.get(name) !== held) return; // died or replaced mid-probe
        if (opened.length === 0 && loopOpened.length === 0) return; // nothing bound yet — a later line retries
        held.bound = true;
        const doors = Array.isArray(computer.ingress) ? computer.ingress : [];
        const pub = doors.filter((door: any) => opened.includes(door.port));
        // THE RESTORE'S SILENCE — a re-stand answers no act: the machine
        // is keeping its own record across the power boundary, and the
        // verdict belongs on the GLASS and the views (resident-bind,
        // doors(), the pane's seed), never in the mail. A letter here
        // WAKES the model, and a model woken by every boot answered a
        // question nobody asked — every restart and every park/wake
        // cycle re-spoke "the door holds" into the stander's chat (the
        // observed failure this gate ends). What still rides is a
        // BROKEN PROMISE: the DAEMON record carries the leased door,
        // and a re-stand that did not re-bind exactly it — lost,
        // loopback-bound, or bound elsewhere (the public URL the user
        // holds moved) — is news the wearer must hear and act on. A
        // record that promised nothing has nothing to break: silent.
        const promised = typeof held.spec?.door === 'number' ? held.spec.door : null;
        const silent = held.fresh !== true && (promised === null || pub.some((door: any) => door.port === promised));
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
            if (!silent)
                this.#say(name, { via: 'machine', from: name },
                    `[service ${name} listens on 127.0.0.1:${loopOpened.join(', 127.0.0.1:')} — LOOPBACK ONLY, inside the jail: the public door forwards to the jail's interface, never its loopback, so nothing outside reaches this server — not even through the granted door. Bind 0.0.0.0 (a --host/--bind flag or a HOST env — the server's docs name the knob)${granted}, then restart: connect("${name}", stop: true), then connect again.]`);
            on('resident-bind', { name, ports: [], loopback: loopOpened, doors: [] });
            return;
        }
        const leases = typeof computer.leases === 'function' ? new Map(computer.leases().map((lease: any) => [lease.port, lease.holder])) : new Map();
        if (pub.length > 0) {
            // THE LOOK THROUGH THE DOOR — the machine vouches only for
            // what it READ (§11): one bounded GET through the door's
            // own publish address, before the letter that hands THE
            // LINK. What was read rides the letter as a FACT, never a
            // wall: a 2xx is the working page; a 404/5xx is named at
            // the one moment the cure is one look away (the observed
            // live failure: a LISTEN socket over an empty directory,
            // THE LINK handed whole, the user's first click a 404); a
            // socket that accepts without HTTP is said as that (a
            // raw-protocol server is legitimate); an unseeing probe
            // says nothing.
            let seen: any = null;
            if (typeof computer.knock === 'function') {
                try {
                    seen = await computer.knock(pub[0].port);
                } catch {
                    seen = null;
                }
                if (this.standing.get(name) !== held) return; // died or replaced mid-knock
            }
            held.observed = seen; // the glass carries the same fact the letter says
            const looked =
                seen === null
                    ? ''
                    : seen.raw === true
                      ? ' The machine looked through the door: the socket accepts but does not speak HTTP — right for a raw-protocol server; a web page was NOT observed.'
                      : seen.status >= 400
                        ? ` The machine looked through the door: GET / answers HTTP ${seen.status} — the link opens to that status right now. If a page was meant, check what the server actually serves (a file server answers 404 over an empty or missing directory — is the served path where the files are?).`
                        : ` The machine looked through the door: GET / answers HTTP ${seen.status}.`;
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
            if (link === null && !silent) {
                held.linkAwait = pub.find((door: any) => door.url !== null) ?? null;
                held.linkLines = 0;
            }
            // THE LINK rides its own line: a model relaying a long keyed
            // URL inside prose shortens it (a 64-hex key becomes "…" — a
            // dead link handed politely); a whole line copies whole.
            // And the door teaches BOTH directions (§5): the private
            // face opens for nobody outside — said for years — and the
            // public URL opens INWARD for nobody warranted: the door
            // publishes toward the world, a jail's own egress may never
            // reach back through it (dev's *.localhost lands on the
            // jail's empty loopback), and the observed live failure is
            // an author probing the public URL from exec and the
            // browser, refused every time, diagnosing a healthy server
            // as down. One clause names the author's own eye.
            const inward = ` Your OWN check rides the PRIVATE face — http://127.0.0.1:${pub.map((door: any) => door.port).join(', http://127.0.0.1:')} from exec or the browser — never this URL: the door publishes OUTWARD, its URL is the user's way in, and from inside the jail it is not warranted to open at all.`;
            if (!silent)
                this.#say(name, { via: 'machine', from: name },
                    link !== null
                        ? `[service ${name} answers a PUBLIC door: ${said}.${looked} THE LINK to hand the user, verbatim:\n${link}\nHand that line WHOLE, character for character — a key shortened to "…" or a re-typed host opens for NOBODY. A key riding this URL is the door's own pass, meant for whoever holds the link — the secrets law guards the operator's keyring, never a link the machine hands you. Every other spelling the server prints (localhost:NNNN, any host with the jail port) is the same socket's PRIVATE face and opens for nobody outside.${inward}${squatNote}${this.#staleMark(name, held)}]`
                        : `[service ${name} answers a PUBLIC door: ${said}.${looked} Hand the user THAT URL with any path?query the server prints grafted on — a localhost:NNNN it prints is the same socket's PRIVATE spelling and opens for nobody outside.${inward}${squatNote}${this.#staleMark(name, held)}]`);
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
            if (!silent)
                this.#say(name, { via: 'machine', from: name },
                    `[service ${name} listens on port${opened.length === 1 ? '' : 's'} ${opened.join(', ')} — PRIVATE: nothing outside the jail reaches it, and a localhost URL handed to the user opens for NOBODY. ${said}${this.#staleMark(name, held)}]`);
        }
        // the glass AFTER the letter: a world that closes on this event
        // must already find the verdict in the mailbox
        on('resident-bind', {
            name,
            ports: opened,
            loopback: loopOpened,
            doors: pub.map((door: any) => door.port),
            ...(Array.isArray(held.links) && held.links.length > 0 ? { links: held.links } : {}),
            ...(held.observed != null ? { observed: held.observed.raw === true ? 'raw' : held.observed.status } : {}),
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
            `[the URL service ${name} just printed, in its PUBLIC spelling — the exact link to hand the user:\n${link}\nHand that line WHOLE, character for character (a key shortened to "…" opens for nobody; a key riding a URL is the door's own pass, not a keyring secret). The spelling the server printed names its private bind inside the jail and opens for nobody outside.${this.#staleMark(name, held)}]`);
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
    write(name: any, text: string): 'ok' | 'missing' | 'framed' | 'mute' {
        const held = this.standing.get(name);
        if (held === undefined) return 'missing';
        if (held.wire !== 'lines') return 'framed'; // a framed wire's stdin carries the protocol the machine itself speaks — a raw line would corrupt a frame
        if (typeof held.client?.write !== 'function') return 'mute';
        held.client.write(text);
        // the typed line lands on the resident's OWN lane too (§F: its
        // life reads as a chat) — a user turn wearing the stdin wire's
        // provenance; the wearers' mail is untouched (a typed line is
        // conversation with the resident, not its wearers' news)
        this.#lane(name, held, { role: 'user', content: text, wire: 'stdio', letter: { via: 'stdin', from: 'world' } });
        return 'ok';
    }

    // One witnessed line onto the resident's own plane — fire-and-forget
    // but ORDERED: appends chain per resident (the grant awaits the
    // ledger's warm; two voice lines must not race their seqs), and a
    // store fault dies silently here (the ledger already said it on the
    // exhaust; the wearers' mail is the delivery that matters).
    #lane(name: any, held: any, fields: Record<string, any>) {
        const { lanes } = this.#deps;
        if (lanes == null) return;
        held.laning = ((held.laning ?? Promise.resolve()) as Promise<void>)
            .then(async () => {
                await lanes.append(await lanes.grant(name), fields);
            })
            .catch(() => {});
    }

    // The delivery — the ONE seam every letter of a resident crosses,
    // whatever dialect spoke it (an MCP notification, a service's voice
    // line): the flood wall admits or kills, the EARS resolve live off
    // the kit, and each hearer gets the letter sealed with the machine's
    // own provenance stamp. Factored once so the walls can never drift
    // between dialects.
    #deliver(name: any, held: any, text: string, kind: any = undefined, riders: any[] = []) {
        const { clock, policy, on, ears, trigger } = this.#deps;
        // The VOICE lands on the resident's own lane first (§F), before
        // any wall: the lane is the archive of this life, and a line the
        // ears filter as chatter — or that kills the speaker at the
        // flood wall below — is still a line it spoke. Raw-line wires
        // only: a framed wire's notifications are protocol traffic, and
        // their mail rendering is already the readable form.
        if (held.wire === 'lines') this.#lane(name, held, { role: 'assistant', content: text, wire: 'stdio' });
        // THE EARS FOLLOW THE KIT (machine/names.ts wearsServer), and
        // each ear wears its TRIGGER (§17, names.ts voiceTrigger): a
        // wearer that declared a pattern for this resident wakes only
        // on a matching line — the unmatched line is its declared
        // chatter (a wake costs a burst; the model must not be the
        // filter at full burst price — the observed live shape: a
        // listener burning a burst per access-log line while its one
        // real marker drowned). Both resolved PER DELIVERY, never
        // frozen at attach, so an edit moves ears and trigger with the
        // kit. Who stood the resident is journal provenance, never a
        // routing input.
        const heard = ears(name);
        const woken = heard.filter((to: any) => {
            const sieve = trigger?.(to, name) ?? null;
            return sieve === null || sieve.test(text);
        });
        // A line EVERY wearer declared chatter wakes nobody, lands
        // nowhere and weighs nothing — so it never counts toward the
        // flood wall either: the wall guards context weight, and a
        // filtered line adds none (a service whose noise is fully
        // declared away must not be killed for speaking it).
        if (heard.length > 0 && woken.length === 0) return;
        // A letter NOBODY wears WAITS in the undelivered spool — said
        // on the glass (§5) and delivered when a kit dresses (flush):
        // attention is not a blanket wake, and external bytes never
        // land on a context that did not dress for them — they wait
        // for the dress. The spool is its OWN wall (bounded, oldest
        // drop), so an unheard line weighs no context and never counts
        // toward the flood wall either — an unworn worker logging its
        // work must not be killed for speech nobody pays for. The wall
        // meters DELIVERED speech alone, from the moment ears exist;
        // nothing accrues while nobody wears, or the first wearer
        // would buy a kill with the dress.
        if (heard.length === 0) {
            this.#spool(name, { via: 'resident', from: name, name: kind }, text, riders);
            return;
        }
        // The flood wall (a policy wall, machine-side): a resident that
        // out-talks the wall is killed — mail is context weight, and an
        // unbounded writer would compact its hearers' whole memory away.
        // The wall only REQUESTS; the close wire reports the death and
        // phrases the cause.
        if (!held.counter.admit(clock.now(), knob(policy, 'DAEMON_MAIL'))) {
            this.stop(name, 'flood');
            return;
        }
        // via="resident" is machine-stamped and unforgeable (trustOf reads
        // it as external — untrusted outside bytes); the source-supplied
        // kind is untrusted data the agent may branch on, never a machine
        // routing input. Media riders (a notification's landed blocks)
        // ride the seal — the letter lands them beside its text.
        for (const to of woken) {
            to.mailbox.put(sealLetter({ via: 'resident', from: name, name: kind }, text, riders));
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
    // The staleness mark — a bind letter races a deliberate stop: the
    // knock is observed asynchronously, and a letter composed for a
    // life that has since ended must SAY so, or the reader hands the
    // user a link the stop already closed (the observed failure: "the
    // site answers 200, open it" spoken about a stopped service). The
    // check is identity, not name: a restart's new life speaks its own
    // letters and wears no mark.
    #staleMark(name: any, held: any): string {
        return this.standing.get(name) === held
            ? ''
            : ' NOTE: this letter speaks for a LIFE THAT HAS ENDED — a stop or a death landed after this was observed; if the service stands again, a newer letter speaks for the new life.';
    }

    #say(name: any, attrs: any, text: string, by: any = this.standing.get(name)?.by ?? null) {
        const heard = this.#deps.ears(name);
        if (heard.length > 0) {
            for (const to of heard) to.mailbox.put(sealLetter(attrs, text));
            return;
        }
        const stander = attrs?.via === 'machine' && by != null ? this.#deps.alive(by) : null;
        if (stander !== null) {
            stander.mailbox.put(sealLetter(attrs, text));
            this.#deps.on('resident-mail', { name, to: stander.id });
            return;
        }
        this.#spool(name, attrs, text);
    }

    // The spool's inlet — one bounded box per NAME (the walls: DAEMONS
    // bounds who can speak, UNHEARD_SPOOL bounds how much waits).
    #spool(name: any, attrs: any, text: string, riders: any[] = []) {
        const box = this.#undelivered.get(name) ?? { letters: [], dropped: 0 };
        box.letters.push({ attrs, text, ...(riders.length > 0 ? { riders } : {}) });
        if (box.letters.length > UNHEARD_SPOOL) {
            box.letters.shift();
            box.dropped++;
        }
        this.#undelivered.set(name, box);
        // one event per line while the box fills; under overflow, one
        // per spool-length of drops — the glass stays informed and the
        // exhaust stays bounded under a runaway unworn writer
        if (box.dropped === 0 || box.dropped % UNHEARD_SPOOL === 0)
            this.#deps.on('resident-unheard', { name, spooled: box.letters.length, ...(box.dropped > 0 ? { dropped: box.dropped } : {}) });
    }

    // The spool's outlet — called whenever the EARS may have changed (a
    // registry bind can rewrite any prompt's kit; a birth adds a live
    // wearer): every waiting letter lands on the kit that dressed, in
    // arrival order, sealed with its ORIGINAL provenance; an overflow
    // that dropped letters is said beside them (§5). Cheap by
    // construction: only names that spoke unheard hold a box, and the
    // caps bound both axes.
    flush() {
        const { on, ears, trigger } = this.#deps;
        for (const [name, box] of [...this.#undelivered.entries()]) {
            const heard = ears(name);
            if (heard.length === 0) continue;
            this.#undelivered.delete(name);
            for (const to of heard) {
                // the ear's trigger holds at the dress too (§17): the
                // spool must not land as the noise bomb the live
                // filter exists to end — a wearer's declared chatter
                // stays chatter whether it waited or not; machine
                // letters (via 'machine') always land
                const sieve = trigger?.(to, name) ?? null;
                const landing = sieve === null ? box.letters : box.letters.filter((letter: any) => letter.attrs?.via !== 'resident' || sieve.test(String(letter.text ?? '')));
                if (box.dropped > 0) {
                    to.mailbox.put(sealLetter({ via: 'machine', from: name }, `[${box.dropped} earlier letter(s) from ${name} overflowed the unheard spool and were dropped]`));
                }
                for (const letter of landing) to.mailbox.put(sealLetter(letter.attrs, letter.text, letter.riders ?? []));
                if (landing.length > 0 || box.dropped > 0) on('resident-mail', { name, to: to.id, spooled: landing.length });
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
        const service = held.wire === 'lines';
        const who = `${service ? 'service' : 'resident'} ${name}${held.version != null ? `@v${held.version}` : ''}`;
        // The shell's own verdicts speak first — exit 127 and 126 are
        // fixed vocabulary, never guesses, and the letter names their
        // cure (§5: the cause AND the cure): 127 is a command that does
        // not exist at its path — the classic confusion is record(),
        // which puts a body on the REGISTRY, never on the disk; 126 is
        // a file that exists but cannot be executed. Past those, a
        // service that died on its OWN within seconds of standing has
        // one overwhelmingly likely cause — a start script that
        // backgrounds the real server and exits (the adopted-software
        // shape). The letter teaches at the moment the wall holds; the
        // transport already reaped whatever the command left behind, so
        // the ghost cannot even half-live.
        const lived = clock.now() - (held.since ?? clock.now());
        const hint =
            service && killed === null
                ? code === 137 || code === 143
                    ? ` Exit ${code} is a SIGNAL death (${code === 137 ? 'SIGKILL' : 'SIGTERM'}), never the command's own exit: something KILLED the process — the jail's memory wall, the power boundary, an outside kill. The command's shape is not the suspect; start it again and watch.`
                    : code === 127
                      ? " Exit 127 is the shell's own verdict: a command in the line does not EXIST at that path. record() puts a body on the REGISTRY, never on the disk — a recorded code tool is already on the command's PATH by its bare name; a disk file must be written first (file-write, exec) and named by its real absolute path (the service runs in its OWN cwd, not where you wrote)."
                      : code === 126
                        ? " Exit 126 is the shell's own verdict: the file exists but is not EXECUTABLE — chmod +x it, or name its interpreter in the line (sh /abs/path)."
                        : lived < 30_000
                          ? ` It exited ${Math.max(1, Math.round(lived / 1000))}s after standing — a start script that backgrounds the real server and exits? A service's command must be its FOREGROUND form: the machine itself holds the standing, and whatever the command left running died with it (lookup("service-skill") is the shape).`
                          : ''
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
        // ONE exception, the restore-silence law again: a hand's OWN
        // stop was already answered at its door, and a plain
        // "(stopped)" letter back to the stopper wakes a model to read
        // its own act (the observed spam: a burst spent explaining
        // "this is the stop I just did"). Other wearers still hear —
        // the stop is news to THEM — and a letter QUOTING the
        // resident's last bytes rides even to the stopper: the door
        // answer never carried those. The glass (resident-exit) and
        // the tombstone say the death for every reader either way.
        const actor = killed === 'stopped' && !quotes ? (held.stoppedBy ?? null) : null;
        if (actor === null) {
            // THE DEATH REACHES ITS STANDER even when it quotes: the
            // verdict half — who died, the exit, the hint — is the
            // machine's own word and rides undressed to the stander
            // like every machine letter (SIGCHLD); the QUOTED tail is
            // the resident's bytes and keeps the attention law — it
            // waits in the spool for ears that dress. The observed
            // blindness this split ends: a service crashed at its
            // stand, the only letter carried stderr, nobody wore the
            // name — the evidence spooled to nobody while the stander
            // probed a dead socket for bursts. Dressed ears keep
            // today's single whole letter.
            const stander = held.by ?? null;
            if (quotes && this.#deps.ears(name).length === 0 && stander !== null && this.#deps.alive(stander) !== null) {
                // the stopper's OWN stop needs no pointer letter either
                // (the restore-silence law): its door answer already
                // said the whole verdict — only the quoted tail spools;
                // a death the stander did NOT order still letters it.
                if (!(killed === 'stopped' && held.stoppedBy === stander)) {
                    this.#say(
                        name,
                        { via: 'machine', from: name },
                        `[${who} exited (${code !== null ? `exit ${code}` : (killed ?? 'fault')})${hint} — its last stderr is the resident's own bytes and waits in the spool for dressed ears${cure(this.#deps, ` (wear "${name}/*" — a kit line — and it lands)`)}]`,
                        stander,
                    );
                }
                this.#spool(name, attrs, letter);
            } else {
                this.#say(name, attrs, letter, stander);
            }
        } else {
            const ears = this.#deps.ears(name);
            const others = ears.filter((to: any) => to.id !== actor);
            for (const to of others) to.mailbox.put(sealLetter(attrs, letter));
            // nobody else wears: the stander's copy follows the same
            // law — a stander who IS the actor reads nothing twice; a
            // different stander still hears (its service was stopped
            // from outside its own hand)
            if (ears.length === 0 && held.by != null && held.by !== actor) this.#say(name, attrs, letter, held.by);
        }
        // the lease's wake (§17): this resident was its wearers' hold —
        // a parked listener whose service just left re-asks the gate
        this.#deps.nudge?.();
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
        // The stop RECALLS the machine's own unread letters about this
        // life from the stopper's mailbox: a bind or link verdict
        // sealed before the stop and read after it speaks for an ENDED
        // life as if it stood — the observed failure: "the site
        // answers 200" relayed about a service the same hand had just
        // stopped, the user handed a dead link. Only the machine's own
        // words go (via 'machine'); the resident's voice lines are the
        // world's bytes and stay. Nothing journaled is touched — an
        // unread letter never landed on M (core/port drop).
        if (by != null) {
            const stopper = this.#deps.alive(by);
            stopper?.mailbox?.drop?.(
                (item: any) => item !== null && typeof item === 'object' && item.letter === true && item.input?.via === 'machine' && item.input?.from === name,
            );
        }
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
            // like media a letter carries), and EVERY modality rides back as a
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
