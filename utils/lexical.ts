// Deterministic BM25 ranking with Unicode word tokenization.
const lexicalTokens = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []
function lexicalDocument(text: string) {
  const words = lexicalTokens(text), counts = new Map<string, number>()
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1)
  return {length: words.length, counts}
}
function lexicalScore(document: ReturnType<typeof lexicalDocument>, terms: readonly string[],
  statistics: {documents: number; tokens: number; frequency: ReadonlyMap<string, number>}): number {
  const average = statistics.tokens / (statistics.documents || 1)
  return terms.reduce((score, term) => {
    const count = document.counts.get(term) ?? 0
    const frequency = statistics.frequency.get(term) ?? 0
    return score + (count ? Math.log(1 + (statistics.documents - frequency + 0.5) / (frequency + 0.5))
      * count * 2.2 / (count + 1.2 * (0.25 + 0.75 * document.length / average)) : 0)
  }, 0)
}
export function lexicalScores(query: string, texts: readonly string[]): number[] {
  const documents = texts.map(lexicalDocument), terms = [...new Set(lexicalTokens(query))]
  const statistics = {documents: documents.length, tokens: documents.reduce((n, document) => n + document.length, 0),
    frequency: new Map(terms.map(term => [term, documents.filter(document => document.counts.has(term)).length]))}
  return documents.map(document => lexicalScore(document, terms, statistics))
}
