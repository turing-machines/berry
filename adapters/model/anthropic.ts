import Anthropic from '@anthropic-ai/sdk';
import { WIRE, type Wire } from './config.ts';

// The Anthropic Messages wire — the machine's OWN block dialect, so
// this adapter translates nothing: M's blocks are the request's.
// Constructed on first use: the SDK demands a key at construction,
// and a machine routed elsewhere never needs this side at all.
// maxRetries stays 0 — seam #4 owns the retry story and its diary
// (the openrouter wire's rule, held on BOTH wires: SDK retries under
// the seam's own ladder would multiply attempts, ~15 per burst under
// a provider 429). The per-attempt timeout means a hung wire dies
// into a retry instead of hanging a burst (WIRE_TIMEOUT_MS, 8 min).
let client;
// exported for the tests — the retry rule is a wall worth pinning
export const anthropicClient = () =>
    (client ??= new Anthropic({
        maxRetries: 0,
        timeout: Number(process.env.WIRE_TIMEOUT_MS ?? 8 * 60_000),
    }));

function toBlocks(content: any) {
    return typeof content === 'string'
        ? [{ type: 'text', text: content }]
        : content.map((block: any) => ({ ...block }));
}

// M's messages are the machine's truth; the API's messages are a
// view over them (same-author neighbours merged, prefill trimmed).
// Exported for the tests: a pure function, the one bend worth pinning.
export function toMessages(m: any) {
    const messages = [];
    for (const { role, content } of m) {
        if (typeof content === 'string' && content === '') continue;
        const blocks = toBlocks(content);
        if (blocks.length === 0) continue;
        const last = messages[messages.length - 1];
        if (last && last.role === role) {
            last.content.push(...blocks);
        } else {
            messages.push({ role, content: blocks });
        }
    }
    const lastMessage = messages[messages.length - 1];
    if (!lastMessage) return messages; // an all-empty M: nothing to trim or cache; the API reports the empty request
    const lastBlock = lastMessage.content[lastMessage.content.length - 1];
    if (lastMessage.role === 'assistant' && lastBlock.type === 'text') {
        lastBlock.text = lastBlock.text.trimEnd(); // API rule for prefill
    }
    // One cache breakpoint at M's end: every burst re-reads the same
    // prefix, so the provider serves it from cache instead of reprocessing.
    lastBlock.cache_control = { type: 'ephemeral' };
    return messages;
}

export async function anthropic(m: any, systemBlocks: any, tools: any, onToken: any, onAsk: any, signal: any, wire: Wire = WIRE, onThinking?: any) {
    const stream = anthropicClient().messages.stream(
        {
            model: wire.model,
            max_tokens: wire.budget,
            temperature: wire.temperature,
            ...(systemBlocks.length > 0 && { system: systemBlocks }),
            ...(tools && { tools }),
            messages: toMessages(m),
        },
        { signal },
    );
    let emitted = '';
    try {
        for await (const event of stream) {
            if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
                emitted += event.delta.text;
                onToken?.(event.delta.text);
            }
            // the REASONING stream (thinking_delta) — heard, never
            // returned: a reasoning model speaks for the long quiet
            // stretch before its answer, and dropping these deltas is
            // the frozen-window silence the port's onThinking ends
            if (event.type === 'content_block_delta' && (event.delta as any).type === 'thinking_delta') {
                onThinking?.((event.delta as any).thinking ?? '');
            }
            // the ask's first witness (core/model onAsk): the tool_use
            // block opens with its NAME — said the moment it forms, so
            // a window shows WHICH door while the input composes
            if (event.type === 'content_block_start' && (event.content_block as any)?.type === 'tool_use') {
                onAsk?.((event.content_block as any).name);
            }
        }
        return await stream.finalMessage();
    } catch (err: any) {
        if (signal?.aborted) {
            return {
                content: emitted ? [{ type: 'text', text: emitted }] : [],
                stop_reason: 'preempted',
            };
        }
        throw err;
    }
}

