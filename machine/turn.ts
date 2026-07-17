import { burst } from './burst.ts';
import { knob } from './policy.ts';
import { wireTools, dispatch } from './doors.ts';
import { pin, sentry, crossingNote } from './pin.ts';
import { snapshot } from './compacting.ts';
import { noteOf } from './crossing.ts';
import { asks } from '../core/registry/index.ts';
import { modality, parseLabels } from '../core/blob/index.ts';
import { FAULT } from '../core/store/index.ts';
import type { DriverCtx } from './ctx.ts';

// THE SOCKET TURN (docs/RESIDENT.md §D: doors ride the mind socket) —
// ONE computation of a native agent, run inside the machine when a
// cooperative harness asks the mind socket for a completion: the reflex
// riders dress the request, the burst runs, a burst ending in door
// tool_use dispatches through the SAME dispatch() the doors have always
// had, the results land on the agent's own context, and the loop
// re-calls until the computation rests. The harness body that asked
// carries no dispatch table — this is what makes the shipped harness
// thin, and the same seam that can later lend doors to any harness.
//
// A PARALLEL PATH beside the native driver loop (machine/driver.ts)
// while both stand: the driver owns the wait point, the mailbox and the
// park; this organ owns exactly the computation between two rests. The
// wait-point machinery is deliberately absent here — a socket turn is
// asked BY a wake (the harness body stood on new mail), so there is
// nothing to wait for; the body's exit is the park. The two paths
// share every organ they compose (burst, doors, riders, compaction),
// so behavior cannot fork between them.
export async function socketTurn(ctx: DriverCtx, agent: any, { onToken }: { onToken?: (token: string) => void } = {}) {
    const { COMPACT_THRESHOLD, CONTEXT_WINDOW, PIN = true } = ctx.policy;
    const TURNS = knob(ctx.policy, 'TURNS');
    let spent = 0;
    let last: any = null;
    while (true) {
        if (agent.exited || ctx.down()) break;
        // owed-ness read WHOLLY from the carrier (the driver's own
        // predicate): a trailing user message owes an answer, a
        // budget-cut assistant line owes its continuation.
        const tail = agent.m.read().at(-1);
        const owed = tail?.role === 'user' || (tail?.role === 'assistant' && tail?.meta?.stop === 'max_tokens');
        if (!owed) break;
        // the turn wall (§11.1) holds on this path too: the budget is
        // per computation, and the unanswered tail stays owed — the
        // next wake continues it with a fresh budget
        if (TURNS > 0 && spent >= TURNS) {
            ctx.on('turns', { agent: agent.id, spent });
            break;
        }
        const system = ctx.system(agent);
        const tools = wireTools(ctx, agent);
        ctx.on('instr', { agent: agent.id });
        // the three reflex riders share the request seam (CANON §6),
        // exactly as on the native loop
        const guard = sentry(ctx, agent);
        const crossed = crossingNote(ctx, agent);
        const pinned = PIN ? await pin(ctx, agent) : null;
        const rider = [guard, crossed, pinned].filter(Boolean).join('\n\n') || null;
        // the burst's own liveness pulse — parity with the native loop:
        // a window watching this computation reads the same throttled
        // `working` glass while the wire is quiet
        const burstStarted = Date.now();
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
                    onToken?.(String(token));
                },
                {
                    system,
                    tools,
                    blobs: ctx.store,
                    onAsk: (name: any) => ctx.on('ask', { agent: agent.id, name }),
                    onRetry: (attempt: any, wait: any) => ctx.on('retry', { agent: agent.id, attempt, wait }),
                    onThinking: (delta: any) => {
                        flow.thinking += String(delta).length;
                    },
                    ...(rider === null ? {} : { pin: rider }),
                },
            );
        } catch (err: any) {
            // the model refused past the adapter's retries — journaled
            // and said like the native loop's burst-fault, then handed
            // to the wire: the socket's caller hears the fault in the
            // protocol's own error shape, and the turn stays owed.
            clearInterval(pulse);
            const said = String(err?.message ?? err);
            ctx.journal({ kind: FAULT, agent: agent.id, seq: ctx.tick(), message: said });
            ctx.on('burst-fault', { agent: agent.id, message: said });
            throw err;
        }
        clearInterval(pulse); // the pulse lives exactly one burst
        spent += 1;
        last = message;
        const spoke =
            typeof message.content === 'string'
                ? message.content
                : Array.isArray(message.content)
                  ? message.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('')
                  : '';
        const note = noteOf(spoke);
        const shown = parseLabels(spoke);
        ctx.on('boundary', {
            agent: agent.id,
            stop: message.stop_reason,
            size: agent.m.size,
            episodes: ctx.memory.count,
            bindings: ctx.registry.count,
            agents: ctx.agents.size,
            ...(note !== null ? { note } : {}),
            ...(shown.length > 0 ? { media: shown } : {}),
        });
        if (message.stop_reason === 'max_tokens') ctx.on('cut', { agent: agent.id });
        const called = asks(message);
        // the doors — dispatched machine-side, the driver's own seam: a
        // door that throws lands its fault verbatim as the tool_result
        // (bus error of its subsystem, never machine death)
        const delivery: any[] = [];
        for (const ask of called) {
            ctx.on('ask', { agent: agent.id, name: ask.name });
            try {
                const answered = await dispatch(ctx, agent, ask, message.stop_reason === 'max_tokens');
                delivery.push(...answered);
                const spoken = answered.find((block: any) => block.type === 'tool_result')?.content;
                if (typeof spoken === 'string') {
                    const media: any[] = [];
                    const seen = new Set();
                    const carried = answered
                        .filter((block: any) => typeof block.ref === 'string' && modality(block.media_type).play)
                        .map((block: any) => ({ ref: block.ref, media_type: block.media_type }));
                    for (const named of [...carried, ...parseLabels(spoken)]) {
                        if (seen.has(named.ref)) continue;
                        seen.add(named.ref);
                        media.push(named);
                    }
                    ctx.on('op', { agent: agent.id, name: ask.name, input: ask.input ?? {}, content: spoken, ...(media.length > 0 ? { media } : {}) });
                }
            } catch (err: any) {
                const said = String(err?.message ?? err);
                ctx.on('door-fault', { agent: agent.id, door: ask.name, message: said });
                delivery.push({
                    type: 'tool_result',
                    tool_use_id: ask.id,
                    content: `[${ask.name} faulted: ${said} — the door failed, not the machine; adjust and try again, or tell the user what broke]`,
                });
            }
        }
        if (delivery.length > 0) {
            agent.m.append('user', [
                ...delivery.filter(block => block.type === 'tool_result'),
                ...delivery.filter(block => block.type !== 'tool_result'),
            ]);
        }
        if (agent.exited) break;
        // the compaction policy samples at every boundary, this path too
        const wants = agent.compactAsked || agent.m.size > COMPACT_THRESHOLD;
        agent.compactAsked = false;
        if (wants && !agent.compacting && !ctx.down()) snapshot(ctx, agent);
        if (agent.m.size > CONTEXT_WINDOW && agent.compacting) {
            ctx.on('stall', { agent: agent.id, size: agent.m.size });
            await agent.compacting.settled;
        }
    }
    return last;
}
