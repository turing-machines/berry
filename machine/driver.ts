import { burst } from './burst.ts';
import { knob } from './policy.ts';
import { wireTools, dispatch } from './doors.ts';
import { pin, sentry, crossingNote } from './pin.ts';
import { snapshot } from './compacting.ts';
import { post } from './mail.ts';
import { sealLetter, noteOf, askersOf } from './crossing.ts';
import { asks } from '../core/registry/index.ts';
import { modality, parseLabels } from '../core/blob/index.ts';
import { FAULT } from '../core/store/index.ts';
import type { DriverCtx } from './ctx.ts';

// The driver — one agent's life, the actor loop. The machine's own
// sentence — "an agent is runnable exactly when its context grew" — is
// the loop's literal shape; everything else here is the boundary work
// the loop performs at each instruction: the reflex riders, the burst,
// the measurement, the transports, the compaction policy. Drivers run
// concurrently; they touch only their own agent's context plus the
// append-only shared logs, so there is nothing to lock.

// A projection fault is a bus error of the MODEL subsystem, never
// machine death: the swap never ran, the prefix is intact (§2: nothing
// was evicted), so the compaction simply re-arms — the policy re-samples
// at the next boundary and snapshots again. ONE author for the fault's
// landing, read at the loop head and the stall path alike.
function compactFault(ctx: DriverCtx, agent: any) {
    if (!agent.compacting?.error) return;
    ctx.on('compact-fault', { agent: agent.id, episode: agent.compacting.episode, message: String(agent.compacting.error?.message ?? agent.compacting.error) });
    agent.compacting = null;
}

