import { Machine, noteOf, trustOf, sealLetter, LETTER, knob } from '../machine/index.ts';
import type { MachineDeps } from '../machine/index.ts';
import { MESSAGE, FAULT, PLANE } from '../core/store/index.ts';
import { sniff, mediaLabel, modality, mediaBlock, parseLabels, stripLabels, textPlane } from '../core/blob/index.ts';
import { systemClock } from '../adapters/clock-system/index.ts';

// The session door — the ONE handle a surface may hold (the reference
// stack's session canon, its RFC-0027). Everything stateful lives
// BEHIND it: the machine, the archive, the computer; the store handle
// never crosses the door — a server is a transport adapter over this
// object and nothing more. The composition root constructs the
// dependencies (it alone knows the wiring); the session owns their
// LIFECYCLE: the world's close on the way out, the fence lifted after
// the run (the replay-before-first-word order is the machine's own —
// run and spawn join its one memoized replay by construction).
//
//   const session = openSession({ store, computer, policy, init });
//   const off = session.stream(frame => ...);   // tokens + glass, fanned out
//   session.send('hello');                      // the world speaks
//   await session.close();                      // park, release, stats
export function openSession({ init, boot, store, computer, mcp, model, embedder, meter, policy = {}, on, scheduler, clock = systemClock, lanes }: MachineDeps = {}): any {
    const listeners = new Set<(frame: any) => void>();
    const emit = (frame: any) => {
        for (const listener of listeners) {
            try {
                listener(frame);
            } catch {
                // a broken listener is exhaust, never a fault
            }
        }
    };

    // The unfinished burst, held: the focused agent's tokens live ONLY
    // on the wire until the boundary lands them on M — a stream torn
    // mid-burst (a reload, a tab hidden, a heartbeat teardown) loses
    // every word already said, and the journal cannot replay what it
    // does not yet hold. The session keeps the current emission so the
    // stream door can hand it to a fresh subscriber; it empties at the
    // boundary (the words are on M from that moment) and at any seam
    // that ends whose words these are (a burst-fault, a new burst, a
    // focus move, the close).
    let spoken = '';
    // The computer-act counter: how many times the computer has been
    // acted on this run (the 'exec' fact, whoever authored it). Events
    // are ephemeral — a window that reconnects misses a stretch — but a
    // COUNTER carried on the subscribe marker lets any window compare
    // and catch up instead of trusting that it saw every event.
    let acts = 0;
    let machineRef: any = null; // the on-callback fires only after construction; the ref dodges the TDZ

    const machine = new Machine({
        clock,
        scheduler,
        init,
        boot,
        store,
        computer,
        mcp,
        model,
        embedder,
        meter,
        policy,
        lanes,
        sink: token => {
            spoken += token; // the driver already gates the sink to the foreground
            emit({ type: 'token', token });
        },
        on: (event, d) => {
            if (event === 'exec') acts += 1;
            if (machineRef !== null) {
                if ((event === 'instr' || event === 'boundary' || event === 'burst-fault') && d?.agent === machineRef.fg) spoken = '';
                else if (event === 'focus' || event === 'closed') spoken = '';
            }
            on?.(event, d);
            emit({ type: 'event', event, ...d });
        },
    });
    machineRef = machine;

    let running: any = null; // the run's promise, once the world first speaks
    let closed = false;

    return {
        // The world speaks. The first line starts the run (a machine runs
        // ON input — there is nothing to do before the world says
        // something); later lines land in the focused agent's mailbox on
        // the world's own clock. Attachments are refs the upload door
        // minted earlier — the session composes them into the context
        // dialect (ref block + the address made visible, exactly the
        // shape dehydrate lands), because the dialect is the door's
        // business, never a transport's.
        //
        // `letter` is the sender's provenance when the speaker is NOT the
        // operator (a member's seat — the receive canon, CANON §6): the
        // line lands as a LETTER wearing the machine-stamped meta, so the
        // room hears WHO speaks and the model cannot forge it. The
        // dialect stays the door's business: attachments ride the letter
        // as riders, their addresses named in the text exactly as the
        // bare path names them. A letter may be the FIRST line: the run
        // starts inputless (the resident shape) and the sealed line rides
        // the port — the cold-boot append takes bare content only.
        // `to` names the addressee when the line is NOT for the focused
        // agent: a STANDING SERVICE, and the line types onto its stdin
        // (machine.write, TRANSPORT §5 — the guest worker's ear). ONE
        // channel in, the branch here at the session door: the wire
        // carries one verb whoever listens. Nothing is journaled on the
        // stdin lane — a worker whose model calls cross the harness
        // socket surfaces the line as witnessed trajectory the moment it
        // speaks it back; a record minted here would be a turn the guest
        // never consumed. The residents' verdict rides back verbatim.
        send(line: any, attachments?: any, letter?: { via: string; from: string; name?: string }, to?: string) {
            if (closed) throw new Error('session: closed');
            if (typeof to === 'string' && to !== '') {
                return machine.restore().then(() => machine.write(to, String(line ?? '')));
            }
            if (letter !== undefined) {
                const riders: any[] = [];
                const labels: string[] = [];
                for (const a of Array.isArray(attachments) ? attachments : []) {
                    if (typeof a?.ref !== 'string') continue;
                    const media = a.media_type ?? 'application/octet-stream';
                    const called = typeof a.name === 'string' && a.name.trim() !== '' ? a.name : null;
                    riders.push({ ...mediaBlock(a.ref, media), ...(called !== null ? { name: called } : {}) });
                    labels.push(mediaLabel(modality(media).kind, a.ref, media, called));
                }
                const words = typeof line === 'string' ? line : '';
                const sealed = sealLetter(letter, [...labels, ...(words !== '' ? [words] : [])].join('\n'), riders);
                if (running === null) {
                    running = machine.run(null); // the inputless boot; the letter rides the port like any delivery
                    running.catch(() => {}); // surfaced at close(); never unhandled
                } else {
                    const wall = knob(policy, 'INTAKE');
                    const backlog = machine.port.count + (machine.agents.get(machine.fg)?.mailbox.count ?? 0);
                    if (wall > 0 && backlog >= wall) {
                        throw new Error(`input refused: ${backlog} unread world lines is the INTAKE wall — the machine is behind; wait for the backlog to drain, or the operator raises INTAKE`);
                    }
                }
                machine.port.put(sealed);
                return;
            }
            if (Array.isArray(attachments) && attachments.length > 0) {
                const blocks = attachments
                    .filter(a => typeof a?.ref === 'string')
                    .flatMap(a => {
                        const media = a.media_type ?? 'application/octet-stream';
                        // EVERY upload rides as a ref block plus its label
                        // (mediaBlock is total — the SAME row lookup/recall/
                        // inline-media land through). Whether the provider
                        // sees the block is the wire's one decision
                        // (core/blob rehydrate): an uploaded audio's block
                        // drops there and its label speaks; a pdf renders
                        // as a document. No modality guess lives here.
                        // The NAME the sender gave the file rides the line —
                        // on the label (the model's context: "Q3-report.pdf"
                        // says what a hash cannot) and on the block (the
                        // window's chip), never on the plane: a filename is
                        // not part of a blob's content identity.
                        const called = typeof a.name === 'string' && a.name.trim() !== '' ? a.name : null;
                        return [
                            { ...mediaBlock(a.ref, media), ...(called !== null ? { name: called } : {}) },
                            { type: 'text', text: mediaLabel(modality(media).kind, a.ref, media, called) },
                        ];
                    });
                // An attachment may travel WORDLESS: the labels above already
                // speak for it (kind, address, the sender's filename), so an
                // empty operator line adds NO text block — the provider
                // refuses an empty one, and a placeholder invented to dodge
                // that ("(see the attachment)") was words the operator never
                // said, drawn in their bubble and journaled in their voice.
                if (blocks.length > 0) line = [...blocks, ...(typeof line === 'string' && line !== '' ? [{ type: 'text', text: line }] : [])];
            }
            if (running === null) {
                running = machine.run(line); // run() joins the machine's one replay itself
                running.catch(() => {}); // surfaced at close(); never unhandled
            } else {
                // The intake wall — the world's side of MAILBOX_DEPTH
                // (which guards sibling post): unread world lines pile
                // in RX and the focused mailbox while a burst runs
                // long, and both queues are unbounded by design (the
                // buffer is the world's territory). Past the wall the
                // door refuses honestly — backpressure in words —
                // instead of growing the process without bound under a
                // flood. 0 disarms.
                const wall = knob(policy, 'INTAKE');
                const backlog = machine.port.count + (machine.agents.get(machine.fg)?.mailbox.count ?? 0);
                if (wall > 0 && backlog >= wall) {
                    throw new Error(`input refused: ${backlog} unread world lines is the INTAKE wall — the machine is behind; wait for the backlog to drain, or the operator raises INTAKE`);
                }
                machine.port.put(line);
            }
        },

        // Resurrect at BOOT — the composition root's opt-in for a
        // long-lived host (the server). A resident is the machine's ears
        // and must listen before the world speaks; a parked agent must
        // wake where it fell; a scheduled intent must find its author
        // driving. run(null) burns no burst on an idle machine — a cold
        // machine births init and parks, a resurrected one wakes every
        // agent and REATTACHES every resident, then parks. Idempotent: a
        // second call (or a send that already started the run) joins the
        // one run in flight. A short-lived caller (a test, a one-shot)
        // simply never calls it and stays lazy — the machine runs on the
        // first world line, as before. Without this the connect door was
        // undone by the boot: restore was pulled only by the first send
        // or a window's artifacts() read, so a headless restart left the
        // ears deaf until someone happened to speak.
        resume() {
            if (running === null) {
                running = machine.run(null);
                running.catch(() => {}); // surfaced at close(); never unhandled
            }
            return running;
        },

        // The replay's completion — the readiness read (the server's
        // /readyz): the listener may stand before the fold finishes,
        // but a router must not route onto a machine still folding its
        // archive. Joins the one memoized replay; already done is
        // already free.
        ready: () => machine.restore(),

        // Tokens and glass, fanned out; returns the unsubscribe.
        stream(listener: any) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },

        // The unfinished burst — what the foreground agent has said in
        // its CURRENT burst, not yet on M: a fresh subscriber draws it
        // as its live bubble and the tokens that follow grow it, so a
        // reconnect mid-burst loses nothing. '' between bursts.
        spoken: () => spoken,

        // The computer-act counter, for the subscribe marker: a window
        // compares it against the last count it acted on and catches up
        // on what the torn stream never delivered.
        acts: () => acts,

        // The task plane's verbs — the door's, so the surface never
        // holds the machine: spawn births a sibling (focus unmoved),
        // interrupt cuts a burst mid-flight. The replay-before-identity
        // order lives in the machine itself (spawn and run both join the
        // one memoized replay) — this door carries no second latch.
        async spawn(system: any, input: any, opts?: { by?: number; background?: boolean }) {
            if (closed) throw new Error('session: closed');
            const agent = await machine.spawn(system, input, opts);
            if (agent !== null && running === null) {
                // a session may live on tasks alone: the inputless boot
                running = machine.run(null);
                running.catch(() => {});
            }
            return agent;
        },

        interrupt(agent: any) {
            return machine.interrupt(agent);
        },

        // THE SOCKET TURN (RESIDENT §D) — the mind socket's door lane:
        // a cooperative harness asks the socket for a completion over a
        // NATIVE context, and the machine runs the whole computation —
        // riders, bursts, doors dispatched machine-side, compaction —
        // returning the final burst. The composition root hands this to
        // the harness socket (cmd/stand.ts), which resolves the
        // cooperative lane onto it.
        socketTurn(agent: any, input: any, onToken?: (token: string) => void) {
            if (closed) throw new Error('session: closed');
            return machine.socketTurn(agent, input, onToken);
        },

        // Addressed BARE mail from the world — an operator plane's line
        // into one agent's mailbox (a parked agent wakes on it); a missing
        // addressee degrades to the foreground, honestly. Bare means the
        // operator's own voice: any sender that is NOT the operator rides
        // a sealed door below — never this one.
        deliver(id: any, text: any) {
            if (closed) throw new Error('session: closed');
            const agent = machine.agents.get(id);
            if (agent) agent.mailbox.put(text);
            else this.send(text);
        },

        // A fired intent, delivered — and SEALED HERE: provenance derives
        // from the door crossed, never from data the caller hands in (the
        // trustOf canon carried to the ingress — the scheduler hands only
        // its facts: the id, the firing minute, the author). Trust follows
        // the AUTHOR of the words: your own intent rides via 'intent'
        // (your past intention — trust self); a SIBLING's addressed intent
        // rides via 'post' from its author (a deferred post — trust peer),
        // because 'intent' must not launder another agent's words into
        // self trust. A missing addressee degrades to the foreground as a
        // sealed letter still — the world's clock never wears the
        // operator's voice.
        deliverIntent(id: any, { id: intentId, fired, by }: any, text: any) {
            if (closed) throw new Error('session: closed');
            const sealed = sealLetter(
                by !== undefined && by !== id ? { via: 'post', from: `agent:${by}`, id: intentId, fired } : { via: 'intent', id: intentId, fired },
                text,
            );
            const agent = machine.agents.get(id);
            if (agent) agent.mailbox.put(sealed);
            else this.send(sealed);
        },

        // Does an agent's mailbox still hold an undrained letter from
        // this intent? The scheduler's coalescing asks this before
        // stacking a second wake of the same intent behind an unread
        // one — matched by the intent id the letter carries in its
        // input (crossing.ts sealLetter). A missing agent holds nothing.
        holds(id: any, intentId: any) {
            const agent = machine.agents.get(id);
            return agent !== undefined && agent.mailbox.holds((line: any) => line !== null && typeof line === 'object' && line.input?.id === intentId);
        },

        // The last thing an agent SPOKE — its context's trailing
        // assistant text, read-only. A background agent's emission is
        // never buffered anywhere (the context IS the buffer, the
        // doctrine's own words); the task plane reads the answer here
        // at the park.
        speech(id: any) {
            const agent = machine.agents.get(id);
            if (!agent) return null;
            const last = agent.m
                .read()
                .filter((message: any) => message.role === 'assistant')
                .pop();
            if (!last) return null;
            return typeof last.content === 'string'
                ? last.content
                : last.content
                      .filter((block: any) => block.type === 'text')
                      .map((block: any) => block.text)
                      .join('');
        },

        // Bytes onto the blob plane — the upload door's capability,
        // present only when an archive is mounted (an absent plane is an
        // absent door, the serve convention). The declared type must
        // survive the magic bytes HERE — verification lives at the door,
        // never at the gate (the reference's ingest canon, its RFC-0024
        // self-correction), and this is the one moment the door's bytes
        // are in hand: the same wall dehydrate raises at its own seam.
        // The reference fails closed on a mismatch; this machine's blob
        // canon downgrades honestly at every seam instead — one wall,
        // one behavior, the bytes are owned either way. The STORE HANDLE
        // never crosses the door — this method is the door using it,
        // which is the door's right.
        ...(store?.put && {
            async attach(data: any, declared: any) {
                const sniffed = sniff(data);
                const media_type = sniffed !== null && sniffed !== declared ? sniffed : declared;
                return { ref: await store.put(data, media_type), media_type };
            },
        }),

        // Bytes back by content address — the egress half of the blob
        // plane (the reference's blob wire, cut to one GET): the window
        // renders what the machine saw. The type is read from the bytes
        // themselves at the door (the same detector as ingress — the FS
        // plane stores no type, and detection never invents: outside
        // the table it rides as octet-stream, honestly). null when the
        // plane does not hold it — the caller degrades, never dies.
        ...(store?.get && {
            async blob(ref: any) {
                const data = await store.get(ref);
                if (data == null) return null;
                return { data, media_type: sniff(data) ?? 'application/octet-stream' };
            },
        }),

        // The window's look back — the last spoken lines of the
        // FOREGROUND conversation, replayed off the journal (the
        // trajectory is primary; a feed is a view over it, rebuilt the
        // same way contexts are). Speech only ever flows out: system
        // rows, other agents' contexts and empty flattenings stay
        // home. Present only when an archive is mounted — no journal,
        // no past (the absent-plane convention).
        //
        // Paged for the window's infinite scroll: `before` cuts the view
        // to frames older than that trajectory coordinate, and every
        // frame carries its record's seq — the coordinate IS the cursor
        // (the next page asks for everything before the oldest seq this
        // one holds). A page is WHOLE records: one journal line may
        // speak several frames (its crossings, then its words), and a
        // seam that split them would lose the remainder forever — so a
        // page may run slightly past `limit`, never short of a record.
        ...(store?.replay && {
            async backlog(limit = 50, before = null, plane = null, visit = null) {
                // A window normally looks at the live foreground agent;
                // `plane` lets it look at a foreign plane instead (the
                // harness socket's agent 0, a guest worker) — the SAME
                // recorded-not-computed replay, keyed to a different
                // agent id, and `visit` cuts that plane to ONE of the
                // guest's conversations (the socket's demultiplex — a
                // record without the stamp reads as visit 0, the aging
                // rule). Nullish default keeps the foreground read
                // byte-for-byte (plane 0 is a real selection, not the
                // default: `?? machine.fg` only fires on null/undefined).
                const fg = plane ?? machine.fg ?? 1; // before the first wake the foreground is the init agent
                const visits = (record: any) => visit === null || (record.visit ?? 0) === visit;
                const groups = [];
                let held = 0;
                // Asks in flight: a tool_use block waits here for its
                // tool_result — the pair together is one door crossing.
                const asks = new Map();
                for await (const record of store.replay()) {
                    // A FAULT is the machine's own explanation of a
                    // silence (a refused burst — the cap, a dead
                    // gateway): replayed as the glass line the live
                    // viewer saw, so a reopened window shows WHY an
                    // answer broke off instead of a mute gap.
                    if (record.kind === FAULT && record.agent === fg && visits(record)) {
                        if (before !== null && record.seq >= before) break;
                        groups.push([{ seq: record.seq, role: 'glass', event: 'burst-fault', message: record.message }]);
                        held += 1;
                        continue;
                    }
                    if (record.kind !== MESSAGE || record.agent !== fg || !visits(record)) continue;
                    if (record.role !== 'user' && record.role !== 'assistant') continue;
                    // The cut: an agent's seqs only grow along the
                    // journal, so everything after the cursor is younger
                    // — the walk ends here.
                    if (before !== null && record.seq >= before) break;
                    // A letter — the world's line, journaled as ONE
                    // user message with its provenance riding the record
                    // (crossing.ts, the receive canon). It replays as the
                    // IDENTICAL 'op' frame the live wire shipped: name
                    // 'letter', the provenance as input, the payload as
                    // content, trust derived by the one trustOf — never a
                    // text bubble; the operator's bare line stays the only
                    // 'you'. Media the letter carried or named rides as
                    // structure, the landing site's own dedup rule
                    // (machine/mail.ts landLetter).
                    if (record.role === 'user' && record.letter != null) {
                        const text = Array.isArray(record.content)
                            ? record.content.filter((block: any) => block.type === 'text').map((block: any) => block.text).join('')
                            : String(record.content ?? '');
                        const media: any[] = [];
                        const seen = new Set();
                        const carried = (Array.isArray(record.content) ? record.content : [])
                            .filter((block: any) => typeof block.ref === 'string' && modality(block.media_type).play)
                            .map((block: any) => ({ ref: block.ref, media_type: block.media_type }));
                        for (const named of [...carried, ...parseLabels(text)]) {
                            if (seen.has(named.ref)) continue;
                            seen.add(named.ref);
                            media.push(named);
                        }
                        groups.push([{
                            seq: record.seq,
                            role: 'op',
                            name: LETTER,
                            input: record.letter,
                            content: text,
                            trust: trustOf(record.letter.via),
                            ...(media.length > 0 ? { media } : {}),
                        }]);
                        held += 1;
                        while (groups.length > 1 && held - groups[0]!.length >= limit) held -= groups.shift()!.length;
                        continue;
                    }
                    // The machine's operations come back too — each
                    // tool_use/tool_result pair reassembled RAW (name, input,
                    // content), the SAME shape the live 'op' event carries at
                    // the dispatch seam. One fact, model or world: a reloaded
                    // window draws the identical card it witnessed.
                    const frames = [];
                    if (Array.isArray(record.content)) {
                        for (const block of record.content) {
                            if (block.type === 'tool_use') {
                                asks.set(block.id, block);
                                continue;
                            }
                            if (block.type !== 'tool_result' || typeof block.content !== 'string') continue;
                            const ask = asks.get(block.tool_use_id) ?? null;
                            asks.delete(block.tool_use_id);
                            if (ask === null) continue; // an orphaned result — its tool_use is not on this page
                            // ONE frame for every tool_use/tool_result pair,
                            // carried RAW: the tool's name, the input, the result
                            // content — the identical shape the live 'op' event
                            // carries. No per-door parsing: every door the model
                            // crossed folds the same way and draws the same card.
                            const shown = parseLabels(block.content);
                            frames.push({
                                seq: record.seq,
                                role: 'op',
                                name: ask.name,
                                input: ask.input ?? {},
                                content: block.content,
                                ...(shown.length > 0 ? { media: shown } : {}),
                            });
                        }
                    }
                    const text =
                        typeof record.content === 'string'
                            ? record.content
                            : Array.isArray(record.content)
                              ? record.content.filter(b => b.type === 'text').map(b => b.text).join('')
                              : '';
                    if (text.length > 0) {
                        // A CHAT view, not a context view (the TUI's own
                        // law, paintMessages): the journal is the one
                        // source of truth, but this door serves the CHAT
                        // plane — dialogue only. Assistant lines that are
                        // context wearing the assistant tag — the compaction's
                        // seed (working notes, rebased in at the swap)
                        // and a pin-note echo (the model re-typing the
                        // ephemeral memory rider as its answer) — stay
                        // home; a glass mark falls where they fell. The
                        // seed is known by its RECORD (the note field the
                        // rebase journals — structure, never prose);
                        // noteOf stays as the aging reader for pre-note
                        // archives and as the echo heuristic (an echo IS
                        // model prose — the one classification that can
                        // only ever read text).
                        const note = record.role === 'assistant' ? (record.note ?? noteOf(text)) : null;
                        if (note !== null) {
                            frames.push(
                                note.kind === 'seed'
                                    ? { seq: record.seq, role: 'glass', event: 'compact', episode: note.episode }
                                    : { seq: record.seq, role: 'glass', event: 'echo' },
                            );
                        } else {
                            // A user-role text line is the operator — the one
                            // sender that rides bare (every other sender is a
                            // letter, drawn from its own record above); an
                            // assistant text line is the agent speaking. The
                            // media it names rides as structure (parseLabels),
                            // so the window renders it off a field — the same
                            // fold the live frame passes; attached only when
                            // the line names media, so a plain line is unchanged.
                            // An OPERATOR line is an ATTACHMENT line: every kind
                            // it labels rides as media (played: false — a pdf is
                            // an attachment to chip, not a mention to skip) and
                            // the labels are SCRUBBED from the display text
                            // (stripLabels — the format's third co-located
                            // reader): live, the composer echoed the words alone
                            // with the media beside them; the look back must draw
                            // the identical bubble, not the machine's address
                            // prose over the player it names (observed live: a
                            // refresh drew "[video sha256:…]" above the video). A
                            // scrub that would empty the line falls back to the
                            // raw text — a wordless attachment line scrubs to
                            // EMPTY, honestly: the media field carries the whole
                            // bubble (the window draws tiles, no words to show).
                            // Assistant lines keep their prose: the model TYPED
                            // those labels, and live streaming shows them as
                            // typed — the two views stay one.
                            const operator = record.role === 'user';
                            const shown = parseLabels(text, { played: !operator });
                            const display = operator && shown.length > 0 ? stripLabels(text, { played: false }) : text;
                            frames.push({ seq: record.seq, role: record.role, text: display, ...(shown.length > 0 ? { media: shown } : {}) });
                        }
                    }
                    if (frames.length === 0) continue;
                    groups.push(frames);
                    held += frames.length;
                    // a long life stays a bounded read: the oldest whole
                    // records drop while the tail still holds a full page
                    while (groups.length > 1 && held - groups[0]!.length >= limit) held -= groups.shift()!.length;
                }
                return groups.flat();
            },

            // The foreign planes standing on the journal — the guest
            // workers' rail (M3): each a distinct foreign plane id (agent
            // 0 the anonymous plane, a NEGATIVE id an attributed worker)
            // with its name when the allocator granted one (PLANE
            // records — the self-wire's /w/<name> attribution; the '#N'
            // header spelling stays internal), its message count and
            // last-seen, and its VISITS — the guest's conversations as
            // the socket demultiplexed them, each with a label cut from
            // its first prose line so a window lists chats, not numbers.
            // Derived on read from the journal, never a second store
            // (§8) — the window pages one with backlog(plane, visit).
            // `standing` joins the one residents table: a worker that
            // stands as a SERVICE right now has an open ear (the stdin
            // lane, send(to)) — a window offers the composer on it
            // and stays read-only on the rest.
            async foreignPlanes() {
                const named = new Map<number, string>();
                const seen = new Map<number, { plane: number; messages: number; at: number; visits: Map<number, any> }>();
                for await (const record of store.replay()) {
                    if (record.kind === PLANE && typeof record.plane === 'number') {
                        if (typeof record.name === 'string' && !record.name.startsWith('#')) named.set(record.plane, record.name);
                        continue;
                    }
                    if (record.kind !== MESSAGE || record.guest !== true) continue;
                    let held = seen.get(record.agent);
                    if (held === undefined) {
                        held = { plane: record.agent, messages: 0, at: 0, visits: new Map() };
                        seen.set(record.agent, held);
                    }
                    held.messages += 1;
                    if (typeof record.at === 'number' && record.at > held.at) held.at = record.at;
                    const key = typeof record.visit === 'number' ? record.visit : 0;
                    let sat = held.visits.get(key);
                    if (sat === undefined) {
                        sat = { visit: key, messages: 0, at: 0, label: null, bare: true, users: 0 };
                        held.visits.set(key, sat);
                    }
                    sat.messages += 1;
                    if (record.bare !== true) sat.bare = false;
                    if (record.role === 'user') sat.users += 1;
                    if (typeof record.at === 'number' && record.at > sat.at) sat.at = record.at;
                    if (sat.label === null && record.role === 'user') {
                        const text = Array.isArray(record.content)
                            ? record.content.filter((block: any) => block.type === 'text').map((block: any) => block.text).join(' ')
                            : String(record.content ?? '');
                        const line = text.replace(/\s+/g, ' ').trim();
                        if (line !== '') sat.label = line.length > 80 ? `${line.slice(0, 79)}…` : line;
                    }
                }
                const services = new Set(
                    machine
                        .residents()
                        .filter((held: any) => held.wire === 'lines')
                        .map((held: any) => held.name),
                );
                return [...seen.values()]
                    .map(held => {
                        const name = named.get(held.plane) ?? null;
                        return {
                            plane: held.plane,
                            messages: held.messages,
                            at: held.at,
                            ...(name !== null ? { name } : {}),
                            standing: name !== null && services.has(name),
                            // A visit whose caller offered no doors and spoke
                            // once is an ASIDE — a side computation (a title
                            // generator, a probe), not a conversation: the
                            // window keeps it off the chat list; the journal
                            // holds it like everything else. A working
                            // conversation carries its toolset (bare falls)
                            // or grows past one turn.
                            visits: [...held.visits.values()]
                                .map(({ bare, users, ...sat }) => ({ ...sat, ...(bare && users <= 1 ? { aside: true } : {}) }))
                                .sort((a, b) => b.at - a.at),
                        };
                    })
                    .sort((a, b) => b.at - a.at);
            },
        }),

        // THE ROSTER — the one list (docs/RESIDENT.md §F): every life on
        // the machine, whatever brought it — a native agent the shipped
        // harness drives, a foreign worker witnessed at the harness
        // socket, a standing body with no traffic yet — as ONE shape.
        // No kind field anywhere (§B): what an entry "is" is read off
        // its facts — `agent` present means the native table drives it
        // (focus/kill reach it), `plane` names the journal lane its chat
        // reads from, `ear` says a wire accepts typed lines right now,
        // `standing` says a body is up. A JOIN over the three legacy
        // reads for now — those keep serving until the window has moved.
        async roster() {
            await machine.restore();
            const natives = this.agents().map((held: any) => ({
                name: null,
                agent: held.agent,
                plane: held.agent,
                system: held.system,
                episode: held.episode,
                size: held.size,
                focused: held.focused,
                resting: held.resting,
                standing: true,
                ear: true,
            }));
            const residents = machine.residents(); // [{name, wire, since}] — wire is the dialect fact; the legacy kind field rides for old readers only
            const ears = new Set(residents.filter((held: any) => held.wire === 'lines').map((held: any) => held.name));
            const since = new Map(residents.map((held: any) => [held.name, held.since]));
            const planes: any[] = typeof (this as any).foreignPlanes === 'function' ? await (this as any).foreignPlanes() : [];
            const seen = new Set(planes.map(held => held.name).filter(Boolean));
            const foreign = planes.map(held => ({
                name: held.name ?? null,
                plane: held.plane,
                messages: held.messages,
                at: held.at,
                standing: held.standing === true,
                ear: typeof held.name === 'string' && ears.has(held.name),
                ...(held.name !== undefined && since.has(held.name) ? { since: since.get(held.name) } : {}),
                visits: held.visits,
            }));
            // a standing body whose lane holds no traffic yet is still a
            // life on the machine — listed, chatless until it speaks
            const silent = residents
                .filter((held: any) => !seen.has(held.name))
                .map((held: any) => ({ name: held.name, plane: null, standing: true, ear: ears.has(held.name), since: held.since ?? null }));
            return [...natives, ...foreign, ...silent];
        },

        // The socket's pulse onto the window's wire: the harness (a
        // separate actor — its traffic never crosses the machine) hands
        // its per-completion fact here and every subscribed window
        // hears {event:'guest', plane, name?, visit} — the planes rail
        // refreshes on it instead of polling the journal.
        guest(d: any) {
            emit({ type: 'event', event: 'guest', ...d });
        },

        // The agents pane and the window's job control, through the
        // door — the TUI's /fg, served. agents() samples who runs NOW;
        // focus() moves whose mailbox the world's lines land in and
        // whose tokens stream to the sink. The machine journals the
        // move itself (FOCUS survives the power boundary).
        agents() {
            return [...machine.agents.values()].map(agent => ({
                agent: agent.id,
                system: agent.system,
                episode: agent.episode,
                size: agent.m.size,
                focused: agent.id === machine.fg,
                // the run-state truth (core/agent resting — the driver
                // turns it at its rest waits): a window opening mid-turn
                // reads work-in-flight here instead of assuming rest
                resting: agent.resting === true,
            }));
        },

        // The standing public doors — the window's pane seeds from this
        // read ([{name, links}]): the resident-bind/resident-link glass
        // events that open the pane live are ephemeral, and a reloaded
        // window must not lose a dashboard that still serves. Joins the
        // one replay first — a window opening after a server restart
        // must not read an empty table beside a live feed.
        async doors() {
            await machine.restore();
            return machine.doors();
        },

        // The standing residents, read-only ([{name, kind, since}]) —
        // the operator plane's parking question: a park takes standing
        // residents DOWN, so whoever decides to park asks the one table
        // first (CANON §7: the machine answers for its own state).
        async residents() {
            await machine.restore();
            return machine.residents();
        },

        focus(agent: any) {
            return machine.focus(agent);
        },

        // The window's close button on one agent — the world's kill
        // (by 0): the world may end even what it watches (focus falls
        // back to the oldest live agent); the last live agent refuses —
        // emptying the machine is close(), a different door.
        kill(agent: any) {
            return machine.kill(agent, 0);
        },

        // The registry, read-only, for the viewer and every operator
        // plane: what is recorded — every live name at its current
        // version. "Artifact" is the GLASS's noun: the named whole a
        // window shows (name + version line + body); the machine
        // itself speaks only bindings and bodies. A media artifact
        // carries its ref and type in the list itself, so a window can
        // say what a name IS (and draw the right chip) without a
        // second trip. Reads never touch M.
        //
        // Both reads JOIN the machine's one memoized replay first —
        // run and spawn's own order. Without it a window opening after
        // a server restart reads the registry BEFORE the archive
        // replays and sees boot bindings alone — a lie beside a feed
        // that looks alive (the look back rides the journal directly).
        async artifacts() {
            await machine.restore();
            return machine.registry.names.map(name => {
                const binding = machine.registry.lookup(name);
                return {
                    name,
                    version: binding.version,
                    // volume — the acquire stamp: which volume this version
                    // installed from; absent reads local work, and the
                    // window may group the shelf by it
                    ...(binding.volume ? { volume: binding.volume } : {}),
                    ...(binding.blob && !textPlane(binding.media_type) ? { ref: binding.blob, media_type: binding.media_type } : {}),
                };
            });
        },

        // One artifact, whole — the viewer's read: the binding at its
        // pin (latest by default; ?v walks the version line — v1..
        // current answer forever, the ratchet's own promise) plus what
        // it dereferences to, in ONE shape: text rides as body (null
        // when the trajectory no longer carries it — dangling, said
        // honestly), media as its ref — the bytes ride the blob door,
        // typed by their own magic. null when nothing answers the name
        // and pin. The distinction the window draws (note, code, image,
        // film) is the GLASS's business — no artifact CATEGORY ever
        // enters the machine (§11): what a body is stays the reader's
        // call.
        async artifact(name: any, version = null) {
            await machine.restore();
            const pin = machine.registry.lookup(name, version);
            if (pin === null || pin.version === null) return null; // unbound, or a tombstone is not a pin
            const stamp = pin.volume ? { volume: pin.volume } : {};
            // a content-plane TEXT (an acquired record) is a text to the
            // window too — the body rides, the ref stays citable beside it
            if (pin.blob && !textPlane(pin.media_type)) return { name: pin.name, version: pin.version, ref: pin.blob, media_type: pin.media_type, ...stamp };
            if (pin.blob) return { name: pin.name, version: pin.version, body: machine.read(name, version), ref: pin.blob, media_type: pin.media_type, ...stamp };
            return { name: pin.name, version: pin.version, body: machine.read(name, version), ...stamp };
        },

        // Live readings for a scrape — views over the machine, sampled now.
        stats() {
            const focused = machine.agents.get(machine.fg);
            return {
                agents: machine.agents.size,
                episodes: machine.memory.count,
                bindings: machine.registry.count,
                context_tokens: focused?.m.size ?? 0,
                realisations: machine.realisations,
            };
        },

        // The world closes: the run parks every context, the fence lifts.
        async close() {
            if (closed) return null;
            closed = true;
            machine.port.close();
            const stats = running === null ? null : await running;
            await store?.release?.();
            await computer?.close?.();
            return stats;
        },
    };
}
