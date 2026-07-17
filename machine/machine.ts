import { BOOT } from './boot.ts';
import { knob } from './policy.ts';
import { restore } from './restore.ts';
import { reconcile } from './reconcile.ts';
import { Residents } from './residents.ts';
import { start } from './driver.ts';
import { socketTurn } from './turn.ts';
import { landLetter } from './mail.ts';
import { wearsServer, voiceTrigger } from './names.ts';
import type { MachineCtx, MountedComputer, Embedder, Meter, Scheduler } from './ctx.ts';
import type { ConnectMcp } from '../core/mcp/index.ts';
import { Memory } from '../core/memory/index.ts';
import { Port } from '../core/port/index.ts';
import { Agent } from '../core/agent/index.ts';
import { Registry, bindBody, isCode, afterHead } from '../core/registry/index.ts';
import { Board } from '../core/board/index.ts';
import { charsMeter } from '../core/meter/index.ts';
import { volumeEntry } from '../core/computer/index.ts';
import { MESSAGE, BIND, SPAWN, EXIT, FOCUS, PARK } from '../core/store/index.ts';
import { dehydrate, textPlane } from '../core/blob/index.ts';
import type { Store } from '../core/store/index.ts';
import type { Model } from '../core/model/index.ts';
import type { Clock } from '../core/clock/index.ts';
import type { Lanes } from '../core/lane/index.ts';

// The machine's open form — the injected physics of the composition
// root (CANON §9). Ports typed precisely; the organs not yet given a
// full port ride the provisional shapes (ctx.ts) — the honest usage,
// open-tailed until a conformance suite earns the trait.
export interface MachineDeps {
    init?: string | undefined;                      // the boot agent's whole system prompt
    boot?: Map<string, string> | Record<string, string> | undefined; // the boot volume — name -> record body; default: the shipped boot/ folder
    sink?: ((text: string) => void) | undefined;    // the world's TX pipe
    policy?: Record<string, any> | undefined;       // compaction thresholds and budgets
    on?: ((event: string, data?: any) => void) | undefined; // the glass — the event sink
    store?: Store | undefined;                      // an archive adapter, or absent (volatile)
    computer?: MountedComputer | undefined;         // the second executor, or absent
    mcp?: ConnectMcp | null | undefined;            // the MCP client connector (adapters/mcp-sdk), or absent: residents refuse honestly
    model?: Model | undefined;                      // the model — rented hardware, conjured per burst (core/model/port.ts: the machine is the processor, the model is its one hired act)
    embedder?: Embedder | null | undefined;         // addressing, or absent (pins nothing)
    meter?: Meter | undefined;                      // the measuring rod (tokens)
    scheduler?: Scheduler | null | undefined;       // the clock door
    clock?: Clock | undefined;                      // the world's clock — stamps the WAL
    lanes?: Lanes | null | undefined;               // the foreign-plane ledger (core/lane), shared with the harness socket — a standing body's voice reads as a chat on its own plane; absent: mail-only
}

// The machine, assembled — floors 1+2+3+4+5 around the burst. The
// organs live beside this file, each its own seam: the burst
// (burst.ts), the actor loop (driver.ts), the operation set and its
// doors (doors.ts), mail delivery (mail.ts — crossing.ts holds the
// vocabulary), the residents (residents.ts), the compaction
// transport (compacting.ts — compact.ts holds the skill and the cut), the
// pin reflex (pin.ts), the machine views (views.ts), the resurrection
// (restore.ts), the boot volume (boot.ts). This class is what holds
// them together: the carriers, the agent table, the power boundary —
// and the ctx below, the one seam its own organs share.
//
// Floor 5 is the agent table — the actor form of multitasking. Classical
// multitasking rationed one scarce processor with a preemptive
// scheduler; here the model is conjured per burst, so that whole
// apparatus (time slices, priorities, ready queues) answers a scarcity
// that does not exist and is deliberately not built. What IS scarce is
// the world — one human, one port — so the piece that survives from the
// classical canon is job control: a focus pointer decides whose mailbox
// the world's lines land in and whose tokens stream out. Everything
// else is the actor model: each agent has a private context (M), an
// inbox (mailbox), and a life of its own; agents run their bursts
// concurrently and never share mutable state — memory and the registry,
// the only shared things, are append-only logs plus derived pointers.
// A context switch costs nothing, by the ratchet: a parked agent is
// data at rest — nothing to save, nothing to restore, its cache prefix
// intact. Background output needs no buffer: the context IS the
// buffer, readable at any time because the past cannot change. Death
// exists, and it is EXPLICIT — never garbage collection: a life ends
// only by its own word (the kill door on its own id, or the tool
// shape's auto-exit after its answer is delivered), by a sibling's
// kill, or by the world's (see kill()); everything else parks —
// parked agents are free, and shutdown parks every live agent THROUGH
// the power boundary (see #park): the next run's restore() wakes them
// where they fell asleep, and skips the exited forever (EXIT on the
// journal — a death survives power-off like every other fact).
//
// Each driver cycle is one instruction (a burst); at the boundary the
// machine samples that agent's lines — stop_reason, the calls, the
// mailbox flag, the fullness observable — and performs every transport
// by its own act. There is exactly one machine; runners are windows
// onto it: they wire the world to the port and render events.
// Everything a model reads (tool_results, M) is authored here;
// everything a human reads is authored by the window from the event
// stream. Every event carries the id of the agent it happened to.
//
// Events, in cycle order: instr, retry (a wire fault re-issuing the
// burst — seam #4), boundary, cut, preempted, sentry (the incoming
// line smells like a credential — the rider told the model not to
// multiply it), recall, embed-down (the
// embedder unreachable — search refused or addresses lost; at op
// 'commit' and 'repair' it counts the loss: lost of), readdress (the
// repair pass paid an addressing debt — an unaddressed episode became
// searchable again), bind / bind-cut / bind-refused, load / unbound /
// dangling, call / call-refused (the second executor: a #! body ran,
// or the door named why not), spawn / focus, compact (the snapshot: a prefix departs, its
// projection launches in the background), seed (the projection's token
// stream, background), addressing, stall (direct reclaim: the context
// hit the window before the seed ripened), begin (the swap: the fresh
// context takes over), park (the wall's park says its name: turns —
// the turn budget spent), closed, mail,
// door-fault (a transport
// threw; the fault landed as the tool_result, the agent lives),
// burst-fault (the model refused a request past the adapter's
// retries — the driver waits for new mail, the machine lives),
// compact-fault (a projection burst failed; nothing was evicted, the
// compaction re-arms at the next boundary), boot-fallback (a mounted
// boot volume omitted a load-bearing text; the shipped one stands in —
// §5 at the §13 boundary) — plus the
// archive's four: restore (the journal replayed at boot), wake (a
// parked agent resurrected from its PARK record), flush (a live
// context parks to the archive at shutdown) and store-down (a journal
// append faulted; the run continues, durability of that record is
// lost).
//
// Data plane (append-only, frozen): every agent's M, the memory
// episodes, the binding log. Control plane (pointer-sized, mutable):
// the agent table's pointers (system refs, episode numbers, the
// in-flight compaction state — a cut index and a ripeness flag), the focus,
// the counters, the registry's current table (derived). The port's RX
// buffer and the mailboxes' queues are the writers' territory, not
// machine state.
export class Machine {
    registry = new Registry();
    memory = new Memory();
    port;
    agents = new Map(); // id -> Agent: the agent table, the fifth carrier of state
    fg: any; // the focus — whose mailbox the world's lines land in, whose tokens stream out
    #boot: Map<string, string>;
    #policy;
    #on;
    #ids = 0; // agent identities, in birth order
    #episodes = 0; // episode numbers, assigned at birth — write intent, not commit time
    #seq = 0; // the trajectory counter: one coordinate per message, machine-wide
    #tick = () => ++this.#seq; // the machine's OWN time — the next trajectory coordinate, threaded into every context at birth
    #clock; // the WORLD's time — the clock port (core/clock), injected; stamps everything that lands on a log
    #drivers = new Set<Promise<void>>();
    #down = false;
    #off; // resolves when the machine shuts down — releases the pump
    #ring: any;

