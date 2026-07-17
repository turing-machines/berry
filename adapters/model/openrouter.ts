import OpenAI from 'openai';
import { WIRE, type Wire } from './config.ts';

// The OpenRouter wire, by the driver rule: the official OpenAI SDK with
// a baseURL override. maxRetries stays 0 — seam #4 owns the retry story
// and its diary; the per-attempt timeout means a hung wire dies into a
// retry instead of hanging a burst (WIRE_TIMEOUT_MS, default 8 min).
// One client per (url, key) — several machines in one process may
// speak through the same gateway under DIFFERENT keys (cmd/pod.ts).
const clients = new Map<string, OpenAI>();
function openrouterClient(wire: Wire) {
    const slot = `${wire.url ?? ''}|${wire.key}`;
    let held = clients.get(slot);
    if (held === undefined) {
        held = new OpenAI({
            apiKey: wire.key,
            baseURL: wire.url ?? 'https://openrouter.ai/api/v1',
            maxRetries: 0,
            timeout: Number(process.env.WIRE_TIMEOUT_MS ?? 8 * 60_000),
        });
        clients.set(slot, held);
    }
    return held;
}

// The capability card — the embed-http cardOf precedent, at the model
// wire: which INPUT modalities the routed model takes is the PROVIDER's
// own metadata (GET /models → architecture.input_modalities), matched
// once against MODEL and cached for the process. A route that cannot be
// asked (network, an unknown id) degrades to the floor every dialect is
// known to take — text + image. This is what
// lets rehydrate keep a video OUT of a text-only model's request (a
// video_url it cannot take 400s the burst) while a video-capable model
// SEES the video the operator uploaded — capability read from the
// provider, never guessed from a table frozen at authoring time.
const cards = new Map<string, Promise<Set<string>>>();
function inputModalities(wire: Wire) {
    const slot = `${wire.url ?? ''}|${wire.model}`;
    let held = cards.get(slot);
    if (held === undefined) {
        held = (async () => {
            try {
                const res = await fetch(`${wire.url ?? 'https://openrouter.ai/api/v1'}/models`);
                const { data } = (await res.json()) as any;
                const entry = (data ?? []).find((model: any) => model.id === wire.model);
                return new Set<string>(entry?.architecture?.input_modalities ?? ['text', 'image']);
            } catch {
                return new Set<string>(['text', 'image']); // the floor: an unasked card carries what every dialect takes
            }
        })();
        cards.set(slot, held);
    }
    return held;
}

// What THIS route can put on its wire, by media type — the `carries`
// predicate rehydrate applies (core/blob): the card's modalities mapped
// onto the wire forms this dialect actually has. Audio is gated to the
// input_audio format set (wav|mp3 — the OpenAI convention this wire
// speaks); a PDF rides for every model (OpenRouter's own file engine
// parses it upstream of models that cannot).
export async function openrouterCarries(wire: Wire = WIRE) {
    const modalities = await inputModalities(wire);
    return (mediaType: any) => {
        const mt = typeof mediaType === 'string' ? mediaType : '';
        if (mt.startsWith('image/')) return modalities.has('image');
        if (mt.startsWith('video/')) return modalities.has('video');
        if (mt === 'audio/mpeg' || mt === 'audio/wav') return modalities.has('audio');
        if (mt === 'application/pdf') return true;
        return false;
    };
}

