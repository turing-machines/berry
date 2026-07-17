import { rehydrateRequest, WIRE_MEDIA_BUDGET } from '../../core/blob/index.ts';
import { stub } from './stub.ts';
import { anthropic } from './anthropic.ts';
import { openrouter, openrouterCarries } from './openrouter.ts';
import { WIRE, type Wire } from './config.ts';
import type { ModelMessage, ModelOptions } from '../../core/model/index.ts';

// The model: llm(M) -> token, token, ... , stop.
// Formally it is a finite control, the same kind of object as a Turing
// machine's head — a bounded-context, fixed-precision model has a finite
// configuration space (one forward pass sits in uniform TC0). What differs
// is degree, not kind: the control is enormous and learned. The machine's
// power does not live here; it lives in the append loop (see machine.ts).
//
// Stochasticity is an incidental decoding configuration, not architecture:
// every universality construction runs the model greedily. So the machine's
// default is TEMPERATURE=0 — a deterministic model; set TEMPERATURE>0 to
// re-enable sampling as an explicit choice.
//
// Implementation seam #1: the request is a register space serialized
// onto one physical token sequence — S the system register (the
// agent's system prompt), T the tools (the descriptor table), M the
// messages — sorted by volatility, which is what the
// cache breakpoints ride (see README, "The register space"). Within M,
// message author tags map onto API roles ('assistant' = the model, 'user' =
// the rest). Two mechanical bends: consecutive same-author messages
// merge into one API message (the API expects role alternation), and a trailing
// assistant text is passed as a prefill — the model literally continues
// its own last message.
//
// Implementation seam #2: we do not re-call the API per token —
// autoregressive decoding inside the model server already IS the
// micro-tick loop (each token is conditioned on the context plus all
// tokens emitted so far). Streaming just lets us watch M grow.
// The model is swappable hardware: the machine speaks one block dialect
// (the Anthropic messages shape — M stores these blocks), and any
// other provider is adapted at this seam. Model ids containing '/' are
// OpenRouter ids (vendor/model, their own canon) and route through the
// OpenRouter adapter below; anything else is a native Anthropic id.
// Constructed on first use: the SDK demands a key at construction, and
// an OpenRouter-routed machine (or a test importing this module) never
// needs the Anthropic side at all.
// The vendors live one file each (config.ts the shared truth,
// anthropic.ts the native dialect, openrouter.ts the driver-rule
// wire, stub.ts the offline model); this file is the ROUTER —
// dispatch by model id plus seam #4, the retry story.
export { MODEL, BURST_BUDGET } from './config.ts';
export { toMessages } from './anthropic.ts';

// Implementation seam #4: the wire is not the machine. A transient
// transport fault — connection reset, gateway hiccup, rate pause — is
// a bus error, not machine state: a faulted burst appended nothing
// (any prefix of M is coherent), so the adapter re-issues the
// same instruction with bounded exponential backoff, the way a bus
// controller retries beneath the machine's operations. A mid-stream fault re-streams the
// burst from the top — TX may show a prefix twice, but M never
// saw it: only a completed burst lands. Non-transient errors still
// throw, and a preemption is never retried — the abort is the
// machine's own act, not a fault.
const RETRIES = 5;
// Exported pure: the classification and the pacing are the adapter's
// real protection against a flaky provider — the suite pins them
// without a wall-clock in the loop.
export function transient(err: any) {
    const code = err?.cause?.code ?? err?.code;
    if (typeof code === 'string' && /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EAI_AGAIN|UND_ERR)/.test(code)) {
        return true;
    }
    const status = err?.status;
    if (status === 429 || (typeof status === 'number' && status >= 500)) return true;
    // 'timed out' is the SDK's per-attempt deadline firing — the patient
    // dispatcher's whole point is that it dies INTO this retry.
    return /fetch failed|connection error|timed out/i.test(err?.message ?? '');
}

// The pause before a re-issue. The provider's own Retry-After wins when
// it speaks (seconds or an HTTP date — both wire forms are live; SDK
// errors carry the response headers as a Headers or a plain record),
// else exponential backoff with JITTER — parallel bursts that faulted
// together must not retry in step, or the herd re-arrives as one wave
// and trips the same 429 again. Clamped either way: a Retry-After past
// the cap would hang a burst on one provider's opinion.
// The wire's lanes — the process-wide concurrency wall (EMBED_LANES'
// sibling, at the model wire): a pod hosts many machines and each
// machine many agents, and with no lane wall a burst storm opens
// 32·N provider sockets at once from one event loop. WIRE_LANES
// bounds the IN-FLIGHT attempts per process; a queued burst waits its
// turn (FIFO), a preemption leaves the queue at once, and a retry's
// backoff waits OUTSIDE the lane — a stalled burst never holds a slot
// it is not using. 0/unset = unbounded (the self-host default; fleet
// pods set the dial). Exported pure — the suite pins the gate without
// a wall-clock in the loop.
export function laneGate(limit: () => number) {
    let inFlight = 0;
    const waiting: Array<() => boolean> = [];
    return {
        held: () => inFlight,
        // resolves true when a lane is held (must be vacated), false
        // when the wall is disarmed; rejects on a preemption in queue
        acquire(signal?: any): Promise<boolean> {
            const lanes = limit();
            if (!Number.isFinite(lanes) || lanes <= 0) return Promise.resolve(false);
            if (inFlight < lanes) {
                inFlight += 1;
                return Promise.resolve(true);
            }
            return new Promise<boolean>((resolve, reject) => {
                let done = false;
                const take = () => {
                    if (done) return false;
                    done = true;
                    signal?.removeEventListener?.('abort', abort);
                    inFlight += 1;
                    resolve(true);
                    return true;
                };
                const abort = () => {
                    if (done) return;
                    done = true;
                    reject(Object.assign(new Error('preempted while queued for a wire lane'), { name: 'AbortError' }));
                };
                signal?.addEventListener?.('abort', abort, { once: true });
                waiting.push(take);
            });
        },
        vacate() {
            inFlight -= 1;
            while (waiting.length > 0) {
                if (waiting.shift()!()) return; // handed to exactly one live waiter
            }
        },
    };
}
const lanes = laneGate(() => Number(process.env.WIRE_LANES ?? 0));

