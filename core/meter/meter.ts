// The meter PORT — tokens are currency, not substance (CANON
// §9: a port is a future trait). The
// machine's sizes are priced in TOKENS; WHOSE tokens is the meter's
// identity, and the id says so honestly — swapping the meter is a new
// measurement, never a silent re-price.
//
//   { id, tokens(text) -> count, clip(text, budget) -> null | head }
//
// clip is meter-specific by nature (an exact clip slices token ids; an
// estimate slices its own unit); cost() below is generic over any
// meter — the block table is the rod's, not the tokenizer's.
//
// The trait's crib — what every rod owes: an identity, a count, a clip
// (null when the text already fits, the head in the rod's own unit
// otherwise). Nothing else: cost() below is generic over any meter,
// and the block table is its business, never the rod's.
export interface Meter {
    id: string;
    tokens(text: string): number;
    clip(text: string, budget: number): string | null;
}

// The reference meter is a PURE estimate and says so in its id: chars/4
// is the English-prose canon and drifts by script — the real rod
// (adapters/meter-tiktoken) is what production mounts; this one is what
// core can promise with zero dependencies.
export const charsMeter: Meter = Object.freeze({
    id: 'chars4-estimate/1',
    tokens(text: any) {
        return Math.ceil(text.length / 4);
    },
    clip(text: any, budget: any) {
        if (this.tokens(text) <= budget) return null;
        return text.slice(0, budget * 4);
    },
});

// cost(meter, content) -> the count for a whole message content — the
// block table, one of exactly two places allowed to know modalities
// (the other is the wire). Text is measured by the meter; a ref block
// carries the cost stamped at dehydration (the one moment the bytes
// were in hand); anything else is measured by its serialized form.
export function cost(meter: any, content: any) {
    if (typeof content === 'string') return meter.tokens(content);
    let total = 0;
    for (const block of content) {
        if (typeof block.cost === 'number') total += block.cost;
        else if (block.type === 'text') total += meter.tokens(block.text ?? '');
        else total += meter.tokens(JSON.stringify(block));
    }
    return total;
}