// --- The OpenRouter adapter: same model contract, different wire format ---
//
// The machine's truth stays in its own block dialect; toOpenAI
// translates both ways at the boundary (exported pure, the anthropic
// toMessages precedent — the bend worth pinning in tests). Known bends
// of this seam: tool_results ride as role:'tool' messages (that
// format's convention); cache breakpoints have no equivalent (the
// provider caches on its own terms); and the prefill bend degrades — a
// trailing assistant message is answered, not continued, so the seed
// after a compaction reads as the model's previous message rather than
// being extended mid-line. The stop_reason vocabulary maps in
// fromOpenAI below (stop -> end_turn, length -> max_tokens, tool_calls
// -> tool_use — plus the torn rule). MEDIA blocks
// arrive typed by KIND (rehydrate's output) and translate to this
// dialect's parts: image -> image_url, video -> video_url, audio ->
// input_audio (wav|mp3), document -> file (a data-URI pdf) — rehydrate
// already dropped what this route cannot carry (openrouterCarries), so
// no part lands on a model that would 400 it.
export function toOpenAI(m: any, systemBlocks: any) {
    const messages = [];
    const system = systemBlocks.map((block: any) => block.text).join('\n\n');
    if (system) messages.push({ role: 'system', content: system });
    for (const { role, content } of m) {
        if (typeof content === 'string') {
            if (content !== '') messages.push({ role, content });
            continue;
        }
        if (role === 'assistant') {
            const text = content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
            const calls = content
                .filter((b: any) => b.type === 'tool_use')
                .map((b: any) => ({
                    id: b.id,
                    type: 'function',
                    function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) },
                }));
            if (text || calls.length > 0) {
                messages.push({
                    role: 'assistant',
                    ...(text && { content: text }),
                    ...(calls.length > 0 && { tool_calls: calls }),
                });
            }
        } else {
            const parts = [];
            for (const b of content) {
                if (b.type === 'tool_result') {
                    messages.push({ role: 'tool', tool_call_id: b.tool_use_id, content: String(b.content) });
                } else if (b.type === 'text' && b.text !== '') {
                    parts.push({ type: 'text', text: b.text });
                } else if (b.source?.type === 'base64') {
                    const uri = `data:${b.source.media_type};base64,${b.source.data}`;
                    if (b.type === 'image') parts.push({ type: 'image_url', image_url: { url: uri } });
                    else if (b.type === 'video') parts.push({ type: 'video_url', video_url: { url: uri } });
                    else if (b.type === 'audio')
                        parts.push({ type: 'input_audio', input_audio: { data: b.source.data, format: b.source.media_type === 'audio/wav' ? 'wav' : 'mp3' } });
                    else if (b.type === 'document') parts.push({ type: 'file', file: { filename: 'document.pdf', file_data: uri } });
                }
            }
            if (parts.length > 0) {
                messages.push({
                    role: 'user',
                    content: parts.every(p => p.type === 'text') ? parts.map(p => p.text).join('\n') : parts,
                });
            }
        }
    }
    return messages;
}

// The answer bend, exported pure (the toOpenAI precedent — the bend
// worth pinning in tests): accumulated stream fragments -> the
// machine's own message. The stop_reason vocabulary maps stop ->
// end_turn, length -> max_tokens, tool_calls -> tool_use — PLUS the
// torn rule, because the finish word cannot be trusted over the bytes:
// providers report a clean 'tool_calls' for a burst their own cap
// truncated mid-arguments. A NON-EMPTY args string that does not parse
// IS a cut call, whatever the finish claims — it lands as {} under
// stop max_tokens, which routes the machine's cut protocol (the driver
// owes the turn a continuation; each door blames the budget, never the
// arguments, and says how to fit). An EMPTY args string is this
// dialect's no-argument call and parses to {} silently — a legitimate
// call never rides the cut lane.
export function fromOpenAI(emitted: string, calls: Array<{ id: string; name: string; args: string }>, finish: any) {
    let torn = false;
    const content = [
        ...(emitted !== '' ? [{ type: 'text', text: emitted }] : []),
        ...calls.map(c => {
            let input = {};
            try {
                if (c.args !== '') input = JSON.parse(c.args);
            } catch {
                torn = true; // cut mid-arguments: {} rides, the stop says why
            }
            return { type: 'tool_use', id: c.id, name: c.name, input };
        }),
    ];
    return {
        content,
        stop_reason: torn || finish === 'length' ? 'max_tokens' : finish === 'tool_calls' ? 'tool_use' : 'end_turn',
    };
}

// --- The INBOUND OpenAI dialect (the harness socket's OpenAI face) ---
//
// A foreign harness may speak the OpenAI wire instead of the Anthropic
// one; the machine INTERCEPTS it and forwards to its OWN model, whatever
// the harness asked for — so any harness, on either format, runs on the
// provider and model the machine is mounted with. These two are the
// inverses of toOpenAI/fromOpenAI above: an OpenAI REQUEST decoded into
// the machine's block dialect, and the machine's reply encoded back into
// an OpenAI message. Pure, so they pin in tests like their twins.
const partsText = (content: any) =>
    Array.isArray(content) ? content.filter((p: any) => p?.type === 'text' && typeof p.text === 'string').map((p: any) => p.text).join('') : '';