const RETRY_CAP = 60_000;
export function retryDelay(attempt: number, err: any, random: () => number = Math.random) {
    const headers = err?.headers;
    const said = typeof headers?.get === 'function' ? headers.get('retry-after') : headers?.['retry-after'];
    if (said != null && said !== '') {
        const seconds = Number(said);
        const wait = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(String(said)) - Date.now();
        if (Number.isFinite(wait)) return Math.min(Math.max(wait, 0), RETRY_CAP);
    }
    const backoff = 500 * 2 ** attempt;
    return Math.min(backoff / 2 + random() * (backoff / 2), RETRY_CAP);
}

// One burst at the API boundary. Streams text tokens to onToken as M grows,
// then returns the final assistant message: its content blocks (text and
// tool_use) and stop_reason — who ended the burst.
//
// The optional system is the S register: a
// string or an array of texts, one block each, sorted by volatility by
// the caller. None of it is M — nothing M-sized lands there; each
// block gets its own cache breakpoint.
// The optional tools are typed request channels the model may end a burst
// with (see core/recall.ts, core/registry.ts). The optional signal is the
// preemption line: aborting it cuts the burst between micro-ticks — safe
// by the ratchet, any prefix of M is a coherent state — and the
// emitted prefix is returned as a cut message with stop_reason 'preempted'.
// The optional onRetry(attempt, wait, err) reports each seam-#4 re-issue
// so a window can render the stall.
export async function llm(m: ModelMessage[], { system, tools, onToken, onAsk, onRetry, onThinking, signal, blobs, wire = WIRE }: ModelOptions & { wire?: Wire } = {}) {
    const systemBlocks = (Array.isArray(system) ? system : system ? [system] : []).map(text => ({
        type: 'text',
        text,
        cache_control: { type: 'ephemeral' },
    }));
    // The wire is where refs become bytes again (the blob plane's
    // rehydrate seam): M and the journal carry references; only the
    // request carries the payload. blobs is the archive's get door;
    // absent, ref blocks degrade to text notes.
    // WHAT crosses is the ROUTE's own capability: OpenRouter answers
    // from its model card (openrouterCarries — a video-capable model
    // sees the video, a text-only one sees the label); the Anthropic
    // dialect takes the table's floor (image + pdf, the default).
    // HOW MUCH crosses is the request's media budget (rehydrateRequest,
    // one pass over the whole request: each unique address fetched once,
    // admitted newest-first, the overflow said in place) — WIRE_MEDIA_MAX
    // (MB) is the operator's override on the adapter's surface.
    // Routing is the wire's own fact: 'stub' mounts the offline
    // model, a url or a vendor/model id routes OpenAI-dialect,
    // anything else is a native Anthropic id.
    const stubbed = wire.model === 'stub';
    const routed = !stubbed && (wire.url !== null || wire.model.includes('/'));
    const carries = routed ? await openrouterCarries(wire) : undefined;
    const budget = process.env.WIRE_MEDIA_MAX ? Number(process.env.WIRE_MEDIA_MAX) * 1024 * 1024 : WIRE_MEDIA_BUDGET;
    const request = await rehydrateRequest(m, blobs, { ...(carries ? { carries } : {}), budget });
    for (let attempt = 0; ; attempt++) {
        // the lane is held for the attempt alone — the backoff below
        // waits outside it, so a stalled burst never parks a slot
        const held = await lanes.acquire(signal);
        let faulted: any;
        try {
            // MODEL=stub — the deterministic offline model (model-stub.ts):
            // the machine's unit-test model, dispatched like any vendor.
            return stubbed
                ? await stub(request, systemBlocks, tools, onToken, onAsk)
                : routed
                  ? await openrouter(request, systemBlocks, tools, onToken, onAsk, signal, wire, onThinking)
                  : await anthropic(request, systemBlocks, tools, onToken, onAsk, signal, wire, onThinking);
        } catch (err: any) {
            faulted = err;
        } finally {
            if (held) lanes.vacate();
        }
        if (signal?.aborted || attempt >= RETRIES || !transient(faulted)) throw faulted;
        const wait = retryDelay(attempt, faulted);
        onRetry?.(attempt, wait, faulted);
        await new Promise(resolve => setTimeout(resolve, wait));
    }
}

