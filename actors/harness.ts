import { createHash, randomBytes } from 'node:crypto';
import { cost } from '../core/meter/index.ts';
import { openLanes, type Lanes } from '../core/lane/index.ts';
import { fromOpenAIRequest, toOpenAIMessage } from '../adapters/model/index.ts';
import { systemClock } from '../adapters/clock-system/index.ts';

// The harness socket — the strategic door: ANY harness (Claude Code,
// a home-grown loop) points its ANTHROPIC_BASE_URL here and its whole
// life starts flowing through the platform's state layer. The harness
// keeps its loop; the machine keeps the TRUTH: every request's new
// messages and every reply are journaled as foreign trajectory
// (MESSAGE records on a FOREIGN PLANE: no agent ever wakes there, the
// ledger and the shredder reach it like everything else), and the call
// is forwarded to the mounted model — which, through MODEL_URL, may
// itself be any wire. Durable, shreddable, accountable sessions for
// harnesses that have none — memory fusion (pins into foreign requests)
// is the next floor, and the trajectory this door captures is exactly
// what that floor will feed on.
//
// MANY workers share one socket, so each gets its OWN plane — a distinct
// foreign agent id. Two spellings name a worker: the /w/<name> path the
// self-wire bakes into a service's base_url (the machine wrote that env,
// so the name is the machine's own attribution — no harness cooperation),
// and the x-berry-plane header (a cooperative worker id, the older wire).
// Both resolve through the ONE lane ledger (core/lane) the composition
// root shares between this socket and the machine's residents organ, so
// a service's voice lines and its witnessed model calls land on the SAME
// plane under one seq. The default plane is agent 0 (the anonymous
// foreign plane, back-compat). Attributed planes are NEGATIVE, a space
// disjoint from the native agent table (positive, spawned) — a foreign
// caller can never name a native agent, and the machine's id counter
// (restore #ids) never leans on a foreign plane.
//
// ONE PLANE, MANY VISITS: a harness multiplexes conversations over one
// wire — its working session, side-calls (a title generator, a probe),
// retries — and a single resend cursor cannot tell them apart (observed
// live: a side-call reset the cursor mid-session and the journal held
// interleaved duplicates). Each request is matched to the VISIT whose
// recorded transcript it extends: the transcript's per-turn fingerprints
// (role + the content's face — text, tool ids — never raw JSON, so a
// harness's own re-serialization cannot break the match) are compared as
// prefixes, the longest containment wins, and a request no visit
// contains opens a new one. The match is GATED by the request's WEAR —
// the system prompt and tool set's own fingerprint: a side-call that
// QUOTES the session verbatim (a title generator summarizing the
// transcript it was handed) can wear the exact face of the session's
// own opener and is then indistinguishable from a retry by content
// alone (observed live: the titler's answer landed inside the working
// chat and cut its transcript) — but it speaks under a DIFFERENT system
// prompt, and a visit never admits a request wearing another system.
// Every guest record carries its visit in STRUCTURE (§8), so a window
// draws each conversation as its own chat. The delta follows the match:
// only the suffix past the matched prefix is journaled — a retry that
// resends an already-journaled context adds nothing, whole-context
// resends stay one copy. A harness that COMPACTED its own context
// diverges from every recorded transcript and lands in a fresh visit —
// the honest reading: the machine witnessed a new conversation begin,
// and the journal stays append-only.
//
// The dialect needs no translation: the Anthropic Messages shape IS
// the machine's own block dialect (M stores these blocks). The socket
// parses the envelope, journals the delta, forwards, and speaks the
// protocol's event stream back.
export function openHarness({ model, store, meter, log, clock = systemClock, on, lanes, doors }: { model?: any; store?: any; meter?: any; log?: any; clock?: any; on?: (pulse: any) => void; lanes?: Lanes; doors?: { turn: (agent: number, input: any, onToken?: (token: string) => void) => Promise<any> } }) {
    // The lane ledger — shared with the machine's residents organ when
    // the composition root hands one in (cmd/stand.ts), private
    // otherwise (tests, a socket standing alone): either way it is the
    // one authority on name→plane grants and per-plane seq.
    const ledger = lanes ?? openLanes({ store, clock, warn: (kind: any) => log?.emit('warn', 'store-down', { kind, plane: 'foreign' }) });
    // A worker's whole standing on the socket: its visits (visit id →
    // the wear it speaks under + the transcript's fingerprint list) and
    // the next visit id. Rebuilt from the journal at warm-up (the
    // ledger's one replay, tapped below), so a restart continues every
    // conversation instead of splitting it; a rebuilt visit's wear is
    // null — unknown, the aging rule: it admits any wear once, then
    // adopts it. The trajectory coordinate itself lives in the ledger.
    type Visit = { wear: string | null; prints: string[] };
    type Plane = { visits: Map<number, Visit>; nextVisit: number };
    const planes = new Map<number, Plane>();
    const planeOf = (id: number): Plane => {
        let held = planes.get(id);
        if (held === undefined) {
            held = { visits: new Map(), nextVisit: 0 };
            planes.set(id, held);
        }
        return held;
    };

    // The turn's fingerprint — the FACE of a message, never its raw
    // bytes: the text it says and the tool ids it carries. A harness
    // re-serializes what it resends (key order, decorations like
    // cache_control), so a byte-digest would split every conversation
    // at the second request; the face survives any lawful resend and
    // still tells two conversations apart.
    const face = (content: any): string =>
        typeof content === 'string'
            ? content
            : Array.isArray(content)
              ? content
                    .map((block: any) =>
                        block?.type === 'text'
                            ? `t:${block.text}`
                            : block?.type === 'tool_use'
                              ? `u:${block.id}`
                              : block?.type === 'tool_result'
                                ? `r:${block.tool_use_id}`
                                : `x:${String(block?.type)}`,
                    )
                    .join('\u0000')
              : String(content ?? '');
    const print = (role: any, content: any) => `${role}\u0000${createHash('sha256').update(face(content)).digest('base64')}`;
    // The request's WEAR — what it speaks under, beside what it says:
    // the system prompt's face and the tool names. Two callers inside
    // one harness (the working loop, its title generator) can say the
    // same opening words; they never wear the same system.
    const wearOf = (request: any): string => {
        const system = Array.isArray(request.system)
            ? request.system.map((block: any) => block?.text ?? '').join(' ')
            : String(request.system ?? '');
        const tools = Array.isArray(request.tools) ? request.tools.map((tool: any) => String(tool?.name ?? '')).sort().join(',') : '';
        return createHash('sha256').update(system).update('\u0000').update(tools).digest('base64');
    };

    // The warm-up — the ledger's one journal replay, tapped for the
    // socket's own state: each guest record rebuilds its visit's
    // transcript fingerprints. Registered BEFORE the first warm (the
    // ledger replays once for every reader); a socket that never serves
    // never replays.
    ledger.tap((record: any) => {
        const held = planeOf(record.agent);
        const visit = typeof record.visit === 'number' ? record.visit : 0;
        if (visit >= held.nextVisit) held.nextVisit = visit + 1;
        let sat = held.visits.get(visit);
        if (sat === undefined) {
            sat = { wear: null, prints: [] }; // the journal holds no wear — unknown, adopted on first match
            held.visits.set(visit, sat);
        }
        sat.prints.push(print(record.role, record.content));
    });

    // A lane is how the transport names the caller: a number is an
    // exact plane id (the composed form, tests included), {name} is the
    // self-wire's own attribution (the /w/<name> path the machine baked
    // into the worker's env), {header} the cooperative x-berry-plane
    // dialect. Anything else is the anonymous plane 0.
    const resolve = async (lane: any): Promise<{ id: number; name: string | null }> => {
        await ledger.warm();
        if (typeof lane === 'number') return { id: lane, name: null };
        if (typeof lane?.name === 'string' && lane.name !== '') {
            const name = lane.name.slice(0, 120);
            return { id: await ledger.grant(name), name };
        }
        const worker = header(lane?.header);
        if (worker === 0) return { id: 0, name: null };
        // the header dialect's reserved spelling — '#N' can never
        // collide with a path name (the route decodes past '/w/', and
        // a URL fragment never reaches a path)
        return { id: await ledger.grant(`#${-1 - worker}`, worker), name: null };
    };
    const header = (value: any): number => {
        const raw = Array.isArray(value) ? value[0] : value;
        if (typeof raw !== 'string' || !/^\d{1,9}$/.test(raw)) return 0;
        return -1 - Number(raw);
    };

    // Awaited, but a store fault never fails the call: a degraded
    // archive is the machine's canon (§5 — said on the exhaust), yet a
    // HEALTHY archive holds the trajectory BEFORE the reply leaves —
    // the door's durability promise.
    //
    // Every foreign record is stamped in STRUCTURE (§8), so no reader
    // re-derives what the plane is from prose:
    //   `guest`  — this is a tenancy log the machine WITNESSED, never a
    //              native life its driver computed.
    //   `visit`  — which of the worker's conversations this turn belongs
    //              to (the demultiplex above): the window's chat key.
    //   `bare`   — the request offered the model NO doors (no tools): a
    //              side computation's usual dress (a title generator, a
    //              probe), where a working conversation carries its
    //              toolset. The planes rail reads it to keep side-calls
    //              off the chat list (an aside, not a conversation).
    //   `model`  — which model actually spoke an assistant burst (§15):
    //              the completion is the ONE thing the machine vouches
    //              for, and it must degrade truthfully across a swap.
    //   `letter` — a foreign USER turn's prose is OUTSIDE bytes (§6): it
    //              rides as an EXTERNAL letter (crossing.ts trustOf), so
    //              a window never draws the harness's prompt as the
    //              operator's own bare line — the provenance the machine
    //              would otherwise be forging. A turn with no prose (a
    //              tool_result only) carries no letter and pairs with its
    //              tool_use like any crossing block.
    const hasText = (content: any) =>
        typeof content === 'string' ? content !== '' : Array.isArray(content) && content.some((block: any) => block?.type === 'text');
    // A CONTEXT turn the harness resent, journaled once as its suffix
    // first crosses. A USER turn's prose is an external letter (§6); an
    // assistant turn HERE is context the harness carried, NOT a burst the
    // machine produced — so it takes no model stamp (§15 stamps only the
    // completion the machine actually spoke, below).
    const journalTurn = (plane: number, visit: number, role: any, content: any, bare: boolean) =>
        ledger.append(plane, {
            visit,
            role,
            content,
            ...(bare ? { bare: true } : {}),
            ...(role === 'user' && hasText(content) ? { letter: { via: 'guest', from: 'harness' } } : {}),
        });
    // The BURST the machine just produced — the one line it vouches for,
    // stamped with the model that actually spoke it (§15).
    const journalBurst = (plane: number, visit: number, content: any, bare: boolean) =>
        ledger.append(plane, { visit, role: 'assistant', content, ...(bare ? { bare: true } : {}), ...(model?.id !== undefined ? { model: model.id } : {}) });

    return {
        // One Messages call: match the visit, journal the delta, forward,
        // journal the reply. Returns the reply — the transport (the
        // server) owns the wire shapes. `lane` names the caller (see
        // resolve above).
        async complete(request: any, onToken: any, lane: any = undefined) {
            // THE COOPERATIVE LANE (RESIDENT §D): {agent} names a NATIVE
            // context, and the doors execute MACHINE-SIDE inside the
            // socket's own loop (the injected door lane — the session's
            // socketTurn): the machine dresses the request, runs the
            // bursts, dispatches every door and lands the results on the
            // agent's own M; the caller's body carries no dispatch
            // table. The request's trailing user message is the wake
            // line; the machine-held M is the one authoritative context
            // (the shipped harness is stateless — RESIDENT §C). Nothing
            // lands on a guest plane: a native context IS the journal.
            if (typeof lane?.agent === 'number' && doors !== undefined) {
                const tail = (Array.isArray(request.messages) ? request.messages : []).at(-1);
                const wake = tail?.role === 'user' ? tail.content : null;
                const reply = await doors.turn(lane.agent, wake, onToken);
                if (reply === null) return { content: [], stop_reason: 'end_turn' };
                return { content: reply.content, stop_reason: reply.stop_reason === 'preempted' ? 'end_turn' : reply.stop_reason };
            }
            const { id, name } = await resolve(lane);
            const held = planeOf(id);
            const messages = Array.isArray(request.messages) ? request.messages : [];
            const prints = messages.map((message: any) => print(message.role, message.content));
            const wear = wearOf(request);
            // The visit this request belongs to: containment, with the
            // EXTENDING match preferred — a request that carries a whole
            // recorded transcript plus news continues that visit, and
            // that containment is evidence enough on its own (a harness
            // may redress its system mid-conversation — workspace state
            // rides there — so wear never breaks an extending match). A
            // request that is itself a prefix of a recorded transcript
            // reads as a retry ONLY in the lost-reply shape (the
            // transcript exceeds it by exactly the one burst the harness
            // never received) AND under the SAME WEAR — there content
            // alone cannot tell a retry from a verbatim-quoting
            // side-call, and the system it speaks under is the one
            // remaining witness. No containment opens a NEW visit.
            let visit: number | null = null;
            let matched = 0;
            let extending = false;
            for (const [candidate, sat] of held.visits) {
                const transcript = sat.prints;
                const bound = Math.min(transcript.length, prints.length);
                let same = 0;
                while (same < bound && transcript[same] === prints[same]) same += 1;
                if (same !== bound || same === 0) continue;
                const extend = same === transcript.length;
                if (!extend && (transcript.length !== prints.length + 1 || (sat.wear !== null && sat.wear !== wear))) continue;
                if (visit === null || (extend && !extending) || (extend === extending && same > matched)) {
                    visit = candidate;
                    matched = same;
                    extending = extend;
                }
            }
            if (visit === null) {
                visit = held.nextVisit++;
                matched = 0;
            }
            // Only the suffix is news; the matched prefix is already on
            // the journal. The transcript then BECOMES the request (a
            // shorter resend truncates it — the harness's own context is
            // the conversation's truth, and the dropped tail stays in the
            // journal it already reached); the visit adopts the request's
            // wear either way (a rebuilt null learns it here).
            const bare = !Array.isArray(request.tools) || request.tools.length === 0;
            for (const message of messages.slice(matched)) await journalTurn(id, visit, message.role, message.content, bare);
            held.visits.set(visit, { wear, prints });

            const system = Array.isArray(request.system)
                ? request.system.map((block: any) => block.text ?? '')
                : request.system;
            const reply = await model.complete(messages, {
                system,
                tools: request.tools,
                onToken,
            });
            await journalBurst(id, visit, reply.content, bare);
            held.visits.get(visit)?.prints.push(print('assistant', reply.content));
            log?.emit('info', 'harness', {
                asked: request.model,
                answered: model.id,
                plane: id,
                visit,
                messages: messages.length,
                stop: reply.stop_reason,
            });
            // The pulse — the socket's own glass: a window watching the
            // planes rail refreshes on it instead of polling the journal.
            // Fire-and-forget; a broken listener is exhaust, never a fault.
            try {
                on?.({ plane: id, ...(name !== null ? { name } : {}), visit });
            } catch {
                /* exhaust */
            }
            return reply;
        },

        // The header dialect's preferred mapping, kept as the pure form
        // (tests pin it): worker N → -1-N, absent or malformed → 0. The
        // allocator honors these exact ids while they are free; a taken
        // id moves the worker to the nearest ungranted one — recorded
        // either way, so the map never forks.
        plane(value: any) {
            return header(value);
        },

        // The protocol's envelope for a completed reply.
        envelope(request: any, reply: any) {
            const stop = reply.stop_reason === 'preempted' ? 'end_turn' : reply.stop_reason;
            return {
                id: `msg_${randomBytes(12).toString('hex')}`,
                type: 'message',
                role: 'assistant',
                model: request.model ?? model.id,
                content: reply.content,
                stop_reason: stop,
                stop_sequence: null,
                usage: {
                    // the meter's estimate, honestly — the exact count
                    // lives with the provider; harnesses read this for
                    // display, not for billing
                    input_tokens: (request.messages ?? []).reduce((n: any, m: any) => n + cost(meter, m.content), 0),
                    output_tokens: cost(meter, reply.content),
                },
            };
        },

        // The OpenAI FACE — the harness socket's second wire. A foreign
        // harness on the OpenAI format is decoded into the machine's block
        // dialect (the shape `complete` already takes), forwarded to the
        // machine's OWN model, and the reply encoded back into an OpenAI
        // completion. The harness runs on the provider and model the
        // MACHINE is mounted with, whatever it asked for — interception,
        // not cooperation. The wire echoes the requested model id
        // (cosmetic, so a strict client is content); the model that
        // actually spoke is stamped on the journal (§15).
        decodeOpenAI(body: any) {
            return fromOpenAIRequest(body);
        },
        openaiEnvelope(request: any, reply: any) {
            const { message, finish_reason } = toOpenAIMessage(reply);
            const prompt = (request.messages ?? []).reduce((n: any, m: any) => n + cost(meter, m.content), 0);
            const completion = cost(meter, reply.content);
            return {
                id: `chatcmpl-${randomBytes(12).toString('hex')}`,
                object: 'chat.completion',
                created: Math.floor(clock.now() / 1000),
                model: request.model ?? model.id,
                choices: [{ index: 0, message, finish_reason, logprobs: null }],
                // display-only, like the Anthropic envelope's — the bill is
                // the gateway's, downstream of the mounted model
                usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion },
            };
        },
    };
}