export function fromOpenAIRequest(body: any): { model?: string; system?: string; messages: any[]; tools?: any[] } {
    const messages: any[] = [];
    const systemParts: string[] = [];
    for (const message of Array.isArray(body?.messages) ? body.messages : []) {
        const role = message?.role;
        if (role === 'system' || role === 'developer') {
            systemParts.push(typeof message.content === 'string' ? message.content : partsText(message.content));
        } else if (role === 'tool') {
            // a tool result — the machine's tool_result block on a user turn
            messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: message.tool_call_id, content: String(message.content ?? '') }] });
        } else if (role === 'assistant') {
            const blocks: any[] = [];
            const text = typeof message.content === 'string' ? message.content : partsText(message.content);
            if (text !== '') blocks.push({ type: 'text', text });
            for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
                let input = {};
                try {
                    if (call?.function?.arguments) input = JSON.parse(call.function.arguments);
                } catch {
                    /* a torn tool_call arrives {} — the machine's own dialect keeps it */
                }
                blocks.push({ type: 'tool_use', id: call?.id, name: call?.function?.name, input });
            }
            if (blocks.length > 0) messages.push({ role: 'assistant', content: blocks });
        } else {
            // user (the wire's default) — a string, or parts (text + image_url data URIs)
            if (typeof message?.content === 'string') {
                messages.push({ role: 'user', content: message.content });
            } else if (Array.isArray(message?.content)) {
                const blocks: any[] = [];
                for (const part of message.content) {
                    if (part?.type === 'text' && typeof part.text === 'string') blocks.push({ type: 'text', text: part.text });
                    else if (part?.type === 'image_url') {
                        const hit = /^data:([^;]+);base64,(.*)$/.exec(part.image_url?.url ?? '');
                        if (hit) blocks.push({ type: 'image', source: { type: 'base64', media_type: hit[1], data: hit[2] } });
                    }
                }
                if (blocks.length > 0) messages.push({ role: 'user', content: blocks });
            }
        }
    }
    const system = systemParts.filter(Boolean).join('\n\n');
    const tools = Array.isArray(body?.tools)
        ? body.tools
              .filter((tool: any) => tool?.type === 'function' && tool.function?.name)
              .map((tool: any) => ({ name: tool.function.name, description: tool.function.description, input_schema: tool.function.parameters }))
        : undefined;
    return {
        ...(typeof body?.model === 'string' ? { model: body.model } : {}),
        ...(system !== '' ? { system } : {}),
        messages,
        ...(tools && tools.length > 0 ? { tools } : {}),
    };
}

export function toOpenAIMessage(reply: any): { message: any; finish_reason: string } {
    const content = Array.isArray(reply?.content) ? reply.content : [];
    const text = content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
    const toolCalls = content
        .filter((b: any) => b.type === 'tool_use')
        .map((b: any) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
    const finish = reply?.stop_reason === 'max_tokens' ? 'length' : reply?.stop_reason === 'tool_use' ? 'tool_calls' : 'stop';
    return {
        message: {
            role: 'assistant',
            content: text !== '' ? text : toolCalls.length > 0 ? null : '',
            ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: finish,
    };
}

export async function openrouter(m: any, systemBlocks: any, tools: any, onToken: any, onAsk: any, signal: any, wire: Wire = WIRE, onThinking?: any) {
    const messages = toOpenAI(m, systemBlocks);

    let emitted = '';
    try {
        // The driver rule: the wire
        // speaks through the official SDK, never hand-rolled SSE — the
        // adapter owns the retry story (seam #4), so the SDK's own
        // retries stay off; the per-attempt timeout is the patient
        // dispatcher's core benefit: a hung attempt dies INTO a retry,
        // never a spinner.
        const stream = await openrouterClient(wire).chat.completions.create(
            {
                model: wire.model,
                max_tokens: wire.budget,
                temperature: wire.temperature,
                ...(wire.reasoningOff && { reasoning: { enabled: false } }),
                stream: true,
                messages,
                ...(tools?.length > 0 && {
                    tools: tools.map((t: any) => ({
                        type: 'function',
                        function: { name: t.name, description: t.description, parameters: t.input_schema },
                    })),
                }),
            },
            { signal },
        );

        const calls: any[] = []; // tool_call fragments, accumulated by index
        let finish = null;
        for await (const event of stream) {
            const choice = event.choices?.[0];
            if (!choice) continue;
            if (choice.delta?.content) {
                emitted += choice.delta.content;
                onToken?.(choice.delta.content);
            }
            // the REASONING stream — the dialect's two spellings of the
            // same wire (OpenRouter's unified `reasoning`, some
            // providers' `reasoning_content`): heard, never returned —
            // a reasoning model speaks for the long quiet stretch
            // before its answer, and dropping these deltas is exactly
            // the frozen-window silence the port's onThinking ends
            const thought = (choice.delta as any)?.reasoning ?? (choice.delta as any)?.reasoning_content;
            if (typeof thought === 'string' && thought !== '') onThinking?.(thought);
            for (const c of choice.delta?.tool_calls ?? []) {
                const slot = (calls[c.index] ??= { id: '', name: '', args: '' });
                if (c.id) slot.id = c.id;
                if (c.function?.name) {
                    // the ask's first witness (core/model onAsk): the
                    // name rides the call's first fragment — said as it
                    // forms, so a window shows WHICH door while the
                    // arguments compose
                    if (slot.name === '') onAsk?.(c.function.name);
                    slot.name += c.function.name;
                }
                if (c.function?.arguments) slot.args += c.function.arguments;
            }
            if (choice.finish_reason) finish = choice.finish_reason;
        }

        return fromOpenAI(emitted, calls, finish);
    } catch (err: any) {
        if (signal?.aborted) {
            return {
                content: emitted !== '' ? [{ type: 'text', text: emitted }] : [],
                stop_reason: 'preempted',
            };
        }
        throw err;
    }
}