// One agent's life — the actor loop, with ONE wait point. A burst is
// OWED exactly when the context ends with unanswered input (a
// trailing user message: the world's line, a tool delivery, a
// spawn baton), plus the one line the context cannot carry — a
// budget-cut turn continues (stop max_tokens). Everything else
// parks. One predicate serves every entry identically: a newborn
// bursts (its input is a trailing user message), a resurrected
// quiescent agent parks (trailing assistant — it owes nothing),
// and a resurrected agent that was shut down MID-TASK answers its
// pending input at once — shutdown parks agents in ANY state, and
// owed-ness read from the carrier covers them all.
// compaction appears in this loop as data-plane bookkeeping
// only: no branch of it grants, delays or protects a burst.
export async function drive(ctx: DriverCtx, agent: any) {
    const { COMPACT_THRESHOLD, CONTEXT_WINDOW, PREEMPT, PIN = true } = ctx.policy;
    // The turn wall (§11.1): TURNS bursts per computation — the budget
    // that holds when the loop is the fault (a tool chain that never
    // rests, an auto-continued cut that never ends). Spent per burst,
    // repaid in full when the agent genuinely rests (owes nothing) and
    // on the mail that wakes it past the wall: every world line buys a
    // fresh computation, a runaway buys nothing. 0 disarms.
    const TURNS = knob(ctx.policy, 'TURNS');
    let spent = 0;
    // A turn THIS driver just completed (a burst ran since the last
    // rest) — the answer delivery's gate: a resurrected agent enters
    // the wait point over an already-answered tail, and re-answering
    // it would double every letter on every reboot. Volatile on
    // purpose: the narrow loss (a power-off between the burst and the
    // wait point drops one answer) is a silent turn, never a duplicate.
    let completed = false;
    // The turn's own ACCOUNT of its wall-clock (§7 — the machine
    // answers for its own state): where a computation's time went —
    // the model's bursts, the pin rider, each door by name — summed
    // from the first owed burst to the rest and said ONCE on the
    // glass as a `profile` event. A slow answer reads its cause off
    // one log line (model latency vs a slow door vs the rider)
    // instead of folklore. Glass only, never journaled.
    let turn: { started: number; bursts: number; model: number; pin: number; doors: Record<string, number> } | null = null;
    while (true) {
        if (agent.exited) break; // a kill ends the life where it stands; undelivered mail dies with it (the hand's act)
        if (ctx.down()) {
            // THE PLUG'S DRAIN (§5): mail already in the box when the
            // machine goes down is the world's words — it LANDS on M,
            // unanswered, before the life parks. Without this, a letter
            // arriving mid-burst at the very moment of a park vanished
            // silently (the box is volatile; M is forever): the next
            // boot answers what landed here.
            const undelivered = agent.mailbox.take();
            if (undelivered.length > 0) await post(ctx, agent, undelivered);
            break;
        }
        compactFault(ctx, agent);

        // The wait point: park when nothing is owed, wake on mail
        // or shutdown, take the mail. One site, every case — and the
        // predicate reads WHOLLY from the carrier: a trailing user
        // message owes an answer, and a trailing assistant message cut
        // by the budget owes its continuation (the burst's stop rides
        // the message as meta, journaled with it — owed-ness survives
        // the power boundary).
        const tail = agent.m.read().at(-1);
        let owed = tail?.role === 'user' || (tail?.role === 'assistant' && tail?.meta?.stop === 'max_tokens');
        if (!owed) {
            spent = 0; // the computation ended by its own quiet — the turn budget is whole again
            // the turn's account, said at its natural end — the rest
            if (turn !== null) {
                const doorsMs = Object.values(turn.doors).reduce((sum, ms) => sum + ms, 0);
                ctx.on('profile', {
                    agent: agent.id,
                    ms: Date.now() - turn.started,
                    bursts: turn.bursts,
                    model_ms: turn.model,
                    ...(turn.pin > 0 ? { pin_ms: turn.pin } : {}),
                    doors_ms: doorsMs,
                    ...(doorsMs > 0 ? { doors: turn.doors } : {}),
                });
                turn = null;
            }
            // SPEECH IS ADDRESSED (crossing.ts askersOf — the receive
            // canon's return half): a completed turn's words answer
            // whoever deliberately spoke into it. Two speakers with
            // ears, ONE delivery: the author owed a BACKGROUND child's
            // first answer (SIGCHLD, the spawn door's OS chapter), and
            // every sibling whose post this turn consumed (read from
            // the carrier; answers never beget answers, so reply mail
            // terminates). One copy of what the agent last spoke,
            // delivered as an ORDINARY post wearing name 'answer' (one
            // pipe, no special report dress — mail between agents is
            // mail). A silent turn delivers nothing: no words, no
            // letter. The full transcript stays on this context (the
            // context is the buffer); recall reaches it forever.
            const firstAnswer = agent.author !== undefined && !agent.answered;
            const recipients = new Set<number>(completed ? askersOf(agent.m.read()) : []);
            if (firstAnswer) {
                agent.answered = true;
                recipients.add(agent.author);
            }
            recipients.delete(agent.id);
            completed = false;
            if (recipients.size > 0) {
                const last = agent.m.read().filter((message: any) => message.role === 'assistant').pop();
                const spoken = !last
                    ? ''
                    : typeof last.content === 'string'
                      ? last.content
                      : last.content.filter((block: any) => block.type === 'text').map((block: any) => block.text).join('');
                if (spoken) {
                    for (const to of recipients) {
                        const sibling = ctx.agents.get(to);
                        // A dead addressee drops the answer, deliberately:
                        // an owed answer HOLDS a live author on the table
                        // (#standing's owed-child carrier), so the only
                        // way an author is gone here is a hand's kill —
                        // and a kill ends the pipeline it aimed at,
                        // answers included. The words stay on this
                        // child's own context; recall reaches them.
                        if (sibling === undefined || sibling.mailbox.closed) continue;
                        sibling.mailbox.put(sealLetter({ via: 'post', from: `agent:${agent.id}`, name: 'answer' }, spoken));
                        ctx.on('post', { from: agent.id, to, tokens: ctx.meter.tokens(spoken), answer: true });
                    }
                }
            }
            // The tool shape's own END (the OS canon the spawn door
            // began: a process whose main returned exits): a
            // background child that has delivered its answer, owes
            // nothing and holds nothing standing — no focus, no
            // mail, no subscriptions, no scheduled intents, no
            // residents whose lines it hears, no live child whose
            // answer is still owed — leaves
            // the table by its own act instead of parking forever.
            // A child the world focused, a child that subscribed,
            // scheduled or stood a resident, stays; kill() ends it.
            // The gate re-asks at EVERY rest past the first answer,
            // not once: a standing reason is a LEASE, not a verdict —
            // an agent held at its first rest (mail in the box, an
            // owed child, a worn resident since stripped) leaves at
            // the first rest where nothing holds it, instead of
            // parking forever because its one exit moment was busy.
            if (agent.author !== undefined && agent.answered) {
                const reaps =
                    agent.id !== ctx.fg() &&
                    agent.mailbox.count === 0 &&
                    !agent.mailbox.closed &&
                    !ctx.standing(agent.id) &&
                    ctx.agents.size > 1;
                if (reaps && ctx.kill(agent.id, agent.id)) {
                    // the demand boundary at the self-exit: a resident
                    // this kit alone kept standing goes down with it
                    // (machine/reconcile.ts — the kill door's twin)
                    await ctx.reconcile(null);
                    break;
                }
            }
            // The durability checkpoint: a COMPLETED turn reaches the
            // medium before the park is declared — the answer the world
            // just read survives the plug from this line on. The WAL tap
            // itself stays un-awaited (off the micro-tick path); this is
            // the one seam where a wait costs no interleave: the agent is
            // going to sleep, its posts above already landed (a flush at
            // the burst boundary would delay a child's SIGCHLD answer
            // past its author's next line). Guarded: a storeless machine
            // pays nothing; never
            // rejects (the port's flush contract).
            if (ctx.store?.flush !== undefined) await ctx.store.flush();
            // the rest is a STATE beside the event, and BOTH transitions
            // are said: the flag turns before the park is said, and the
            // wake that ends a real rest says 'resume' — so a window
            // mirrors run-state from the transitions alone (park/turns/
            // burst-fault down, resume up), no activity-event folklore,
            // and a sampler (agents(), the subscribe marker) never
            // disagrees with the glass about who runs now.
            if (agent.mailbox.count === 0 && !agent.mailbox.closed) {
                agent.resting = true;
                ctx.on('park', { agent: agent.id });
            }
            const rested = agent.resting;
            await agent.mailbox.arrival();
            agent.resting = false;
            if (rested && !agent.mailbox.closed) ctx.on('resume', { agent: agent.id });
            if (agent.mailbox.closed && agent.mailbox.count === 0) {
                break; // the machine is over; the agent rests as data
            }
        }
        const mail = agent.mailbox.take();
        if (mail.length > 0) {
            await post(ctx, agent, mail);
            owed = true;
        }
        if (ctx.down()) break; // the world closed while waiting: the last lines are ON the log, unanswered
        if (agent.exited) break; // killed while waiting: the taken mail is on the log (§5), the life is over
        if (!owed) continue; // woken with nothing to answer: resample the lines

        // The turn wall fires BEFORE the burst: the computation ran
        // TURNS bursts without resting — it parks here, said on the
        // glass, and the next mail wakes it with a fresh budget. The
        // unanswered tail stays owed on the context (§5: nothing is
        // dropped), it just costs a world line to continue.
        if (TURNS > 0 && spent >= TURNS) {
            agent.resting = true;
            ctx.on('turns', { agent: agent.id, spent });
            await agent.mailbox.arrival();
            agent.resting = false;
            if (agent.mailbox.closed && agent.mailbox.count === 0) break;
            ctx.on('resume', { agent: agent.id });
            spent = 0;
            continue; // the wake's mail is taken at the loop head — a fresh computation
        }

        // S resolves at every boundary, like every other transport.
        // Its byte-stability (what the cache rides) comes from the
        // rarity of rebinds: unrebound, the same bytes come back;
        // rebound, the new self speaks from the very next burst.
        const system = ctx.system(agent);
        // T assembles at every boundary the same way (doors.ts
        // wireTools): the frozen operation set, the kit's
        // promoted names, and the ghosts this window still owes the
        // wire. Same clock as S: an edited kit is declared from
        // the very next burst, an unedited one hands back the same bytes.
        const tools = wireTools(ctx, agent);
        // The instruction: one burst — with the preemption line
        // armed if the policy says so: an arrival in THIS agent's
        // mailbox cuts between micro-ticks.
        ctx.on('instr', { agent: agent.id });
        const control = new AbortController();
        agent.control = control; // the interrupt's handle, live for exactly one burst
        let armed = PREEMPT;
        if (armed) {
            agent.mailbox.arrival().then(() => {
                if (armed && agent.mailbox.count > 0) control.abort();
            });
        }
        // TX: only the focused agent streams to the world's sink. A
        // background agent's emission is not buffered anywhere — it
        // lands on its context, and the context is the buffer,
        // readable at any time because the past cannot change.
        // Three reflex riders share the request seam (CANON §6):
        // the sentry (a credential in the incoming line — safety
        // speaks first), the crossing note (what the last compaction
        // dropped — the machine's line, in the machine's register)
        // and the pin (the line's nearest memory).
        const guard = sentry(ctx, agent);
        const crossed = crossingNote(ctx, agent);
        turn ??= { started: Date.now(), bursts: 0, model: 0, pin: 0, doors: {} };
        const pinStarted = Date.now();
        const pinned = PIN ? await pin(ctx, agent) : null;
        turn.pin += Date.now() - pinStarted;
        const rider = [guard, crossed, pinned].filter(Boolean).join('\n\n') || null;
        const burstStarted = Date.now();
        // THE PULSE OF THE BURST (§7 — the machine answers for its own
        // state): between the instruction and the boundary the wire may
        // be quiet for minutes — a reasoning model thinks, a provider
        // queues, a retry backs off — and a window with no signal reads
        // as dead (the observed live shape: a 120-second first burst,
        // the user staring at nothing). The machine says its own
        // liveness: the stream feeds counters (answer text, reasoning),
        // and a throttled `working` glass event carries them with the
        // elapsed wall while the burst runs. Glass only, never
        // journaled; the boundary's ms closes the account.
        const flow = { text: 0, thinking: 0 };
        const pulse = setInterval(() => {
            ctx.on('working', { agent: agent.id, ms: Date.now() - burstStarted, text: flow.text, thinking: flow.thinking });
        }, 5000);
        (pulse as any).unref?.();
        let message;
        try {
            message = await burst(
                ctx.model,
                agent.m,
                (token: any) => {
                    flow.text += String(token).length;
                    if (agent.id === ctx.fg()) ctx.emit(token);
                },
                {
                    system,
                    tools,
                    signal: control.signal,
                    blobs: ctx.store, // the wire rehydrates refs to bytes (core/blob.ts)
                    // the ASK's first witness (core/model onAsk): the
                    // moment the stream shows a tool_use forming, the
                    // glass says WHICH door — a large input is the
                    // burst's longest silent stretch, and a window with
                    // no signal reads as frozen. A hint, never
                    // mechanics; listeners dedupe by name.
                    onAsk: (name: any) => ctx.on('ask', { agent: agent.id, name }),
                    onRetry: (attempt: any, wait: any) => ctx.on('retry', { agent: agent.id, attempt, wait }),
                    // the reasoning stream feeds the pulse's counter —
                    // heard, counted, never landed on M or the events
                    // (the deltas are the model's process, not its word)
                    onThinking: (delta: any) => {
                        flow.thinking += String(delta).length;
                    },
                    ...(rider === null ? {} : { pin: rider }),
                },
            );
        } catch (err: any) {
            armed = false;
            agent.control = null;
            turn.model += Date.now() - burstStarted; // the wire's time was spent whether or not it answered
            // An abort between the adapter's retries surfaces as a throw
            // (mid-stream it returns a 'preempted' message) — same
            // meaning, same path: the arrival that cut it is in the
            // mailbox, the loop head takes it.
            if (control.signal.aborted) continue;
            // The model REFUSED the request past the adapter's whole
            // retry ladder — a bus fault of the model subsystem, never
            // machine death (the doors' doctrine, total at the
            // burst: one refused request must not take down the machine
            // and every sibling on it). The turn stays OWED
            // on the context; retrying the IDENTICAL request would fail
            // identically, so the driver waits for the world to change
            // something — new mail — before asking again.
            // The fault is a control-plane FACT: journaled (a window's
            // look back must explain the silence its live viewer saw)
            // and said on the glass — never landed on M, where a
            // machine line would wake the agent into the identical
            // failing burst. Its seq is a real M coordinate, so the
            // feed orders it beside the messages it fell between.
            const said = String(err?.message ?? err);
            ctx.journal({ kind: FAULT, agent: agent.id, seq: ctx.tick(), message: said });
            // the account closes at the fault: the coming wait for the
            // world is not machine time, and a profile spanning it
            // would read as an hours-long turn
            ctx.on('profile', { agent: agent.id, ms: Date.now() - turn.started, bursts: turn.bursts, model_ms: turn.model, ...(turn.pin > 0 ? { pin_ms: turn.pin } : {}), doors_ms: Object.values(turn.doors).reduce((sum, ms) => sum + ms, 0), fault: true });
            turn = null;
            agent.resting = true;
            ctx.on('burst-fault', { agent: agent.id, message: said });
            await agent.mailbox.arrival();
            agent.resting = false;
            if (!agent.mailbox.closed || agent.mailbox.count > 0) ctx.on('resume', { agent: agent.id });
            continue;
        } finally {
            clearInterval(pulse); // the pulse lives exactly one burst
        }
        armed = false;
        agent.control = null;
        spent += 1; // a burst happened — the turn budget paid for it (preempted and cut alike: tokens flowed)
        completed = true; // this driver spoke — the wait point may deliver the turn's answers
        const burstMs = Date.now() - burstStarted;
        turn.bursts += 1;
        turn.model += burstMs;

        // The boundary: sample this agent's lines. The machine
        // classifies the line it just spoke ONCE, here (CANON §11 test 2:
        // measurement belongs to the machine): noteOf marks the two kinds
        // of context wearing the assistant tag — a compaction SEED the
        // model re-typed, or a pin-note ECHO — so a window draws them as
        // glass, not speech, WITHOUT re-deriving the machine's own
        // signatures.
        // parseLabels names the media the line cites, likewise shipped as
        // structure, not left as prose for the window to re-parse.
        const spoke =
            typeof message.content === 'string'
                ? message.content
                : Array.isArray(message.content)
                  ? message.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('')
                  : '';
        const note = noteOf(spoke); // seed/echo, or null for dialogue — attached only when it says something
        const shown = parseLabels(spoke);
        ctx.on('boundary', {
            agent: agent.id,
            stop: message.stop_reason,
            size: agent.m.size,
            ms: burstMs, // the model's own wall-clock for this burst — the first suspect of a slow answer
            episodes: ctx.memory.count,
            bindings: ctx.registry.count,
            agents: ctx.agents.size,
            ...(note !== null ? { note } : {}),
            ...(shown.length > 0 ? { media: shown } : {}),
        });
        if (message.stop_reason === 'max_tokens') ctx.on('cut', { agent: agent.id });
        if (message.stop_reason === 'preempted') ctx.on('preempted', { agent: agent.id });
        const called = asks(message);

        // The transports — performed only here, only by this driver.
        // A door that THROWS is still a bus error of its subsystem,
        // never machine death (the call door's own doctrine, made
        // total): the fault lands VERBATIM as the tool_result — the
        // model is told what broke, in words, and keeps its turn.
        // Parallel writes of one name need no wall: every bind
        // addresses its own tool_use block (registry `use`), so two
        // writes in one round are two versions in emission order —
        // the ambiguity is unrepresentable.
        const delivery = [];
        for (const ask of called) {
            // the ask said again at the dispatch seam — the run BEGINS
            // now (an adapter that streamed no composing hint still
            // draws the glass here); the op event below ends the pair
            ctx.on('ask', { agent: agent.id, name: ask.name });
            const doorStarted = Date.now();
            const doorMs = () => {
                const ms = Date.now() - doorStarted;
                turn!.doors[ask.name] = (turn!.doors[ask.name] ?? 0) + ms;
                return ms;
            };
            try {
                const answered = await dispatch(ctx, agent, ask, message.stop_reason === 'max_tokens');
                const ms = doorMs();
                delivery.push(...answered);
                // The op event — ONE fact per tool_use/tool_result
                // pair, carried RAW: the tool's name, the input the
                // model gave, and the result content. No per-door
                // parsing and no letter branch — a letter the world
                // lands (mail.ts landLetter) rides the identical event, so
                // every window draws one card for any pair, model or
                // world, live and replayed.
                const spoken = answered.find((block: any) => block.type === 'tool_result')?.content;
                // The media the pair SHOWS, as structure — read first from
                // the blocks the delivery itself CARRIES (mediaBlock is
                // total, so a looked-up audio is a block here, not
                // only prose), then from what the answer text NAMES
                // without carrying (parseLabels — a record(file) shows
                // its artifact deliberately without re-perceiving it, so
                // its label is the only trace). Deduped by address, kept
                // to what the chat plays — parseLabels' own contract.
                if (typeof spoken === 'string') {
                    const shownHere: any[] = [];
                    const seen = new Set();
                    const carried = answered
                        .filter((block: any) => typeof block.ref === 'string' && modality(block.media_type).play)
                        .map((block: any) => ({ ref: block.ref, media_type: block.media_type }));
                    for (const named of [...carried, ...parseLabels(spoken)]) {
                        if (seen.has(named.ref)) continue;
                        seen.add(named.ref);
                        shownHere.push(named);
                    }
                    ctx.on('op', { agent: agent.id, name: ask.name, input: ask.input ?? {}, content: spoken, ms, ...(shownHere.length > 0 ? { media: shownHere } : {}) });
                }
            } catch (err: any) {
                const said = String(err?.message ?? err);
                ctx.on('door-fault', { agent: agent.id, door: ask.name, message: said, ms: doorMs() });
                delivery.push({
                    type: 'tool_result',
                    tool_use_id: ask.id,
                    content: `[${ask.name} faulted: ${said} — the door failed, not the machine; adjust and try again, or tell the user what broke]`,
                });
            }
        }
        if (delivery.length > 0) {
            // tool_results lead the message (the API's ordering
            // rule); media riders — a loaded image — follow them.
            // Every door that binds does so at its own dispatch
            // (record and edit alike point at the model's own tool_use,
            // already on M), so no delivery block is ever a deferred bind.
            agent.m.append('user', [
                ...delivery.filter(block => block.type === 'tool_result'),
                ...delivery.filter(block => block.type !== 'tool_result'),
            ]);
        }
        // A kill at this very boundary — its own exit or a sibling's
        // hand mid-dispatch — ends the life before another burst;
        // the answer above still landed on the context (§5: the
        // last word is said, and the trajectory keeps it).
        if (agent.exited) break;

        // The compaction policy runs at EVERY boundary. COMPACT_THRESHOLD is
        // the low watermark: past it, a snapshot launches the
        // projection in the background and the agent keeps working —
        // the kswapd path, the normal one. It samples fullness after
        // tool deliveries (landed bodies count), and the cut rule
        // keeps every unanswered message — deliveries and mail alike —
        // verbatim in the tail: nothing is ever compacted away unread.
        const wants = agent.compactAsked || agent.m.size > COMPACT_THRESHOLD;
        agent.compactAsked = false;
        if (wants && !agent.compacting && !ctx.down()) {
            snapshot(ctx, agent);
        }
        // CONTEXT_WINDOW is the min watermark: the context hit the
        // physical wall before the seed ripened — direct reclaim,
        // the one blocking path, kept rare by the gap between the
        // thresholds (it must cover the tokens one projection burst
        // takes). The swap itself lands in the compaction's own
        // continuation; the wait here just refuses to burst past
        // the wall. Nothing to wait for if the snapshot was refused
        // (one open exchange): the burst rides and the policy
        // re-samples at the next boundary. A projection that failed
        // during the stall lands through the same one author as the
        // loop head (compactFault): the fault re-arms, it never
        // kills the machine.
        if (agent.m.size > CONTEXT_WINDOW && agent.compacting) {
            ctx.on('stall', { agent: agent.id, size: agent.m.size });
            await agent.compacting.settled;
            compactFault(ctx, agent);
        }
        // No park logic here: the loop's head is the one wait
        // point, and owed-ness is read from the context there. A
        // compaction ripening while an agent waits swaps and commits on
        // its own — a parked agent needs no waking for it, so idle
        // time stays the machine's free compute (the slot hardware
        // spends on GC and writeback) and a full agent parks fresh
        // without ever stirring.
    }
}

// The driver's one ignition. Idempotent BY LAW: one driver per agent,
// ever — a second start (a window spawn racing run()'s wake-everyone
// sweep) would put two drive loops on one context and every burst
// would happen twice.
export function start(ctx: DriverCtx, agent: any) {
    if (agent.driving) return agent.driving;
    const driver = drive(ctx, agent).finally(() => {
        ctx.drivers.delete(driver);
        agent.driving = null;
    });
    agent.driving = driver;
    ctx.drivers.add(driver);
    return driver;
}
