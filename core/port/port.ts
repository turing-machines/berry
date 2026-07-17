// Floor 3 — the port: the machine's boundary with the world, both ways.
//
// Floor 2 left the machine with a reachable past but no future: after the
// input message nothing new could ever arrive — the machine was deaf, and a
// run ended when its time budget ran out, not when its work did. The port
// resolves this. It has two directions, and their asymmetry is a direct
// consequence of the ratchet:
//
//   RX  the world writes on its own clock into the buffer below; the
//       machine samples it at burst boundaries and appends the mail by
//       its own act — delivery is polling underneath (docs/CONCEPT.md §6).
//       Writing into M mutates the machine, so it must be clocked by the
//       single master.
//   TX  the machine emits on ITS clock; the world reads on its own. No
//       buffer is needed on this side of the boundary — the world\'s pipe
//       is the TX buffer. Output is simply the world observing M
//       as it grows, and that is safe at ANY moment, even mid-burst,
//       because the past of M cannot change. The ratchet makes
//       reading free and writing clocked.
//
// The world is an author of the RX buffer and only of it. M keeps a
// single master. Draining RX erases no machine state: the buffer is the
// world\'s territory, and what is taken lands in M, where it lives
// forever.
//
// The machine\'s third stateful entity, and therefore its third class
// (one class per carrier of state) — the state is the RX side; TX is
// wiring, a pointer to the world\'s sink.
//
// The same class, constructed without a sink, serves as each agent\'s
// MAILBOX — the actor\'s inbox (floor 5): pure RX, written by the
// machine\'s pump (the world\'s lines, routed by focus) and one day by
// siblings, drained by the owning agent\'s driver at its own
// boundaries. One mechanism, two doors: the machine\'s port faces the
// world; a mailbox faces an agent.
export type Sink = (text: string) => void;

export class Port {
    // The queue carries whatever a writer lands: the world's bare lines
    // (strings), an upload's block array (a modality), and a letter
    // marker (the receive canon, machine/crossing.ts sealLetter) — the
    // one master reads them apart at the append boundary (#post).
    #queue: any[] = [];
    #closed = false;
    #wakes = new Set<() => void>();
    #sink?: Sink | undefined;

    constructor(sink?: Sink) {
        this.#sink = sink;
    }

    // TX: the machine\'s emission, streamed out as M grows.
    emit(text: string) {
        this.#sink!(text);
    }

    // RX: the world\'s write. Refused after close — a closed world stays
    // closed.
    put(text: any) {
        if (this.#closed) return false;
        this.#queue.push(text);
        this.#ring();
        return true;
    }

    close() {
        this.#closed = true;
        this.#ring();
    }

    #ring() {
        for (const wake of this.#wakes) wake();
        this.#wakes.clear();
    }

    // RX transport read: drain everything that has arrived.
    take() {
        const mail = this.#queue;
        this.#queue = [];
        return mail;
    }

    get count() {
        return this.#queue.length;
    }

    // RX peek, draining nothing: the buffer is the world's territory,
    // and looking at it is free the way TX is — nothing machine-side
    // moves. The scheduler's coalescing reads through this: a standing
    // intent never stacks a second wake behind an unread one.
    holds(predicate: (text: string) => boolean) {
        return this.#queue.some(predicate);
    }

    // RX recall — an author unwriting its OWN pending words: an item
    // still in the buffer never landed on M (delivery is the append),
    // so dropping it erases no machine state and touches no journal.
    // The lawful use is a sender recalling letters its own later act
    // obsoleted (a stop recalling the ended life's verdicts); the
    // predicate decides, the caller answers for it.
    drop(predicate: (item: any) => boolean) {
        const before = this.#queue.length;
        this.#queue = this.#queue.filter(item => !predicate(item));
        return before - this.#queue.length;
    }

    get closed() {
        return this.#closed;
    }

    // Park until something arrives or the world closes — the wake line of
    // the idle loop. Resolves immediately if there is already mail.
    arrival() {
        if (this.#queue.length > 0 || this.#closed) return Promise.resolve();
        if (this.#nudged) {
            this.#nudged = false;
            return Promise.resolve();
        }
        return new Promise<void>(resolve => this.#wakes.add(resolve));
    }

    // The lease's wake (§17, machine/driver): resolve a parked arrival
    // with NOTHING enqueued — the owner resamples its world and
    // decides for itself. The queue is untouched, so every contract
    // above holds; a spurious nudge costs one empty loop. A nudge
    // REMEMBERS until the next arrival: the wake may land in the gap
    // between the owner declaring its rest and reaching the wait — a
    // ring into that gap would wake nobody and the hold-drop it
    // carried would be lost.
    #nudged = false;
    nudge() {
        if (this.#wakes.size > 0) this.#ring();
        else this.#nudged = true;
    }
}

// The post door — pipe 1: an addressed line to a SIBLING agent,
// delivered into its mailbox on its own clock. Mail, not control: the
// receiver answers when it answers; a letter to nobody is a dead
// letter, said in the result, never an exception. The descriptor lives
// beside its carrier (the mailbox above); the door (machine/) holds
// the walls and the phrasing.
export const postTool = Object.freeze({
    name: 'post',
    description:
        'Post a line to another agent: it lands in that agent\'s mailbox and is read at ' +
        'its next boundary, on its own clock — mail, not control. lookup("/agents") lists ' +
        'who runs. The line arrives labeled with your agent number, and what the sibling ' +
        'SPEAKS at that turn\'s end returns to you as mail named "answer" — its own post ' +
        'back displaces that automatic copy.',
    input_schema: {
        type: 'object',
        properties: {
            agent: { type: 'integer', description: 'the receiving agent, by its number (lookup "/agents")' },
            text: { type: 'string', description: 'the line to deliver' },
        },
        required: ['agent', 'text'],
    },
});
