import { get_encoding } from 'tiktoken';

// The measuring rod — implementation seam #5: the machine's sizes are
// measured in TOKENS, the unit the physics is actually priced in (the
// model's window, the burst budget, the append budget are all token
// counts; a character count is only a proxy and drifts by script —
// ~4 chars/token for English, ~2 for Russian, 1 for CJK, so one
// character threshold means different physics in different languages).
//
// The rod is honest but not the provider's own: every model family
// carries its own tokenizer, and the wire exposes no local copy of it.
// o200k_base (the contemporary OpenAI BPE) is the closest measuring rod
// available offline — modern vocabularies are near-equal in size and
// trained on similar corpora, so counts agree within a few percent;
// thresholds carry margin for exactly that seam. The truly exact count
// exists in one place only — the provider's usage field on a completed
// burst — and belongs to a later calibration, not to this rod.
//
// One encoder, loaded once, shared by every measurement; 'all' admits
// special-token spellings in content as ordinary text to count, never a
// crash ("<|endoftext|>" in a loaded body is data, not protocol).
const encoding = get_encoding('o200k_base');

// The real rod, behind the meter port — the id keys measurements: a
// different tokenizer is a different reproduction, never a silent
// re-price.
export const tiktokenMeter = Object.freeze({
    id: 'tiktoken-o200k/1',
    tokens(text: any) {
        return encoding.encode(text, 'all').length;
    },
    clip(text: any, budget: any) {
        const ids = encoding.encode(text, 'all');
        if (ids.length <= budget) return null;
        return new TextDecoder().decode(encoding.decode(ids.slice(0, budget)));
    },
});