    #store; // the archive door, or undefined: a storeless machine is volatile
    #computer; // the second executor, or undefined: without it call answers honestly, everything else works
    // The CONTENT CARRIER — the carrier table's law on the blob plane:
    // every content-plane TEXT binding (an acquired record file) holds
    // its body here from the moment of the bind (live: ctx.bind's
    // carrier; replayed: restore refills from the store), so #resolve
    // stays one synchronous lookup on the hot paths (the wire assembly,
    // S at every boundary) while the bytes' one durable home stays the
    // blob plane. ref -> utf8 body.
    #blobTexts = new Map<string, string>();
    #mcp: any = null; // the injected MCP client connector (adapters/mcp-sdk), or null: residents refuse honestly (remote AND stdio)
    #scheduler: any = null; // the clock door, or null: injected like every capability — absent refuses honestly
    // The board (pipe 2): agent id -> standing interests (core/board).
    // Vectors live in the embedder's space of THEIR day (A1): a
    // foreign-space vector is dropped to null at restore and
    // re-embedded on first use.
    #board = new Board();
    #demand = new Set<string>(); // the reconciler's prior demand — names live kits wore at the last boundary (machine/reconcile.ts diff rule)
    #reconciling: Promise<void> = Promise.resolve(); // the reconciler's serial chain — one pass at a time, each reading fresh demand
    // The residents — the connect door's carrier, an organ of its own
    // (machine/residents.ts): the standing table, the bridges, the
    // attach/close wires, the flood wall. The machine holds only the
    // reference and the injected physics it hands over.
    #residents;
    #model;
    #embedder;
    #meter;
    // The one replay, memoized: every identity-minting door awaits the
    // same promise, so "restore before anything numbers itself" is not
    // a caller's duty — it is the only order the code can express.
    #booted: any = null;
    // The realisation map (CANON §4, the spreadsheet property in lite
    // form): derivation key -> { seed, n }, rebuilt from EPISODE cursors
    // at restore. A compaction whose declared key was already paid replays
    // its seed without a burst; the episode number rides the row so a
    // retraction reaches it (§10 — a retracted episode's seed never
    // adopts at cost zero; machine/door-recall.ts). Narrow today (a span
    // rarely recompacts); load-bearing the day seeds re-condense.
    #realisations = new Map();
    // The adopt index: the same CONTENT at different coordinates — a
    // scheduled task re-living yesterday's stretch, a re-run script —
    // adopts the prior seed at cost zero. Keyed by the span's
    // normalized text digest under (skill, model); conservative by
    // construction: only byte-derived equality adopts, judged
    // equivalence stays evidence (core/lineage), never a grant here.
    #adoptions = new Map();
    // The carrier table — §8 made total at the READ side BY CONSTRUCTION:
    // seq -> message for every bound trajectory coordinate, written at the
    // bind itself (ctx.bind — one act: the pointer, the journal row, the
    // carrier) and at replay (restore fills it from the journal's own
    // MESSAGE rows). Resolution is ONE lookup: no scan over live windows,
    // no fallback chain through memory, no sweep at an agent's death and
    // none at boot — a bound body is reachable from the moment its name
    // is, wherever the compaction's cuts later move the message, because
    // the table holds the message object itself (messages are immutable —
    // the ratchet — so a held reference can never go stale). "The body
    // was lost with its carrier" is said only of a WAL that truly lost
    // the bytes.
    #carriers = new Map();
    // The machine's open form — the ONE seam its own organs share
    // (driver, doors, mail, compacting, pin, views, restore): carriers
    // and injected physics by reference, mutable pointers behind
    // functions, identity mints as acts. Internal to this domain, never
    // a public surface — the organs are the machine's own hands, and
    // this is the machine speaking to them. Each organ takes its own
    // capability SLICE of this form (ctx.ts) — the runtime object is
    // one, but no organ can name what its slice omits.
    #ctx: MachineCtx;

