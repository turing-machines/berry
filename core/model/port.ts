// The model PORT — the model's contract (CANON §9: a future Rust
// trait). The machine speaks ONE block dialect (the Anthropic messages
// shape — M stores these blocks); every vendor translates at its own
// wire, never here. Implementations: adapters/model/* (anthropic — the
// native dialect, openrouter — the driver-rule wire, stub — the
// deterministic offline model); adapters/model/llm.ts routes by
// model id and owns seam #4 (the retry story).

import type { Store } from '../store/index.ts';

export type Block =
    | { type: 'text'; text: string }
    | { type: 'tool_use'; id: string; name: string; input: object }
    | { type: 'tool_result'; tool_use_id: string; content: unknown };

export interface ModelMessage {
    role: 'user' | 'assistant';
    content: string | Block[];
}

export interface ModelReply {
    /** the burst's blocks, text and tool_use */
    content: Block[];
    /**
     * who ended the burst: the model, the cap, an ask, or the machine's
     * own abort between micro-ticks
     */
    stop_reason: 'end_turn' | 'max_tokens' | 'tool_use' | 'preempted';
}

export interface ModelOptions {
    system?: string | string[];
    tools?: object[];
    onToken?: (token: string) => void;
    /**
     * The ASK's first witness: fired the moment the stream shows a
     * tool_use block FORMING — its name arrives at the block's start,
     * long before its input finishes composing (a large input is the
     * burst's longest silent stretch: no text tokens flow while the
     * model types it, and a window with no signal reads as frozen).
     * A HINT for the glass, never mechanics: dispatch still reads the
     * completed blocks alone. Best-effort per adapter; may fire more
     * than once per name — listeners dedupe.
     */
    onAsk?: (name: string) => void;
    onRetry?: (attempt: number, wait: number, err: unknown) => void;
    // The model's REASONING stream, when the hardware has one — deltas
    // of thinking as they flow, never part of the returned message and
    // never landed on M. The wire's whole voice is observable (§5 on
    // the live wire): a reasoning model is SPEAKING for the long quiet
    // stretch before its answer, and a caller who hears it can show
    // the work instead of a frozen window.
    onThinking?: (delta: string) => void;
    signal?: AbortSignal;
    blobs?: Store;
}

// One burst's whole act, as a function shape: read the window, emit the
// continuation.
export type Complete = (m: ModelMessage[], opts?: ModelOptions) => Promise<ModelReply>;

// The MODEL — the injectable hardware the composition root passes to
// the Machine: id keys derivations, budget is the told limit, complete
// is the burst.
//
// The model is NOT the processor — the machine is. The model is rented
// hardware, conjured per burst and holding nothing between calls: it
// reads the assembled window and emits the continuation, and that is
// its whole employment. Everything that computes — the micro-tick loop,
// the register assembly at every boundary (S, T, M), the doors, the
// memory and its addressing, the walls, the boundary sampling — is the
// machine around it (burst.ts: the machine's computational power lives
// in the loop, not in the model). Hence `Model`, never `Processor` — that
// name would promote the hired part to the whole.
export interface Model {
    id: string;
    budget: number;
    complete: Complete;
}
