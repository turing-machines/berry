// The model plane's configuration — one home (the config is part of
// derivation keys, so it has exactly one byte-form of truth). Read at
// import, the composition-root convention: env precedes src imports.
// Exported: the model id is part of every derivation key (CANON §4) —
// the same span projected by a different model is a different compaction.
export const MODEL = process.env.MODEL ?? 'minimax/minimax-m3';
// MODEL_URL mounts ANY OpenAI-compatible wire — a local gateway
// (superagent), vLLM, Ollama, an enterprise proxy: the wire that
// commoditized stays commoditized, and this platform plugs into it
// with one env var. With MODEL_URL set, the OpenAI-dialect adapter
// carries every model id verbatim; without it, ids containing '/'
// route to OpenRouter, anything else to Anthropic native.
export const MODEL_URL = process.env.MODEL_URL ?? null;
export const OPENROUTER = MODEL_URL !== null || MODEL.includes('/');
export const STUB = MODEL === 'stub'; // the offline model — model-stub.ts
// The OpenRouter key may live in a parent .env — the hardware's own
// config, searched upward from this source.
if (OPENROUTER && !process.env.OPENROUTER_API_KEY) {
    for (const p of ['../../.env', '../../../.env', '../../../../.env']) {
        try {
            process.loadEnvFile(new URL(p, import.meta.url).pathname);
        } catch {}
        if (process.env.OPENROUTER_API_KEY) break;
    }
}
// Resolved AFTER the upward .env search — a key captured before the
// search is the empty string
// forever. 'unused' satisfies keyless local wires (Ollama,
// vLLM) whose SDK demands a non-empty credential it will never check.
export const MODEL_KEY = process.env.MODEL_KEY || process.env.OPENROUTER_API_KEY || 'unused';
// Implementation seam #3: max_tokens is mandatory in the API, so every
// burst carries a budget cap over stop — a second, external author of the
// message boundary. On M a budget-cut burst is indistinguishable from
// an honest stop, but the API does report the boundary's author to the
// harness via stop_reason: 'end_turn' — the model finished, 'max_tokens' —
// the cap fired, 'tool_use' — the model ended the burst by asking,
// 'preempted' — the loop cut the burst between micro-ticks (harness
// vocabulary; the API never sees that boundary). Not to
// be confused with the machine's real power dial — the TOTAL number of
// micro-ticks over a computation (0 -> TC0, linear -> at most
// context-sensitive, polynomial -> ~P); this per-burst cap is only a slice
// of that resource plus a cost fuse. Named for what it bounds — one
// burst — so the concept's term "append budget" (the total, the power
// dial) stays uncaptured. APPEND_BUDGET is accepted as a legacy alias.
// The default must fit a bind call carrying a full body: a fuse sized
// below the machine's own calls strangles it — a bind
// cut mid-body retries identically and cuts again, a livelock.
// Exported so the harness can tell the model the number when a call is
// cut: the model adapts to limits it is told, not to limits it hits.
export const BURST_BUDGET = Number(process.env.BURST_BUDGET ?? process.env.APPEND_BUDGET ?? 8192);
export const TEMPERATURE = Number(process.env.TEMPERATURE ?? 0);
// Reasoning is OFF by default on every call: invisible thinking bills as
// output and starves the burst budget (a projection can burn the whole
// cap on reasoning and emit zero visible text — a silently lost compaction).
// The binary toggle is the one knob some models (e.g. MiniMax M3)
// actually honor over OpenRouter — effort/budget knobs are silently
// ignored there (see adapters/model-openrouter two levels up).
// REASONING=on restores the model's own default.
export const REASONING = (process.env.REASONING ?? 'off') === 'off';

// The model's SENSES — a declared hardware fact, like every knob here
// (§15: the resolver is hardware, its identity and its abilities are
// the operator's to state). The machine map is the device manager: a
// model whose senses go unsaid gets guessed, and the guess runs wrong
// both ways (the observed live shape: a vision-capable model deciding
// "I am text-only" and hunting the world for a vision service). The
// default is `vision`: the wire CARRIES image blocks to the model by
// construction (both dialects translate them; lookup puts an image in
// view), and today's mounted models see — an operator running a truly
// blind model sets MODEL_SENSES= (empty) and the map says text alone.
export const SENSES = (process.env.MODEL_SENSES ?? 'vision')
    .split(',')
    .map(sense => sense.trim())
    .filter(sense => sense !== '');


// The wire's whole configuration as ONE value — the same facts the
// consts above hold, carried together so a composition root can mount
// SEVERAL models in one process (cmd/pod.ts), each with its own
// model id, key and budget. The consts stay the one env read; WIRE is
// their frozen sum, and openModel (index.ts) overrides per mount.
export type Wire = {
    model: string;
    url: string | null;
    key: string;
    budget: number;
    temperature: number;
    reasoningOff: boolean;
    senses: readonly string[];
};
export const WIRE: Wire = Object.freeze({
    model: MODEL,
    url: MODEL_URL,
    key: MODEL_KEY,
    budget: BURST_BUDGET,
    temperature: TEMPERATURE,
    reasoningOff: REASONING,
    senses: Object.freeze(SENSES),
});
