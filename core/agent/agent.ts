import { Messages } from '../messages/index.ts';

// The agent: what runs on the machine.
//
// The word is the LLM canon's own — the industry calls exactly this
// configuration an agent: a model, a system prompt, its own
// conversation, its tools. The industry uses it loosely; this machine
// gives it a context-precise definition.
//
// One model, many possible agents — and what distinguishes them is not
// the model (the weights are one) but the context configuration:
// which text stands as its system prompt and what the context holds.
// An agent is exactly that configuration:
//
//   system      the name of the artifact that IS its system prompt —
//               pointer-sized, resolved through the registry
//   m           the messages context: this agent's messages, its life
//   compacting     the in-flight compaction, when one runs in the background —
//               a cut index, the departing prefix's episode number, a
//               ripeness flag: pointer-sized control plane
//
// Two tiers, no new mechanism: the TYPE of an agent is the artifact
// its system points at (one name in the registry, any number of lives
// under it); the AGENT is that type living — two agents under the same
// name differ only by their M, which is to say by their biographies.
//
// This configuration is the agent's CONTEXT in the exact classical
// sense — what a context switch would save and restore — and it
// coincides with what the LLM canon calls the context window: S, T and
// M serialized into one request. M alone is never "the
// context"; it is the messages.
//
// That artifact is the agent's ENTIRE system context: your text,
// nothing above it. The machine never describes itself to its
// agents — a machine does not tell its agents what it is. Its
// conventions surface only where they fire: tool descriptions in the
// descriptor table, the compaction projection at compaction time,
// a loaded body labeling itself in M.
//
// Spawn = construct: a fresh context, optionally seeded with an input
// message — the first thing its world says to it; for a spawned
// agent the caller IS world, hence the 'user' tag. At boot the
// machine starts exactly one agent — 'init'. compaction never constructs
// an agent: it swaps the context under the same life (a checkpoint, not a
// death) — the agent keeps its id, the system ref never moves.
export class Agent {
    system; // name of the artifact that is this agent's system prompt
    m; // the messages context
    compacting: any = null; // the in-flight background compaction: {episode, cut, prefix, ready, ...} — see machine/compacting.ts snapshot
    compactAsked = false; // a voluntary compaction, requested through the call door
    pinFlight: any = null; // the ONE pin search in flight (machine/pin.ts): a stalled embedder never stacks searches — turns go un-pinned instead
    crossing: any = null; // the compaction seam's pending notes, {notes: [{episode, kind: 'loss'|'empty', …}], dropped} or null (machine/compacting.ts swap arms; machine/pin.ts crossingNote rides and clears): what the machine must SAY about a crossing — seed-loss, an empty projection — in the machine's register, never in the seed's mouth. Crosses power-off on the PARK record, like `answered`.
    id = 0; // identity in the agent table, stable across compactions AND runs (an agent parks through power-off) — set at birth
    episode = 0; // the number this episode will occupy in memory — assigned at birth, advanced at snapshot
    mailbox: any = null; // the actor's inbox: a sinkless Port — set at birth
    driving: any = null; // the ONE driver loop of this life (machine.ts #start — idempotent by law)
    author: any = undefined; // the tool shape (a background spawn): the sibling awaiting this agent's first completed turn — a BIRTH fact, journaled on SPAWN and re-set at restore; undefined for a life the world births (it answers nobody)
    answered = false; // the tool shape's SIGCHLD: the first completed turn was delivered — crosses power-off on the PARK record, so a resurrected child never delivers twice
    detached = false; // the DECLARED standing life (spawn detach:true): a birth fact and a standing reason of its own — it parks between wakes and ends by kill alone (§17)
    exited = false; // the death mark (machine.kill): the driver reads it at every boundary and ends the loop — set once, never cleared (ids never reuse)
    control: AbortController | null = null; // the interrupt's handle, live for exactly one burst (the driver arms it; interrupt/kill pull it)
    resting = false; // the run-state truth: true only while the driver waits for mail at a rest (the park, the turn wall, a burst-fault — driver.ts sets it beside the event it says). agents() and the stream's subscribe marker sample it, so a window opening mid-turn knows work is in flight without waiting for a frame. False from birth: a newborn is about to run.

    // clock — the machine's trajectory counter, threaded into the
    // context so every message is born with its coordinate; onAppend —
    // the context's write tap (CANON §8), threaded the same way so
    // even a constructor-seeded input is seen.
    constructor(system: any, input: any = null, clock: any = null, onAppend: any = null, meter: any = undefined) {
        this.system = system;
        this.m = new Messages(clock, onAppend, meter);
        if (input !== null) this.m.append('user', input);
    }
}

// The agent table's wire descriptors live beside their carrier — the
// domain owns its operations' contract as data; the doors (machine/)
// hold the walls and the phrasing.

// The agent door — the actor canon: spawn a SIBLING under a bound
// system prompt. The caller keeps living; the newborn gets its own
// context, its own mailbox, its own life, and runs alongside — the
// model is conjured per burst, so agents never contend for
// it. The input rides in the call (the baton: the first thing
// its world says to it — for the spawned agent the caller IS world,
// hence the 'user' tag), and the world's focus moves to the newborn;
// the human moves it back through the window whenever they choose.
// Memory and the registry are machine-level, shared like a filesystem.
export const spawnTool = Object.freeze({
    name: 'spawn',
    description:
        'Spawn a new agent alongside this one: a fresh context whose entire system ' +
        'prompt is the body recorded under name, receiving input as its first message. ' +
        "It runs in the BACKGROUND — the world's focus never moves on a spawn — and " +
        'its first completed turn is mailed to you as its answer. By default it is a ' +
        'one-shot worker: answered and holding nothing, it leaves the table by itself. ' +
        'detach:true declares a standing life instead — parked between wakes until killed.',
    input_schema: {
        type: 'object',
        properties: {
            name: { type: 'string', description: "a recorded name whose body becomes the new agent's entire system prompt" },
            input: {
                type: 'string',
                description:
                    'the first input message the new agent receives — TEXT only: to hand it an image or other media, record(<name>, file: "/abs/path") first and say that NAME here (its lookup(<name>) shows the picture); a bare path hands bytes to its tools, never a picture to its eyes',
            },
            detach: {
                type: 'boolean',
                description:
                    'default false: the child answers and leaves by itself. true: a DETACHED life — it parks between wakes and stands until kill(<id>)',
            },
        },
        required: ['name', 'input'],
    },
});

// The kill door — spawn's inverse, the OS canon completed: what can be
// born can end. Naming your OWN agent id is exit (a finished tool-shape
// agent leaves the table on its own word); naming a sibling ends it —
// except the focused one: the foreground is the world's window, and
// only the world closes what it watches (§11: the focus pointer is
// held outside the model). Death is control-plane like retirement:
// the context's messages stay on the trajectory forever, its compacted
// episodes keep answering recall — the id just never runs again.
export const killTool = Object.freeze({
    name: 'kill',
    description:
        'Kill an agent: it leaves the agent table and never runs again; your own ' +
        'number means exit, when your work is done and delivered. The focused agent ' +
        'and the last live agent refuse. Nothing is erased — its past stays in the ' +
        'trajectory and in memory.',
    input_schema: {
        type: 'object',
        properties: {
            agent: { type: 'integer', description: 'the agent to end, by its number; your own exits' },
        },
        required: ['agent'],
    },
});
