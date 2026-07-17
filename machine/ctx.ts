import type { AttachVerdict } from './residents.ts';
import type { Registry } from '../core/registry/index.ts';
import type { Memory } from '../core/memory/index.ts';
import type { Board } from '../core/board/index.ts';
import type { Agent } from '../core/agent/index.ts';
import type { Store } from '../core/store/index.ts';
import type { Model } from '../core/model/index.ts';
import type { Computer } from '../core/computer/index.ts';

// The machine's open form — the ONE seam its own organs share (driver,
// doors, mail, compacting, pin, views, restore): carriers and injected
// physics by reference, mutable pointers behind functions, identity
// mints as acts. Internal to this domain, never a public surface — the
// organs are the machine's own hands, and this is the machine speaking
// to them.
//
// TYPED AS CAPABILITY SLICES: each organ's functions take the slice
// naming exactly what that organ may touch, so "a door cannot move the
// focus past the journal" and "no organ but restore renumbers a counter"
// are properties of the TYPE — the construction available to this
// plane — not of every organ's good behavior. (The first form was one
// `any` bag handed to every organ whole; the restore-only `setFg` was
// the lone capability scoped by construction, and the comment beside it
// explained what the other forty fields could only ask for. The runtime
// object stays one — TS is structural, a superset satisfies every
// slice — but no organ can NAME what its slice omits.)

// The earned traits ride their own domains: the embedder's port lives
// in core/embed (crib + conformance + trigram reference), the meter's
// in core/meter beside its reference rod. Re-exported here so the
// organs and MachineDeps keep one import seam.
import type { Embedder } from '../core/embed/index.ts';
import type { Meter } from '../core/meter/index.ts';
export type { Embedder, Meter };

// The hardware not yet given a full port (CANON §9: adapters earn traits
// through a conformance suite; until then the shape is the honest usage).
export interface Scheduler {
    list(): any[];
    add(intent: { text: string; every?: string; at?: string; by: number; to?: number; spawn?: string }): Promise<string | null>;
    retire(id: string): Promise<unknown>; // the door ignores the value; the reference answers a boolean
}
// The mounted computer — the core port (exec/read/transport,
// core/computer) plus the SURFACE the adapters advertise and the views
// and doors read: fuses, shape, the keyring's names, the public doors.
// Provisional like its siblings: the port earns its trait through the
// conformance suite; the surface below is the honest usage.
export interface MountedComputer extends Computer {
    timeout?: number; // the operator's time fuse (CALL_TIMEOUT)
    timeoutMax?: number; // the ceiling one call may ask up to
    output?: number; // the output budget, tokens (CALL_OUTPUT)
    shape?: string; // the adapter's own physics, said on /machine
    keyring?: readonly string[]; // provisioned secret NAMES — values never cross
    mounts?: string; // the absolute mount plane, when the adapter holds one
    cas?: string; // the content plane's computer-side spelling, when the adapter projects one
    ingress?: Array<{ port: number; url: string | null }>; // the public doors
    assigns?: { port?: string; url?: string }; // the env names a door lease rides
    close?(): Promise<unknown> | void; // power the executor down (the session's close sweeps it)
}

// The full form — what the machine assembles. Organs never take this
// directly (the driver alone composes everything, being the loop that
// hands the others their turns).
export interface MachineCtx {
    // the carriers, by reference
    registry: Registry;
    memory: Memory;
    agents: Map<number, Agent>;
    board: Board;
    residents: Map<string, any>; // the residents table (machine/residents.ts) — read here, written only by its organ
    realisations: Map<string, { seed: string; n: number }>; // derivation key -> {seed, episode} (CANON §4; n lets a retraction reach the row, §10)
    adoptions: Map<string, { seed: string; n: number }>; // span content key -> {seed, episode} (the adopt index)
    carriers: Map<number, any>; // seq -> message, for bound coordinates (§8 total at the read side)
    // the injected physics
    model: Model | undefined;
    embedder: Embedder | null;
    meter: Meter;
    store: Store | undefined;
    computer: MountedComputer | undefined; // the second executor
    scheduler: Scheduler | null;
    policy: Record<string, any>;
    on: (event: string, data?: any) => void;
    // ONE repair pass in flight per machine — the memoized promise
    // (compacting.ts repair); mutable by that organ alone in practice,
    // carried here because pin and recall join the same flight.
    repairing: Promise<void> | null;
    // the machine's own time and identity mints — acts, never counters
    tick: () => number;
    fg: () => number | undefined;
    down: () => boolean;
    nextEpisode: () => number;
    // the archive tap and the name plane's one-act writes
    journal: (record: any) => void;
    bind: (name: string, at: any, carrier?: any) => any;
    unbind: (name: string) => any;
    // resolution
    resolve: (binding: any) => string | null;
    read: (name: string, version?: number | null) => string | null;
    system: (agent: Agent) => any[];
    // the agent table's acts
    // the DOOR's view of a birth: every spawned child is the tool
    // shape (it answers `by` and reaps itself unless held); `detach`
    // declares it standing. The world's own births (cold boot, an
    // operator task) ride Machine.spawn, not this.
    birth: (system: string, input: any, by?: number, detach?: boolean) => Agent;
    focus: (id: number) => boolean;
    kill: (id: number, by: number) => boolean;
    start: (agent: Agent) => Promise<void>;
    drivers: Set<Promise<void>>;
    emit: (token: string) => void;
    standing: (id: number) => boolean;
    // the residents' acts (delegated to machine/residents.ts)
    // attach answers a VERDICT, never a bare boolean: a failure names
    // its cause and carries the death's stderr tail as evidence — the
    // door phrases each apart (machine/residents.ts AttachVerdict).
    attach: (name: string, spec: any, by: number, opts?: { journal?: boolean }) => Promise<AttachVerdict>;
    stopResident: (name: string, by?: number | null, cause?: string) => boolean; // by — the stopping agent, stamped onto the tombstone (§8); cause — the death letter's word ('stopped' unless a hand says otherwise)
    // the demand reconciler (machine/reconcile.ts): the boundaries —
    // boot, spawn, kill/exit, and every registry act that can move a
    // kit — call here; touched names the record the act just wrote,
    // so a repaired server body retries its stand right there
    reconcile: (touched?: string | null) => Promise<{ rose: string[]; fell: string[] }>;
    writeResident: (name: string, text: string) => 'ok' | 'missing' | 'framed' | 'mute'; // one raw line onto a standing SERVICE's stdin — the duplex's inbound half (machine/residents.ts write); the verdict names the refusal, the door phrases it
    callBridge: (name: string, input: any) => Promise<any | null>;
    bridge: (name: string) => any | null;
    bridges: () => any[];
    installed: () => any[];
    ears: (name: string) => any[]; // the resident's listeners — every live agent whose kit wears it (the ears follow the kit, machine/names.ts)
}

