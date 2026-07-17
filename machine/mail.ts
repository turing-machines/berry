import { LETTER, trustOf } from './crossing.ts';
import { dehydrate, parseLabels, modality } from '../core/blob/index.ts';
import type { MailCtx } from './ctx.ts';

// Mail delivery — the receive canon's TRANSPORT half (crossing.ts holds
// the pure vocabulary: the seal, the trust axis, the reserved door).
// Everything the world writes into a context lands through these two
// functions and nowhere else, so "the world's voice never wears the
// model's" is a property of the two sites, not of every sender's
// discipline.

// The ONE site that lands a letter — the world writing into a context:
// ONE user-tagged message, the sender's words verbatim in its leading
// text block, the machine-stamped provenance as META on the message
// (crossing.ts, the receive canon; the meta is journaled with the
// message and restored with it, machine/#wal). The SAME 'op' event a
// model's door crossing fires is emitted with the raw fact (name
// 'letter', the provenance as input, the words as content) — one
// event, one card, model or world. Used by post (mailbox deliveries)
// and the boot recovery note (a direct write, no mailbox). The text is
// a line, never bytes, so it needs no dehydrate. The model sees the
// letter under its provenance header at the wire (crossing.ts
// dressLetters) — request dress, never landed here.
export function landLetter(ctx: MailCtx, agent: any, input: any, text: any, riders: any[] = []) {
    // riders — media ref blocks the delivery CARRIES (a notification's
    // landed image/audio) — follow the letter's text block: structure
    // on M, journaled with the message, rehydrated at the wire like
    // any loaded media.
    agent.m.append('user', [{ type: 'text', text: String(text) }, ...riders], null, { letter: input });
    // trust rides the op event beside the raw pair — derived from `via`
    // by the one trustOf, so every window (the wire ones over the frame,
    // the in-process ones off this event) marks an untrusted external
    // delivery without re-deciding what "external" means. The media the
    // pair SHOWS is read first from the carried riders, then from what
    // the text names without carrying — the driver's own dedup rule.
    const shown: any[] = [];
    const seen = new Set();
    const carried = riders
        .filter((block: any) => typeof block.ref === 'string' && modality(block.media_type).play)
        .map((block: any) => ({ ref: block.ref, media_type: block.media_type }));
    for (const named of [...carried, ...parseLabels(String(text))]) {
        if (seen.has(named.ref)) continue;
        seen.add(named.ref);
        shown.push(named);
    }
    ctx.on('op', { agent: agent.id, name: LETTER, input, content: String(text), trust: trustOf(input.via), ...(shown.length > 0 ? { media: shown } : {}) });
}

// Mail lands on the context, and the receive canon (CANON §6) splits
// it by author as it lands. The OPERATOR rides bare — a string becomes
// a user text block, an upload's block array rides as-is (a modality,
// the upload door's wire); consecutive bare items coalesce into one
// user message. Every OTHER sender is a LETTER
// (sealLetter — a marked object): it lands as its OWN user message
// wearing the provenance as META, which the model can no more forge
// than the operator's line, so the world's voice never wears the
// model's. Bare content is DEHYDRATED first: any block carrying bytes
// puts them to the blob plane and lands as a ref (core/blob.ts); a
// letter's text is a line, never bytes.
export async function post(ctx: MailCtx, agent: any, mail: any) {
    // The bare fast path — the operator, an upload:
    // ONE user message, ONE append, ONE await. A
    // batch with no letter never touches the split below, so its
    // timing (which the background compaction interleaves against)
    // stays flat. A bare operator line rides plain user text and fires
    // no pair event: the operator is the one sender that is not a
    // crossing (the composer echoes their line; the look back replays
    // it as user text).
    const sealed = mail.some((item: any) => item !== null && typeof item === 'object' && item.letter === true);
    if (!sealed) {
        const content = [];
        for (const item of mail) {
            if (typeof item === 'string') content.push({ type: 'text', text: item });
            else content.push(...item);
        }
        agent.m.append('user', await dehydrate(content, ctx.store));
        return;
    }
    // The mixed/letter path — the receive canon splits the batch by
    // author as it lands. Bare items coalesce into a user turn; each
    // letter lands as its OWN user message (landLetter) — the message
    // boundary IS the letter's container, so two letters never blur —
    // and fires the SAME 'op' event a model's door crossing does: one
    // event, one card, model or world. A delivery to a PARKED agent
    // (last turn assistant) appends a plain user message — the cache
    // prefix stays whole; same-author neighbours join at the wire into
    // one user turn (adapters/model).
    let bare: any[] = [];
    const flush = async () => {
        if (bare.length === 0) return;
        agent.m.append('user', await dehydrate(bare, ctx.store));
        bare = [];
    };
    for (const item of mail) {
        if (item !== null && typeof item === 'object' && item.letter === true) {
            await flush(); // order is meaning: close any pending bare turn first
            landLetter(ctx, agent, item.input, item.text, item.riders ?? []);
            continue;
        }
        if (typeof item === 'string') bare.push({ type: 'text', text: item });
        else bare.push(...item);
    }
    await flush();
}
