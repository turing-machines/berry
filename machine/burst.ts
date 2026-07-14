// One burst: repeat the micro-tick  M <- M · llm(M)  until stop.
// This loop is where the machine's computational power lives — not in the
// model. A model answering in zero appended tokens is a TC0 circuit; every
// appended token buys computation, and the total append budget caps the
// machine's class. The loop itself is classical: append the model's output,
// read the concatenation, stop at the boundary token — a Lag/tag-family
// rewriting system driven by a learned model.
//
// The emission lands in M as one assistant message at burst end
// (content blocks verbatim — text and any tool_use); per-token appends
// happen inside the model server (seam #2 in llm.ts). Returns the final
// message so the caller can see the blocks and stop_reason.
//
// opts.pin — the pin fold's rider (CANON §6): a memory hit, inserted
// into the REQUEST just before the trailing input and never landing on
// M — ephemeral exactly like the projection instruction
// (machine/compact.ts). The context keeps one author; the render
// may carry more. USER-tagged, the transport canon (tool results, the
// recovery note): machine-authored protocol data the model reads, never
// words in its own mouth — an assistant-tagged rider breeds a mimicry
// cascade (the model reproduces the note's format as
// answers, the mimicry compacts into memory, pins serve it back). At the
// wire the rider merges with the adjacent input into one user turn. The
// insertion point sits one message from the end, so the cache prefix
// survives everything but the turn's own tail.
export async function burst(model: any, m: any, onToken: any, opts: { pin?: any; [key: string]: any } = {}) {
    const { pin, ...rest } = opts;
    const read = m.read();
    // A rider may never part a tool_use from its result: on a bare tail
    // it rides one message from the end (the cache prefix survives
    // everything but the turn's own tail); on a tool_result tail — a
    // percept delivery the sentry read — it rides AFTER the pair
    // (same-author neighbours join at the wire, one user turn).
    const tail = read.at(-1);
    const paired = Array.isArray(tail?.content) && tail.content.some((block: any) => block.type === 'tool_result');
    const request = !pin
        ? read
        : paired
          ? [...read, { role: 'user', content: pin }]
          : [...read.slice(0, -1), { role: 'user', content: pin }, ...read.slice(-1)];
    const message = await model.complete(request, { ...rest, onToken });
    if (message.content.length > 0) {
        // The boundary's outcome rides the message as META (who ended the
        // burst — the model, the budget, a preemption), and so does WHICH
        // model spoke it (CANON §8/§15 — the prior plane's resolver
        // identity, stamped at the one moment it is known): facts of the
        // trajectory, journaled with it, so owed-ness and the speaking
        // model survive the power boundary instead of living in a
        // driver's local variable. (An empty emission appends nothing
        // and carries no stop — a budget never cuts before the first
        // visible token, so nothing owed is ever lost with it.)
        const meta = {
            ...(message.stop_reason ? { stop: message.stop_reason } : {}),
            ...(typeof model.id === 'string' ? { model: model.id } : {}),
        };
        m.append('assistant', message.content, null, Object.keys(meta).length > 0 ? meta : null);
    }
    return message;
}