// The doors — the model's operations. No drivers set, no TX pipe, no
// reaping gate, no identity counters, and NO raw carrier table: a door
// writes the name plane only through the one-act bind/unbind.
export type DoorCtx = Pick<
    MachineCtx,
    | 'registry'
    | 'memory'
    | 'agents'
    | 'board'
    | 'residents'
    | 'model'
    | 'embedder'
    | 'meter'
    | 'store'
    | 'computer'
    | 'scheduler'
    | 'policy'
    | 'on'
    | 'repairing'
    | 'realisations' // the /machine view reads the count; recall's retract drops a dead episode's rows (§10)
    | 'adoptions' // retract's second sweep target — the adopt index dies with the episode too
    | 'fg'
    | 'down'
    | 'journal'
    | 'bind'
    | 'unbind'
    | 'resolve'
    | 'read'
    | 'birth'
    | 'focus'
    | 'kill'
    | 'start'
    | 'attach'
    | 'stopResident'
    | 'reconcile'
    | 'writeResident'
    | 'callBridge'
    | 'bridge'
    | 'bridges'
    | 'installed'
    | 'ears'
>;

// The compaction transport: episode mints, the derivation tables, the
// projection's hardware — and nothing of the agent table's acts.
export type CompactCtx = Pick<
    MachineCtx,
    | 'registry'
    | 'memory'
    | 'model'
    | 'embedder'
    | 'meter'
    | 'store'
    | 'policy'
    | 'on'
    | 'repairing'
    | 'down'
    | 'nextEpisode'
    | 'journal'
    | 'resolve'
    | 'system'
    | 'realisations'
    | 'adoptions'
>;

// The reflex riders (pin, sentry) read memory and speak on the glass;
// through repair they may also pay an addressing debt — nothing else.
export type PinCtx = Pick<MachineCtx, 'embedder' | 'memory' | 'meter' | 'on' | 'journal' | 'down' | 'repairing'>;

// The machine views — read-only listings over the carriers and the
// mounted hardware. resolve is the one reach-through (the kind column
// reads content), and nothing here can write.
export type ViewCtx = Pick<
    MachineCtx,
    'registry' | 'memory' | 'agents' | 'board' | 'residents' | 'fg' | 'resolve' | 'bridges' | 'scheduler' | 'model' | 'embedder' | 'meter' | 'computer' | 'policy' | 'realisations' | 'ears'
>;

// Mail delivery: the glass, the blob plane.
export type MailCtx = Pick<MachineCtx, 'on' | 'store'>;

// The shipped harness's loop — the seam contract it is held to (docs/
// RESIDENT.md §C). NAMED as the union of the organ slices the loop
// composes (it dispatches the doors, lands the mail, arms the
// compaction, runs the reflex riders) plus the loop's own reach — never
// the full form: what the union omits (the raw carrier table) the loop
// cannot touch by construction. Everything here must stay expressible
// over the two seams, and the slice only SHRINKS as door dispatch moves
// behind the mind socket (RESIDENT §D) and the loop extrudes onto the
// resident's land (RESIDENT §E).
export type DriverCtx = DoorCtx & CompactCtx & PinCtx & MailCtx & Pick<MachineCtx, 'tick' | 'standing' | 'emit' | 'drivers'>;

// The resurrection — the ONE organ that renumbers: the counters resume
// past everything archived, the focus moves without journaling (a
// replayed FOCUS is already on the journal), the write tap arms after
// the replayed history. These capabilities exist only in the ctx the
// replay sees — a live organ cannot reach them (the setFg precedent,
// now the whole family's law).
export type RestoreCtx = MachineCtx & {
    setFg: (id: number) => void;
    bumpSeq: (seq: any) => void;
    bumpEpisodes: (n: number) => void;
    bumpIds: (id: number) => void;
    wal: (id: number) => (role: any, content: any, seq: any, meta?: any) => void;
    // the content carrier's refill — a replayed content-plane TEXT bind
    // (an acquired record) holds its body in RAM again, exactly as a
    // live bind held it (ctx.bind), so resolve stays one synchronous
    // lookup after a resurrection too
    holdBlobText: (ref: string, text: string) => void;
};
