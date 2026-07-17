import type { Embedder } from './port.ts';

// The reference embedder — a deterministic 128-dim trigram bag: near
// texts land near, which is all the conformance law asks of
// meaning-space. Pure (no wire, no env, no sampling), so core can
// promise it with zero dependencies; production mounts
// adapters/embed-http, which serves this same geometry as its offline
// stub mode under the same id.
export function trigram(text: string): number[] {
    const v = new Array(128).fill(0);
    const s = text.toLowerCase();
    for (let i = 0; i + 3 <= s.length; i++) {
        let h = 0;
        for (let j = i; j < i + 3; j++) h = (h * 31 + s.charCodeAt(j)) >>> 0;
        v[h % 128] += 1;
    }
    return v;
}

export const trigramEmbedder: Embedder = Object.freeze({
    id: 'trigram-stub/1',
    async embed(text: string) {
        return trigram(text);
    },
    async embedAll(texts: string[]) {
        return texts.map(trigram);
    },
});