    // boot — the boot volume (name -> record body), the shipped boot/
    // folder unless the root mounts another; init — the boot agent's
    // entire system prompt, an override on top; sink — the world's
    // TX pipe (the focused agent's tokens stream here); policy — the
    // compaction thresholds and budgets; on(event, data) — the glass;
    // store — an archive adapter (append + replay; see core/store.ts);
    // computer — a computer adapter (exec; see adapters/computer.ts) —
    // mounting one is the operator's explicit act, never a default;
    // clock — the world's clock (core/clock/port.ts): stamps the WAL.
    constructor({ init, boot, sink, policy, on, store, computer, mcp, model, embedder, meter, scheduler, clock, lanes }: MachineDeps = {}) {
        // The MODEL and the EMBEDDER are injected hardware (CANON
        // §9: ports are traits, the composition root binds) — the
        // machine never imports a vendor. model: { id, budget,
        // complete }; embedder: { id, embed, embedAll } or absent (an
        // embedderless machine addresses nothing and pins nothing —
        // honestly, per event, never fatally). embedAll settles per
        // item and never throws: a vector where the server answered,
        // null where it did not (adapters/embed-http is the reference).
        this.#model = model;
        this.#embedder = embedder ?? null;
        this.#meter = meter ?? charsMeter; // the rod — production mounts the real one (adapters/meter-tiktoken)
        // The world's clock (core/clock/port.ts) — composition roots
        // mount adapters/clock-system; the fallback is the host's own
        // (this plane may touch it; a pure default would lie about time).
        this.#clock = clock ?? { id: 'ambient', now: () => Date.now() };
        // The machine's own texts — the episode-0 referents, read from
        // the boot volume (machine/boot.ts: the shipped boot/ folder,
        // or the volume the composition root mounts), never from code.
        // init and compact are load-bearing — the boot agent wakes
        // under one, the compaction runs the other — so a mounted
        // volume that omits either falls back to the shipped text;
        // `init` stays the targeted override on top of any volume.
        // Every name binds before the trajectory (seq null): a boot
        // text in /registry, re-recordable at runtime like any name.
        this.#on = on ?? (() => {});
        const volume = boot === undefined ? BOOT : boot instanceof Map ? boot : new Map(Object.entries(boot));
        this.#boot = new Map();
        this.#boot.set('init', init ?? volume.get('init') ?? BOOT.get('init')!);
        this.#boot.set('compact', volume.get('compact') ?? BOOT.get('compact')!);
        // The fallback is LOUD (§5 at the §13 boundary): a mounted volume
        // that omits a load-bearing text boots the shipped one — named on
        // the glass, or a curator whose volume lost its init would never
        // learn whose words the machine woke under. The `init` override
        // is a deliberate act, not a fallback, and stays silent.
        if (boot !== undefined) {
            for (const name of ['init', 'compact'] as const) {
                if (!volume.has(name) && !(name === 'init' && init !== undefined)) this.#on('boot-fallback', { name });
            }
        }
        for (const [name, body] of volume) if (!this.#boot.has(name)) this.#boot.set(name, body);
        for (const name of this.#boot.keys()) this.registry.bind(name);
        this.port = new Port(sink);
        this.#policy = policy ?? {};
        this.#store = store;
        this.#computer = computer;
        this.#mcp = mcp ?? null;
        this.#scheduler = scheduler ?? null;
        this.#off = new Promise(resolve => (this.#ring = resolve));
        // The resident organ, handed its physics by name (machine/residents.ts).
        // The EARS resolve PER NOTIFICATION, never frozen at attach: they
        // follow the KIT (machine/names.ts wearsServer) — every live agent
        // whose prompt's head wears the resident hears it. Who stood it is
        // journal provenance, never a routing input; there is no fallback
        // box — external bytes never land on a context that did not dress
        // for them.
        this.#residents = new Residents({
            mcp: this.#mcp,
            clock: this.#clock,
            policy: this.#policy,
            on: this.#on,
            journal: (record: any) => this.#journal(record),
            store: this.#store,
            computer: this.#computer,
            lookup: (name: any) => this.registry.lookup(name),
            resolve: (binding: any) => this.#resolve(binding),
            installed: () => this.#installed(),
            ears: (name: any) => this.#ears(name),
            // the ear's declared wake filter (§17, names.ts voiceTrigger)
            // — read live off the wearer's prompt head, per delivery
            trigger: (agent: any, name: any) => voiceTrigger(this.#kitCtx, agent, name),
            // the lease's wake (§17): a resident leaving the table
            // un-holds its wearers — the reaping gate re-asks
            nudge: () => this.#nudge(),
            // the STANDER's address for the machine's own letters (#say
            // — trust self routes by intent when no kit wears the name):
            // live mailboxes only, read off the table per letter
            alive: (id: any) => {
                const agent = this.agents.get(id);
                return agent !== undefined && !agent.mailbox.closed ? agent : null;
            },
            lanes: lanes ?? null,
        });
        this.#ctx = {
            registry: this.registry,
            memory: this.memory,
            agents: this.agents,
            board: this.#board,
            model: this.#model,
            embedder: this.#embedder,
            meter: this.#meter,
            store: this.#store,
            computer: this.#computer,
            scheduler: this.#scheduler,
            policy: this.#policy,
            on: this.#on,
            realisations: this.#realisations,
            adoptions: this.#adoptions,
            carriers: this.#carriers,
            // The bind, as ONE act — the pointer moves, the journal row
            // lands, the carrier is held, in this order, at one site: a
            // bind that cannot be half-performed keeps the acts from ever
            // drifting apart.
            bind: (name: any, at: any, carrier: any = null) => {
                const binding = this.registry.bind(name, at);
                this.#journal({
                    kind: BIND,
                    name: binding.name,
                    ...(binding.by ? { by: binding.by } : {}),
                    ...(binding.volume ? { volume: binding.volume } : {}),
                    ...(binding.blob ? { blob: binding.blob, media_type: binding.media_type } : { seq: binding.seq, ...(binding.use ? { use: binding.use } : {}) }),
                });
                if (binding.seq !== null && carrier !== null) this.#carriers.set(binding.seq, carrier);
                // a content-plane TEXT bind hands its body as the carrier —
                // the same one act holds it in the content carrier (the
                // blob plane keeps the durable copy; this keeps resolve RAM)
                if (binding.blob && typeof carrier === 'string') this.#blobTexts.set(binding.blob, carrier);
                // a bind may have rewritten a prompt's KIT — the ears can
                // change with it, so letters waiting in the undelivered
                // spool get their flush chance here (residents.ts)
                this.#residents.flush();
                return binding;
            },
            // The tombstone, the same one act (retire's half).
            unbind: (name: any) => {
                const binding = this.registry.unbind(name);
                if (binding !== null) this.#journal({ kind: BIND, name, tombstone: true });
                return binding;
            },
            // ONE repair pass in flight per machine — the memoized promise
            // (compacting.ts repair, the #booted precedent): every contact
            // joins the flight in progress; the write-back is idempotent
            // but not free — concurrent passes would embed the same gaps
            // twice, and a flag someone must clear is a discipline, not a
            // shape.
            repairing: null,
            tick: this.#tick,
            fg: () => this.fg,
            down: () => this.#down,
            nextEpisode: () => ++this.#episodes,
            journal: (record: any) => this.#journal(record),
            resolve: (binding: any) => this.#resolve(binding),
            read: (name: any, version: any) => this.read(name, version),
            system: (agent: any) => this.#system(agent),
            // the door births TOOL shapes only — background is not a
            // spawn concept: it is the internal fact separating the
            // world's own births (cold boot, an operator task — they
            // answer nobody and stand) from tool births (the door, a
            // cron fire — they answer their author and reap themselves)
            birth: (system: any, input: any, by?: any, detach?: any) => this.#birth(system, input, by, true, detach),
            focus: (id: any) => this.focus(id),
            kill: (id: any, by: any) => this.kill(id, by),
            start: (agent: any) => start(this.#ctx, agent),
            drivers: this.#drivers,
            emit: (token: any) => this.port.emit(token),
            standing: (id: any) => this.#standing(id),
            residents: this.#residents.standing,
            attach: (name: any, spec: any, by: any, opts: any) => this.#residents.attach(name, spec, by, opts),
            stopResident: (name: any, by: any = null, cause: any = 'stopped') => this.#residents.stop(name, cause, by),
            // the demand reconciler — #demand is the prior pass's set,
            // held across boundaries so only entering names stand and
            // only worn leavers stop (machine/reconcile.ts). SERIAL by
            // construction: boundaries fire concurrently (a spawn door
            // mid-attach while the newborn's driver reaps), and two
            // interleaved passes would each act on the other's stale
            // demand — the chain runs each pass alone, reading fresh.
            reconcile: (touched: any = null) => {
                const run = this.#reconciling.then(() => reconcile(this.#ctx, this.#demand, touched));
                this.#reconciling = run.then(
                    () => undefined,
                    () => undefined,
                );
                return run;
            },
            writeResident: (name: any, text: any) => this.#residents.write(name, text),
            callBridge: (name: any, input: any) => this.#residents.callBridge(name, input),
            bridge: (name: any) => this.#residents.bridge(name),
            bridges: () => this.#residents.bridges(),
            installed: () => this.#installed(),
            ears: (name: any) => this.#ears(name),
        };
        // No agent is born here: birth waits for run(), AFTER restore()
        // had its chance — segment numbers and trajectory coordinates
        // are drawn only once the past has been read, so nothing ever
        // needs renumbering.
    }

    // The resurrection — replay the archive into the run's carriers
    // (restore.ts). Idempotent BY CONSTRUCTION: every call joins the
    // one replay (calling it early is an optimization, never a duty —
    // run() and spawn() await it themselves before minting any
    // identity).
    restore() {
        // A restore may wake with an addressing debt (episodes committed
        // unaddressed, or degraded from a foreign embedder space); it is
        // NOT paid here — the boot proves nothing about the embedder.
        // The first proven contact pays it: a compaction's addressing, a pin,
        // a recall (compacting.ts repair).
        //
        // The extras below are CAPABILITIES only this call hands out
        // (ctx.ts RestoreCtx): setFg moves the focus without journaling (a
        // replayed FOCUS is already on the journal — every live move goes
        // through focus(), the one writer that journals), the bumps resume
        // the identity counters past everything archived, and wal arms the
        // write tap after the replayed history. The un-journaling writer
        // and the renumbering hands exist only in the ctx the replay
        // sees — a live organ cannot even name them.
        return (this.#booted ??= restore({
            ...this.#ctx,
            setFg: (id: any) => {
                this.fg = id;
            },
            bumpEpisodes: (n: any) => {
                this.#episodes = Math.max(this.#episodes, n);
            },
            bumpSeq: (seq: any) => {
                if (Number.isInteger(seq)) this.#seq = Math.max(this.#seq, seq);
            },
            bumpIds: (id: any) => {
                this.#ids = Math.max(this.#ids, id);
            },
            wal: (id: any) => this.#wal(id),
            holdBlobText: (ref: any, text: any) => {
                this.#blobTexts.set(ref, text);
            },
        }));
    }

    // Journal one record to the archive, on the machine's clock but off
    // its critical path: a faulted append is a degraded archive, not a
    // dead machine — the run's own carriers still hold everything.
    // Degradation is STATEFUL and loud: every miss says WHAT broke (the
    // error rides the event, not just the kind), and the first append
    // that lands again says so too (store-up).
    #storeDown = false;
    #journal(record: any) {
        this.#store?.append(record).then(
            () => {
                if (!this.#storeDown) return;
                this.#storeDown = false;
                this.#on('store-up', {});
            },
            (err: any) => {
                this.#storeDown = true;
                this.#on('store-down', { kind: record.kind, error: String(err?.message ?? err) });
            },
        );
    }

    // A birth: a fresh context configuration enters the table. The id
    // is the agent's identity for its whole life; the episode number is
    // the address its CURRENT life will occupy in memory — assigned now,
    // at write intent, exactly as log-structured stores do (and the only
    // way that works once lives interleave: at bind time nobody can know
    // the commit order).
    // `by`, `background` and `detach` are BIRTH facts and journal with
    // it (§10 growth): who spawned this life (0 = the world), whether
    // it wears the tool shape — the author awaiting its first answer —
    // and whether the spawner DECLARED it standing (§17: a detached
    // life parks between wakes and lives until killed). Journaled at
    // birth so the shape survives power-off: the resurrected child
    // still answers its author, still reaps — or still stands.
    #birth(system: any, input: any, by = 0, background = false, detach = false) {
        // The table wall (§11.1: a budget is a wall, and it must hold
        // when the model is adversarial): at most AGENTS live contexts —
        // past it, birth refuses EVERY hand (the model's spawn door, the
        // operator's task, the window) with the wall said in words; the
        // spawn door pre-phrases the same fact for the model. 0 disarms;
        // kill() is the way back under. The last-agent rule in kill() is
        // this wall's floor: the table never empties, and never floods.
        const cap = knob(this.#policy, 'AGENTS');
        if (cap > 0 && this.agents.size >= cap) {
            throw new Error(`the agent table is full: ${this.agents.size} live agents is the AGENTS wall — kill an idle sibling, or the operator raises AGENTS`);
        }
        const id = ++this.#ids;
        // Birth precedes the first word on the journal: SPAWN, then the
        // input rides the WAL like every message after it (CANON §8).
        const agent = new Agent(system, null, this.#tick, this.#wal(id), this.#meter);
        agent.id = id;
        agent.episode = ++this.#episodes;
        agent.mailbox = new Port(); // a sinkless Port: pure RX — the actor's inbox
        if (background) agent.author = by;
        if (detach) agent.detached = true;
        this.agents.set(agent.id, agent);
        this.#journal({ kind: SPAWN, agent: id, system, episode: agent.episode, by, ...(background ? { background: true } : {}), ...(detach ? { detach: true } : {}) });
        if (input !== null) agent.m.append('user', input);
        // a birth may add a WEARER — letters waiting in the undelivered
        // spool land on the newborn's kit (residents.ts flush)
        this.#residents.flush();
        return agent;
    }

    // The context's write tap (CANON §8): every message any context
    // accepts journals at its coordinate, before any policy sees it —
    // the trajectory is durable the moment it is lived. Without a
    // store #journal no-ops and the tap costs a closure call.
    // The message's META rides the record as named fields (§10 growth —
    // absence reads as the old meaning): `stop`, who ended an assistant
    // burst, so a mid-answer budget cut stays OWED across power-off;
    // `note`, a rebased seed's provenance, so no reader ever re-derives
    // "this is machine writing, not speech" from the prose; `model`,
    // WHICH model spoke the burst (§8/§15 — the prior plane's resolver
    // identity, unknowable downstream once the hardware is swapped);
    // `letter`, a world line's provenance (crossing.ts, the receive
    // canon), so a letter never reads as the operator's own line.
    #wal(id: any) {
        return (role: any, content: any, seq: any, meta: any = null) =>
            this.#journal({
                kind: MESSAGE,
                agent: id,
                seq,
                at: this.#clock.now(),
                role,
                content,
                ...(meta?.stop ? { stop: meta.stop } : {}),
                ...(meta?.note ? { note: meta.note } : {}),
                ...(meta?.model ? { model: meta.model } : {}),
                ...(meta?.letter ? { letter: meta.letter } : {}),
            });
    }

    // Glass: how many paid derivations this machine can replay.
    get realisations() {
        return this.#realisations.size;
    }

    // A name's body, read-only — the window's lookup: the same
    // resolution the model's door uses, exposed so operator planes (the
    // reviewer) can read what the registry names without touching M.
    read(name: any, version: any = null) {
        const binding = this.registry.lookup(name, version);
        return binding === null ? null : this.#resolve(binding);
    }

    // The standing public links, read-only — the window's doors seed
    // (machine/residents.ts doors()): which residents hold a public
    // door and the URL the machine composed. Reads never touch M.
    doors() {
        return this.#residents.doors();
    }

    // The standing residents, read-only — the operator plane's parking
    // question ("does anything stand that a park would take down?"),
    // answered from the one table. Reads never touch M.
    residents() {
        return [...this.#residents.standing.entries()].map(([name, held]: [string, any]) => ({
            name,
            wire: held.wire, // the voice wire's dialect — 'lines' (raw; stdin takes typed lines) | 'framed' (JSON-RPC)
            kind: held.wire === 'lines' ? 'service' : 'mcp', // the legacy spelling, derived from the wire — served until every reader moves to `wire`
            since: held.since ?? null,
        }));
    }

    // The stdin lane, offered to the wire (TRANSPORT §5): one raw line
    // typed into a standing SERVICE — the exact seam the connect door's
    // stdin operand crosses, so a human can speak to a guest worker
    // without a native agent relaying every line. The verdict is the
    // residents' own ('ok' | 'missing' | 'framed' | 'mute'); nothing is
    // machine-journaled beyond the resident's own lane — a typed line
    // is conversation, and a worker whose model calls ride the harness
    // socket surfaces it as witnessed trajectory when it speaks.
    write(name: any, text: string) {
        return this.#residents.write(name, text);
    }

    // THE SOCKET TURN (RESIDENT §D) — one computation of a native
    // agent, run for a cooperative harness that asked the mind socket:
    // the doors execute machine-side inside this call (machine/turn.ts)
    // and the harness body never carries a dispatch table. `input`,
    // when given, is the wake line — it lands on M first (the world's
    // clock stamped by the append tap), then the computation runs to
    // its rest and the final burst returns. Refused while the native
    // loop is mid-computation on the same context: two loops on one M
    // would burst everything twice (the driver's own idempotence law);
    // a parked agent is data at rest and the socket may compute it.
    async socketTurn(id: any, input: any, onToken?: (token: string) => void) {
        await this.restore();
        const agent = this.agents.get(id);
        if (agent === undefined || agent.exited) throw new Error(`socket turn: no live agent ${id}`);
        if (agent.driving != null && agent.resting !== true) {
            throw new Error(`socket turn: agent ${id} is mid-computation on the native loop — the socket computes only a resting context`);
        }
        if (input != null && input !== '') agent.m.append('user', input);
        return socketTurn(this.#ctx, agent, { ...(onToken !== undefined ? { onToken } : {}) });
    }

    // The focus — job control, not scheduling: it decides whose mailbox
    // the world's lines land in and whose tokens stream to the sink,
    // never who gets to run. Moving it is the window's (the human's)
    // act; the machine moves it itself only at spawn.
    // Spawn as the WINDOW's act — the operator (a task plane, a human)
    // births a sibling directly, the twin of the model's spawn door but
    // with two deliberate differences: 'init' resolves (the boot text
    // is a legitimate system for operator-driven work), and focus does
    // NOT move — the window decides what it watches; a task must not
    // steal the foreground. Async BY NECESSITY: it awaits the one
    // replay before minting an id — a spawn over an unread archive
    // would collide identities the past already owns; like run(), the
    // order is structural, never a caller's duty.
    // The birth SHAPE rides as opts (the spawn door's own operands):
    // `by` — the author on the SPAWN record (0, the world, unless a
    // scheduled intent carries its model author); `background` — the
    // tool shape: the child's first answer lands in its author's
    // mailbox and it reaps itself when it holds nothing (the cron-job
    // fire births exactly this shape).
    async spawn(system: any, input: any, { by = 0, background = false } = {}) {
        await this.restore();
        if (system !== 'init' && !this.registry.lookup(system)) return null;
        const spawned = this.#birth(system, input, by, background);
        this.fg ??= spawned.id; // a machine whose FIRST agent is a task watches it — nothing else exists
        this.#on('spawn', { agent: spawned.id, by, system, episode: spawned.episode });
        start(this.#ctx, spawned);
        return spawned.id;
    }

    focus(id: any) {
        if (!this.agents.has(id)) return false;
        const prior = this.fg;
        this.fg = id;
        this.#journal({ kind: FOCUS, agent: id }); // job control survives the power boundary
        this.#on('focus', { agent: id });
        if (prior !== id) this.#nudge(); // the focus that LEFT may have been an agent's last hold
        return true;
    }

    // THE LEASE'S WAKE (§17): standing reasons are leases the reaping
    // gate re-asks at a REST — but an agent parked with no coming mail
    // never rests again, so DROPPING a hold must nudge the held: a
    // focus that moved away, a killed child whose answer was owed, a
    // resident whose wearers held by wearing. The nudge is a wake with
    // no mail — the driver resamples, the gate answers, the agent
    // leaves or parks again (the observed live shape this ends: the
    // world's curiosity click pinned a finished worker on the table,
    // and the desk later hand-killed it with an invented story).
    // Swept over answered background lives alone — the only class the
    // gate can release.
    #nudge() {
        for (const agent of this.agents.values()) {
            if (agent.resting && agent.author !== undefined && agent.answered) agent.mailbox.nudge();
        }
    }

    // The interrupt — the window's brake pedal: cut the agent's
    // in-flight burst on the same line preemption uses (abort between
    // micro-ticks; the emitted prefix stays on the context, the burst
    // returns stop_reason 'preempted' and the loop parks as usual).
    // False when nothing is in flight — a tool already dispatched or a
    // parked agent has nothing to cut.
    interrupt(id = this.fg) {
        const agent = this.agents.get(id);
        if (!agent?.control) return false;
        agent.control.abort();
        return true;
    }

    // The death — birth's inverse, and ONE mechanism for every hand
    // that holds it: the agent's own (exit — the kill door on its own
    // id, or the tool shape's auto-exit), a sibling's (the kill door;
    // ITS walls — the focused agent, self vs sibling — live at the
    // dispatch, §11: the focus pointer is held outside the model), and
    // the world's (session.kill — a window's close button; the world
    // may close even what it watches, focus falls back). One wall lives
    // HERE because it holds against every caller: the last live agent
    // never dies — a machine keeps one context; emptying it is the
    // session's close, a different door. Death is control-plane: the
    // id leaves the table and never runs again (EXIT on the journal —
    // restore skips it forever), the mailbox closes so the driver ends,
    // an in-flight burst is cut; the trajectory it lived, its compacted
    // episodes and every binding into them stay exactly as they are.
    kill(id: any, by = 0) {
        const agent = this.agents.get(id);
        if (!agent) return false;
        if (this.agents.size === 1) return false; // the last context: machines are closed, never emptied
        // No carrier sweep here: a dying context may be the only VIEW that
        // held a bound body, but the carrier table has held the body itself
        // since the bind (ctx.bind), so a death moves nothing.
        agent.exited = true;
        this.agents.delete(id);
        this.#board.drop(id); // standing interests die with the life that held them
        agent.control?.abort(); // an in-flight burst is cut on the preemption line
        agent.mailbox.close(); // the driver wakes, finds the life over, and ends
        this.#journal({ kind: EXIT, agent: id, by });
        this.#on('exit', { agent: id, by, system: agent.system, size: agent.m.size });
        // The foreground never dangles: a dead focus falls back to the
        // oldest live agent (the shell reclaiming its terminal), and the
        // move is journaled like any other — job control has one writer.
        if (this.fg === id) this.focus(Math.min(...this.agents.keys()));
        this.#nudge(); // a killed child was somebody's hold (the owed answer) — the gate re-asks
        return true;
    }

    // S — resolve the agent's system ref to the context block the
    // burst rides under. A dangling ref (a resurrection whose bind's
    // episode never committed) or a missing one (a torn archive)
    // degrades to an empty S — the agent limps without its persona; a
    // lost address must not kill the machine.
    #system(agent: any) {
        const ref = this.registry.lookup(agent.system);
        const system = ref === null ? null : this.#resolve(ref);
        if (system === null) {
            this.#on('dangling', { agent: agent.id, binding: ref ?? { name: agent.system, version: 0, seq: null } });
            return [];
        }
        return [system];
    }

    // Dereference a binding — the registry holds pointers only, the log
    // holds the single copy of every body. A pointer is one trajectory
    // coordinate; the carrier holding it is ONE lookup: seq null -> the
    // boot texts, everything else -> the carrier table, which has held
    // the message since the bind (live: ctx.bind; replayed: restore).
    // Messages are immutable (the ratchet), so the held reference is the
    // message wherever it also lives — a live window, a committed
    // episode — and wherever the compaction's cuts later move it: no
    // scan, no fallback chain, no in-flight special case. Dangling is
    // reserved for what it names: a body the WAL itself no longer
    // carries.
    #resolve(binding: any) {
        // Content-plane bindings first (they carry seq null too): a
        // text/* blob is a registry TEXT — its body answers from the
        // content carrier (filled at the bind, refilled at restore;
        // missing = the archive lost the bytes, an honest dangling).
        // Media resolves to no text by construction — bytes are the
        // modality table's business, never a body.
        if (binding.blob) return textPlane(binding.media_type) ? (this.#blobTexts.get(binding.blob) ?? null) : null;
        if (binding.seq === null) return this.#boot.get(binding.name) ?? null;
        // The prior-version resolver — supplied to bindBody so an edit
        // carrier recomputes its merged body from the version it edited
        // (record ignores it). The version arithmetic lives HERE, with the
        // binding that knows it; the recompute lives once, in bindBody. The
        // chain bottoms out at the base record (v1 is never an edit), and
        // each step resolves through this same door.
        const prior = () => this.read(binding.name, binding.version - 1);
        const message = this.#carriers.get(binding.seq) ?? null;
        return message ? bindBody(message, binding.name, prior, binding.use ?? null) : null;
    }

    // Every carrier of STANDING interest an agent can hold, asked as ONE
    // question — "does agent N still hold anything of yours?". The reaping
    // gate below reads this: a BACKGROUND tool-shape child leaves the table
    // by its own act only when it owes nothing (an empty mailbox) AND holds
    // nothing standing. This is the ONE site that enumerates the standing
    // carriers, so a new one joins the fold and cannot be forgotten at the
    // gate — and each carrier answers from its OWN state, the single source
    // of truth, never a cache (a mirror flag someone must clear would
    // diverge; asking the carrier itself cannot).
    #standing(id: any) {
        const agent = this.agents.get(id);
        return (
            // The DECLARATION holds its life (§17): a detached spawn is
            // the author saying "this one stands" — a birth fact, so
            // the daemon whose only ears are posts and schedules needs
            // no kit line to survive its first answer; kill is its end.
            agent?.detached === true ||
            this.#board.held(id).length > 0 ||
            // The EARS keep their holder: an agent whose kit wears a
            // STANDING resident is that resident's listener — reaping it
            // would deafen the machine while the world still speaks. Worn
            // and standing, asked live from both sources of truth (the
            // prompt's head, the residents table); who called connect() is
            // provenance and holds nobody.
            (agent !== undefined && [...this.#residents.standing.keys()].some(name => wearsServer(this.#kitCtx, agent, name))) ||
            // The ADDRESSEE holds the intent, never a mere author (the
            // wake keeps its hearer — the ears precedent): reaping the
            // agent a wake is addressed to would fire it into a void.
            // `to` absent reads author (§10 growth).
            (typeof this.#scheduler?.list === 'function' && this.#scheduler.list().some((intent: any) => (intent.to ?? intent.by) === id)) ||
            // An OWED CHILD ANSWER keeps its addressee: a background
            // child's first answer is PROMISED into its author's
            // mailbox (the spawn door's SIGCHLD contract), so an author
            // that rests while a live child has not yet answered holds
            // ears open for that promise — reaping it would land the
            // answer on a corpse and drop it (the observed live
            // failure: a one-shot worker spawned an analyst, left at
            // its own rest, and the analyst's result died with it).
            // WAITING IS PARKING: this carrier is what lets a spawner
            // end its turn instead of buying idle bursts to wait —
            // the child's answer is the wake. The agents table is the
            // carrier's own state; a child that answered (even one
            // that stays for reasons of its own) holds nobody.
            [...this.agents.values()].some((child: any) => child.author === id && !child.answered && !child.exited && !child.mailbox.closed)
        );
    }

    // The ears of a resident — every live agent whose kit wears it
    // (machine/names.ts wearsServer): the resident organ delivers here,
    // the connect door answers with it, restore's did-not-rise letter
    // lands through it. One resolver, asked per delivery.
    get #kitCtx() {
        return { registry: this.registry, resolve: (binding: any) => this.#resolve(binding) };
    }

    #ears(name: any) {
        return [...this.agents.values()].filter((agent: any) => !agent.mailbox.closed && wearsServer(this.#kitCtx, agent, name));
    }

    // The standing mount, composed ONCE for every executor shape (a
    // call's volume, a resident's): every recorded code tool lands in
    // bin/ and rides the PATH — the registry IS the installed
    // software. One composition site keeps that sentence true by
    // construction.
    #installed() {
        const volume = [];
        for (const name of this.registry.names) {
            const tool = this.registry.lookup(name);
            if (!tool) continue;
            // resolve decides the kind: an acquired #! record (content
            // plane) rides bin/ exactly as a spoken one; media yields no
            // text and falls through
            const source = this.#resolve(tool);
            // bin/ holds programs: the body below the declaration head
            // (core/registry afterHead) — the head is the wire's business
            if (source !== null && isCode(source)) volume.push(volumeEntry.tool(name, afterHead(source)));
        }
        return volume;
    }

    // Shutdown: close every mailbox so parked drivers wake and end, and
    // release the pump. Idempotent; fired by the world closing or the
    // budget running out.
    #shutdown() {
        if (this.#down) return;
        this.#down = true;
        // Residents park through the power boundary exactly as agents do
        // (machine/residents.ts stopAll): the cause says all of it — the
        // close wire reads 'power-off' and reports nothing; a shutdown is
        // a park, not a death.
        this.#residents.stopAll('power-off');
        // The world's last lines land on the log even if never answered:
        // drain RX into the focused mailbox before the doors close — the
        // waking driver appends them to M, where they live forever.
        for (const line of this.port.take()) this.#hear(line);
        for (const agent of this.agents.values()) agent.mailbox.close();
        // The park's patience: a burst still on the wire may outlive
        // the shutdown by PARK_GRACE_MS at most — then its wire is cut
        // on the preemption line (mid-stream returns what flowed; the
        // driver finds its mailbox closed and ends). Without the
        // deadline a hung wire holds the park to the adapter's own
        // timeout, and a supervisor's kill lands mid-append — a crash
        // where a park was ordered. 0 disarms.
        const grace = knob(this.#policy, 'PARK_GRACE_MS');
        if (grace > 0) {
            setTimeout(() => {
                for (const agent of this.agents.values()) agent.control?.abort();
            }, grace).unref?.();
        }
        this.#ring();
    }

    // The pump: the world's lines land in the port on the world's own
    // clock; the machine moves each into the FOCUSED agent's mailbox —
    // one hop, still polling underneath, still one master per context.
    async #pump() {
        while (true) {
            await Promise.race([this.port.arrival(), this.#off]);
            if (this.#down) return;
            if (this.port.closed && this.port.count === 0) {
                this.#on('closed', {});
                this.#shutdown();
                return;
            }
            for (const line of this.port.take()) {
                this.#hear(line);
            }
        }
    }

    // The focused ear, guarded — fg may briefly name an agent already
    // gone (a kill racing the pump's tick): a world line then falls to
    // any live agent instead of crashing the pump; with none standing
    // it stays on the log alone (the exchange itself was journaled).
    //
    // Deliberately NO priority lane here: the world's line cannot starve
    // behind peer or resident mail, because the machine's own protections
    // compose — the driver DRAINS the whole mailbox at its wait point
    // (one batch, one burst answers all of it: a line is never queued
    // behind mail across bursts, only beside it within one), PREEMPT
    // cuts an in-flight burst the moment this mailbox grows, and the
    // rate walls (DAEMON_MAIL, MAILBOX_DEPTH) bound every other writer.
    // What remains uncuttable is a door already mid-dispatch — a
    // transport finishes its act. A priority lane would only reorder
    // lines WITHIN a batch, and order is meaning on this log (§8) — so
    // the mechanism is refused, not deferred.
    #hear(line: any) {
        const heard = this.agents.get(this.fg) ?? this.agents.values().next().value;
        heard?.mailbox.put(line);
    }

    // The power-off park — the machine's own hibernation, and the
    // literal form of "no agent ever exits": at shutdown every live
    // agent parks THROUGH the power boundary — its whole context, its
    // identity, its episode-in-progress, verbatim to the journal.
    // The loss window is a real crash, as it is for every store —
    // never a closed world. Deliberately NOT a memory commit: the
    // stretch is still being lived — it stays live-semantics
    // (invisible to recall, like any live context) and will commit to
    // memory at its own compaction in whatever run that happens, once and
    // never twice. An agent mid-compaction parks its WHOLE context (the
    // background swap is skipped past shutdown; the in-flight segment
    // number is burned unused — numbers are names, not density).
    // Journal appends are awaited — the runner may exit the process
    // right after run() returns.
    async #park() {
        for (const agent of this.agents.values()) {
            if (agent.m.read().length === 0) continue;
            this.#on('flush', { agent: agent.id, episode: agent.episode, size: agent.m.size });
            try {
                // Coordinates only (CANON §8): the messages rode the WAL
                // when they were lived — a park is the window's shape,
                // not another copy of its contents.
                // Job control has ONE writer: FOCUS records (every fg move
                // journals one; the cold default — first id — is restore's
                // own default too). The park writes no `focused` claim;
                // old archives that carry one are still read (restore).
                // `answered` crosses with the park (§10 growth): a tool-shape
                // child that already delivered its first answer must not
                // deliver it again in its next life (a crash without a park
                // may re-deliver once — said here, honest).
                // `crossing` crosses with the park too (§10 growth, the
                // `answered` precedent): notes the machine still owes the
                // model about a compaction — seed-loss, an empty
                // projection — must not die with the run; the resurrected
                // agent's first bare world line rides them as if the
                // power boundary never happened.
                await this.#store?.append({
                    kind: PARK,
                    agent: agent.id,
                    system: agent.system,
                    episode: agent.episode,
                    window: agent.m.seqs(),
                    ...(agent.answered ? { answered: true } : {}),
                    ...(agent.crossing ? { crossing: agent.crossing } : {}),
                });
            } catch {
                this.#on('store-down', { kind: PARK });
            }
        }
        // The shutdown's durability line: the WAL tap is fire-and-forget
        // (off the micro-tick path), so appends may still be in flight
        // here — the flush drains them before the process is free to
        // exit, shrinking the power-off loss window to a real crash.
        try {
            if (this.#store?.flush !== undefined) await this.#store.flush();
        } catch {
            this.#on('store-down', { kind: 'flush' });
        }
    }

    // The run. The archive replays first if no one has replayed it yet —
    // structurally, not as a caller's duty: a run over an unread archive
    // would restart every counter and COLLIDE fresh trajectory coordinates
    // with archived ones, corrupting the addressing forever; that class
    // is unwritable. Then: a cold boot births the one boot agent and
    // seeds it with the input; a resurrected machine births nothing —
    // the input is the world's first line to the focused agent, and
    // every woken agent owes exactly what its context says (a
    // quiescent one parks; one shut down mid-task answers its pending
    // input at once — see #drive). The drivers live until the world
    // closes or the time budget runs out. Parks every context to the
    // archive on the way out, fault or no fault. Returns the run's
    // stats.
    async run(input: any) {
        await this.restore(); // joins the one replay — already done is already free
        if (this.agents.size === 0) {
            this.fg = this.#birth('init', null).id; // cold boot: exactly one agent
            const boot = this.agents.get(this.fg);
            // The recovery note — the one message the machine ever
            // authors into a fresh context, and only over a non-empty
            // archive. A cold boot WITH history means the last run's
            // live conversation was not parked (a crash, or an archive
            // from before hibernation) — and a model that cannot see
            // the machine's state honestly denies any past. The note is
            // protocol data, machine-authored
            // and user-tagged like every transport answer: it states
            // what exists and which doors reach it — past tense, no
            // orders; whether to look is the model's business.
            if (this.memory.count > 0) {
                const names = this.registry.names.filter(name => this.registry.lookup(name).seq !== null);
                landLetter(
                    this.#ctx,
                    boot,
                    { via: 'machine' },
                    `this context is fresh, but the archive is not — ${this.memory.count} completed ` +
                        'episode(s) from earlier runs live in memory (the previous live conversation was not parked: ' +
                        'a crash, or an archive predating hibernation). recall(query) searches that past by meaning' +
                        (names.length > 0
                            ? `; the registry holds ${names.join(', ')} — lookup(name) fetches a body exactly`
                            : '') +
                        '.',
                );
            }
            // Input is usually a line, but the world may boot the
            // machine with blocks (the upload door): bytes dehydrate to
            // the blob plane exactly as mail does. A NULL input is the
            // inputless boot — the task plane's cold start: the boot
            // agent parks awaiting mail, siblings do the work.
            if (input != null) boot.m.append('user', await dehydrate(input, this.#store));
            start(this.#ctx, boot);
        } else {
            if (input != null) this.agents.get(this.fg).mailbox.put(input);
            for (const agent of this.agents.values()) start(this.#ctx, agent);
        }
        const pump = this.#pump();
        try {
            while (this.#drivers.size > 0) {
                await Promise.race(this.#drivers);
            }
        } catch (err: any) {
            this.#shutdown();
            await this.#park(); // a faulted machine still saves its state
            throw err;
        }
        this.#shutdown(); // all drivers done (budget path) — release the pump
        await pump;
        await this.#park();
        return {
            lives: this.#episodes,
            agents: this.agents.size,
            inMemory: this.memory.count,
            bindings: this.registry.count,
            size: this.agents.get(this.fg)?.m.size ?? 0,
        };
    }
}
