// The stub model — a deterministic model whose reply is a PURE FUNCTION
// of the request: the proof
// object of replay. It exists so the ASSEMBLED machine runs offline:
// compaction cycles, §2 write-back, pin rides, dispatch doors and
// resurrection become unit tests instead of paid live
// gates. Selected like every model: MODEL=stub — adapters/llm.ts
// dispatches by model id — and honest in that id: EPISODE rows of a
// stub run carry model 'stub' and never mix with live rows (CANON §4).
//
// The dialect, all of it — directives ride in the LAST plain text:
//   a projection request ('--- compaction:' instruction)
//       -> deterministic notes that CARRY the prefix's digit-bearing
//          values, so fact survival across compactions is testable; a prefix
//          containing 'stub-empty-projection' projects EMPTY — the §2
//          retry and the loud tombstone become reachable paths
//   stub:pad N            -> N filler words (grow the context cheaply)
//   stub:<tool> {json}    -> that tool_use with those arguments
//   a tool_result boundary -> 'noted.'
//   anything else         -> 'echo: <the text>'
export async function stub(m: any, systemBlocks: any, _tools: any, onToken: any, onAsk?: any) {
    // One macrotask yield per burst — the shape real hardware has by
    // nature (a model call awaits the network). A fully synchronous
    // stub chains the driver loop through microtasks alone, and a
    // scripted world that feeds at every park keeps that chain
    // unbroken — IO callbacks (a sibling's exec finishing) starve
    // behind it and a 9 ms shell run never lands. The yield is the
    // stub's honesty about being hardware, not a scheduling feature.
    await new Promise(resolve => setImmediate(resolve));
    const last = m[m.length - 1];
    const text = plain(last);

    // The judge's shape (actors/judge.ts): a system that asks for a
    // verdict gets a deterministic one — texts A and B are equivalent
    // when they collapse to the same words. Pure function of the
    // request, like everything here.
    if (systemBlocks?.some((block: any) => block.text?.includes('judge semantic equivalence'))) {
        const a = /--- A ---\n([\s\S]*?)\n--- B ---/.exec(text)?.[1] ?? '';
        const b = /--- B ---\n([\s\S]*?)\n--- end ---/.exec(text)?.[1] ?? '';
        const collapse = (t: any) => t.toLowerCase().replace(/\s+/g, ' ').trim();
        return say(JSON.stringify({ equivalent: collapse(a) === collapse(b), confidence: 0.9 }), onToken);
    }

    // The projection: the compaction's one skill, stubbed as a values-carrying
    // condensation — 'total loss' here would make every memory test
    // vacuous, and a stub that loses nothing would hide seed-diff paths.
    if (last?.role === 'user' && typeof last.content === 'string' && last.content.startsWith('--- compaction:')) {
        const prefix = m
            .slice(0, -1)
            .map(plain)
            .join('\n');
        if (prefix.includes('stub-empty-projection')) {
            return { content: [], stop_reason: 'end_turn' };
        }
        const values = [...new Set<string>(prefix.match(/[\w./:-]*\d[\w./:-]*/g) ?? [])].filter((v: string) => v.length > 1);
        return say(`stub notes over ${m.length - 1} message(s): ${values.join(', ') || '(no values)'}`, onToken);
    }

    if (Array.isArray(last?.content) && last.content.some((block: any) => block.type === 'tool_result')) {
        return say('noted.', onToken);
    }

    const pad = text.match(/^stub:pad (\d+)$/m);
    if (pad) {
        return say(Array.from({ length: Number(pad[1]) }, (_, i) => `pad${i}`).join(' '), onToken);
    }

    // Every stub: line in the message becomes one tool_use — several
    // lines are PARALLEL calls in one burst, the shape real models
    // emit (the write-per-round wall is testable only through it).
    // The name grammar is the WIRE's, not the door table's: recorded
    // and resident tools carry digits, hyphens and '__' (a resident's
    // server__tool) — a narrower pattern would silently drop such calls
    // and leave T's editable half untestable through the stub. And the
    // name is NOT filtered against the declared tools: a real model
    // emits foreign prior names too (read, bash, …), and the dispatch's
    // unbound answers are testable only if the stub can speak them.
    // A CUT burst: `stub-cut:name {...}` emits ONE tool_use under
    // stop_reason max_tokens — the budget-cut shape (a hollow input is
    // exactly what a mid-stream cut leaves), so the clipped teachings
    // are testable through the stub.
    const cut = text.match(/^stub-cut:([A-Za-z][A-Za-z0-9_-]*)\s*(\{.*\})?$/m);
    if (cut) {
        onAsk?.(cut[1]);
        return {
            content: [{ type: 'tool_use', id: `stub_${m.length}_cut`, name: cut[1], input: cut[2] ? JSON.parse(cut[2]) : {} }],
            stop_reason: 'max_tokens',
        };
    }
    const calls = [...text.matchAll(/^stub:([A-Za-z][A-Za-z0-9_-]*)\s*(\{.*\})?$/gm)];
    if (calls.length > 0) {
        for (const hit of calls) onAsk?.(hit[1]); // the ask's first witness, the live wires' contract
        return {
            content: calls.map((hit, i) => ({
                type: 'tool_use',
                id: `stub_${m.length}_${i}`,
                name: hit[1],
                input: hit[2] ? JSON.parse(hit[2]) : {},
            })),
            stop_reason: 'tool_use',
        };
    }

    return say(`echo: ${text.slice(0, 120)}`, onToken);
}

function plain(message: any) {
    if (message === undefined) return '';
    if (typeof message.content === 'string') return message.content;
    return message.content
        .map((block: any) => (block.type === 'text' ? block.text : block.type === 'tool_result' ? String(block.content) : ''))
        .join('\n');
}

// One assistant message, streamed word-wise so sink mechanics are real.
function say(text: any, onToken: any) {
    if (onToken) for (const word of text.split(/(?<= )/)) onToken(word);
    return { content: [{ type: 'text', text }], stop_reason: 'end_turn' };
}
