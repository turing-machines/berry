import { randomBytes } from 'node:crypto';
import { cost } from '../core/meter/index.ts';
import { systemClock } from '../adapters/clock-system/index.ts';

// The harness socket — the strategic door: ANY harness (Claude Code,
// a home-grown loop) points its ANTHROPIC_BASE_URL here and its whole
// life starts flowing through the platform's state layer. The harness
// keeps its loop; the machine keeps the TRUTH: every request's new
// messages and every reply are journaled as foreign trajectory
// (MESSAGE records under agent 0 — the foreign plane: no agent ever
// wakes there, the ledger and the shredder reach it like everything
// else), and the call is forwarded to the mounted model — which,
// through MODEL_URL, may itself be any wire. Durable, shreddable,
// accountable sessions for harnesses that have none — memory fusion
// (pins into foreign requests) is the next floor, and the trajectory
// this door captures is exactly what that floor will feed on.
//
// The dialect needs no translation: the Anthropic Messages shape IS
// the machine's own block dialect (M stores these blocks). The socket
// parses the envelope, journals the delta, forwards, and speaks the
// protocol's event stream back.
export function openHarness({ model, store, meter, log, clock = systemClock }: { model?: any; store?: any; meter?: any; log?: any; clock?: any }) {
    let seen = 0; // the delta cursor: how many foreign messages are already on the journal
    let seq = 0; // the foreign plane's own coordinates, negative-free and machine-disjoint by agent

    // Awaited, but a store fault never fails the call: a degraded
    // archive is the machine's canon (§5 — said on the exhaust), yet a
    // HEALTHY archive holds the trajectory BEFORE the reply leaves —
    // the door's durability promise.
    const journal = (role: any, content: any) =>
        store?.append({ kind: 'message', agent: 0, seq: ++seq, at: clock.now(), role, content }).catch(() => {
            log?.emit('warn', 'store-down', { kind: 'message', plane: 'foreign' });
        }) ?? Promise.resolve();

    return {
        // One Messages call: journal the delta, forward, journal the
        // reply. Returns { message, streamed } — the transport (the
        // server) owns the wire shapes.
        async complete(request: any, onToken: any) {
            const messages = Array.isArray(request.messages) ? request.messages : [];
            // The harness resends its whole context; only the suffix is
            // news. A harness that COMPACTED its own context (shorter
            // than what we saw) restarts the cursor — duplicates are the
            // honest price of a foreign context manager; the journal
            // stays append-only either way.
            if (messages.length < seen) seen = 0;
            for (const message of messages.slice(seen)) await journal(message.role, message.content);
            seen = messages.length;

            const system = Array.isArray(request.system)
                ? request.system.map((block: any) => block.text ?? '')
                : request.system;
            const reply = await model.complete(messages, {
                system,
                tools: request.tools,
                onToken,
            });
            await journal('assistant', reply.content);
            seen += 1; // the reply is part of the context the harness will resend
            log?.emit('info', 'harness', {
                asked: request.model,
                answered: model.id,
                messages: messages.length,
                stop: reply.stop_reason,
            });
            return reply;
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
    };
}
