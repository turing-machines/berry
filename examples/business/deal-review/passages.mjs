// Keep the exact source text behind each reference. Prefer paragraph or sentence ends when an agreement is long.
export function sourcePassages(text) {
  const passages = []
  let start = 0
  while (start < text.length) {
    const window = text.slice(start, start + 900)
    let end = window.length
    if (start + end < text.length) {
      const boundary = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('. '))
      const space = window.lastIndexOf(' ')
      if (boundary >= 300) end = boundary + 1
      else if (space > 0) end = space + 1
    }
    const quote = window.slice(0, end).trim()
    if (quote) passages.push({id: passages.length + 1, text: quote})
    start += end
  }
  return passages
}

export function citedFindings(passages, findings) {
  const byId = new Map(passages.map(passage => [passage.id, passage.text]))
  const cited = []
  for (const {passage, obligation, followUp} of findings) {
    if (!byId.has(passage)) return null
    cited.push({passage, quote: byId.get(passage), obligation, followUp})
  }
  return cited
}
