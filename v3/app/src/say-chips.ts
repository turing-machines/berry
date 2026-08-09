/**
 * INLINE OFFERS IN THE MODEL'S OWN WORDS. A markdown link whose target is
 * the `say:` scheme — `[🎨 palette](say: make me a palette)` — is an act
 * mark, not a hyperlink: the surface draws it as a pressable chip INSIDE
 * the text, and pressing it sends the target as the user's next message.
 * No machine vocabulary is involved: the press is ordinary input, the tape
 * reads as prose offered and prose answered.
 *
 * The mark follows model priors (a link is what a model writes without
 * being taught), and the degradation is words: a surface that does not
 * know the scheme shows readable text, never a dead end. The reader is
 * total and charitable — an empty target says the label itself, anything
 * that is not the exact shape stays text.
 */
export type SayRun = Readonly<{ kind: "text"; text: string }> | Readonly<{ kind: "chip"; label: string; say: string }>

const MARK = /\[([^\]\n]+)\]\(say:([^)]*)\)/g

export const sayRuns = (text: string): readonly SayRun[] => {
  const runs: SayRun[] = []
  let at = 0
  for (const match of text.matchAll(MARK)) {
    const start = match.index
    if (start > at) runs.push({ kind: "text", text: text.slice(at, start) })
    const label = match[1]!
    const target = match[2]!.trim()
    runs.push({ kind: "chip", label, say: target === "" ? label : target })
    at = start + match[0].length
  }
  if (at < text.length) runs.push({ kind: "text", text: text.slice(at) })
  return runs
}
