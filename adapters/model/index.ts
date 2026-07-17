export { MODEL, BURST_BUDGET, toMessages, llm, transient, retryDelay, laneGate } from './llm.ts';
export { anthropicClient } from './anthropic.ts'; // for the tests — the retry rule is a wall worth pinning
export { toOpenAI, fromOpenAI, fromOpenAIRequest, toOpenAIMessage } from './openrouter.ts'; // the OpenRouter translation, pure both ways (outbound) + the inbound OpenAI face for the harness socket — the toMessages precedent, pinned in tests
export type { Wire } from './config.ts';
import { WIRE, type Wire } from './config.ts';
import { llm as complete } from './llm.ts';

// The MODEL — the injectable hardware (core/model/port.ts): id keys
// derivations, budget is the told limit, complete is the burst. The
// composition root passes this to the Machine; nothing in machine/ ever
// imports a vendor again. The model is not the processor — the machine
// is: this mounts the rented hardware the machine hires per burst
// (hence the export is `model`, never `processor` — that name would
// promote the hired part to the whole).
//
// openModel mounts one for a GIVEN wire — a composition root that
// hosts several machines in one process (cmd/pod.ts) mounts one per
// machine, each with its own model id, key and budget; the default
// export keeps the one-machine convention (env is the wire).
export function openModel(overrides: Partial<Wire> = {}) {
    const named = Object.fromEntries(Object.entries(overrides).filter(([, value]) => value !== undefined && value !== ''));
    const wire: Wire = Object.freeze({ ...WIRE, ...named });
    return Object.freeze({
        id: wire.model,
        budget: wire.budget,
        senses: wire.senses, // the declared abilities beside the id — the device manager's line (§15)
        complete: (m: any, opts: any = {}) => complete(m, { ...opts, wire }),
    });
}
export const model = openModel();
