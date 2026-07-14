import { PERCEPT, trustOf } from './crossing.ts';
import { dehydrate, parseLabels } from '../core/blob/index.ts';
import type { MailCtx } from './ctx.ts';

// Mail delivery — the receive canon's TRANSPORT half (crossing.ts holds
// the pure vocabulary: the seal, the trust axis, the reserved door).
// Everything the world writes into a context lands through these two
// functions and nowhere else, so "the world's voice never wears the
// model's" is a property of the two sites, not of every sender's
// discipline.

// The ONE site that lands a percept — the world writing into a context
// as a tool_use/tool_result pair on the reserved percept door
// (crossing.ts, the receive canon). The id is minted HERE (M's
// coordinates are this master's), the pair appended, and the SAME 'op'
// event a model's door crossing fires is emitted with the raw pair (name
// 'percept', the provenance input, the words as content) — one event, one
// card, model or world. Used by post (mailbox deliveries) and the boot
// recovery note (a direct write, no mailbox). The text is a line, never
// bytes, so it needs no dehydrate.
//
// The id IS the tool_use message's trajectory coordinate — unique across
// the power boundary BY CONSTRUCTION: restore resumes the seq counter
// past everything archived. (An old dialect's per-run counter ids live
// in old journals forever and can never collide with a coordinate id:
// N percepts cost 2N messages, so every
// archived seq — and hence every fresh coordinate — exceeds N.)
export function landPercept(ctx: MailCtx, agent: any, input: any, text: any) {
    const at = ctx.tick();
    const id = `percept-${at}`;
    agent.m.append('assistant', [{ type: 'tool_use', id, name: PERCEPT, input }], at);
    agent.m.append('user', [{ type: 'tool_result', tool_use_id: id, content: String(text) }]);
    // trust rides the op event beside the raw pair — derived from `via`
    // by the one trustOf, so every window (the wire ones over the frame,
    // the in-process ones off this event) marks an untrusted external
    // delivery without re-deciding what "external" means.
    const shown = parseLabels(String(text));
    ctx.on('op', { agent: agent.id, name: PERCEPT, input, content: String(text), trust: trustOf(input.via), ...(shown.length > 0 ? { media: shown } : {}) });
}

// Mail lands on the context, and the receive canon (CANON §6) splits
// it by author as it lands. The OPERATOR rides bare — a string becomes
// a user text block, an upload's block array rides as-is (a modality,
// the upload door's wire); consecutive bare items coalesce into one
// user message. Every OTHER sender is a PERCEPT
// (sealPercept — a marked object): it lands as a tool_use/tool_result
// pair on the reserved percept door, the one container the model cannot
// forge, so the world's voice never wears the model's. Bare content is
// DEHYDRATED first: any block carrying bytes puts them to the blob
// plane and lands as a ref (core/blob.ts); a percept's text is a line,
// never bytes.
export async function post(ctx: MailCtx, agent: any, mail: any) {
    // The bare fast path — the operator, an upload:
    // ONE user message, ONE append, ONE await. A
    // batch with no percept never touches the split below, so its
    // timing (which the background compaction interleaves against)
    // stays flat. A bare operator line rides plain user text and fires
    // no pair event: the operator is the one sender that is not a
    // crossing (the composer echoes their line; the look back replays
    // it as user text).
    const perceptual = mail.some((item: any) => item !== null && typeof item === 'object' && item.percept === true);
    if (!perceptual) {
        const content = [];
        for (const item of mail) {
            if (typeof item === 'string') content.push({ type: 'text', text: item });
            else content.push(...item);
        }
        agent.m.append('user', await dehydrate(content, ctx.store));
        return;
    }
    // The mixed/percept path — the receive canon splits the batch by
    // author as it lands. Bare items coalesce into a user turn; each
    // percept lands as a tool_use/tool_result pair on the reserved percept
    // door (landPercept), which fires the SAME 'op' event a model's
    // door crossing does — one event, one card, model or world. At the
    // wire the assistant tool_use merges with the prior answer
    // (adapters/model — same-author neighbours join), so a delivery to a
    // PARKED agent (last turn assistant) still reads as one valid
    // assistant→tool_result exchange.
    let bare: any[] = [];
    const flush = async () => {
        if (bare.length === 0) return;
        agent.m.append('user', await dehydrate(bare, ctx.store));
        bare = [];
    };
    for (const item of mail) {
        if (item !== null && typeof item === 'object' && item.percept === true) {
            await flush(); // order is meaning: close any pending bare turn first
            landPercept(ctx, agent, item.input, item.text);
            continue;
        }
        if (typeof item === 'string') bare.push({ type: 'text', text: item });
        else bare.push(...item);
    }
    await flush();
}
