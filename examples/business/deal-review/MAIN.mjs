import {sourcePassages, citedFindings} from './passages.mjs'

/** @param {{question: string, documents: {id: string, text: string, [key: string]: unknown}[], [key: string]: unknown}} argument */
export async function review(argument, ctx) {
  if (argument.documents.length < 1 || argument.documents.length > 12) throw new RangeError("Invalid documents")
  const {question, documents} = argument
  if (new Set(documents.map(doc => doc.id)).size !== documents.length)
    throw new Error('Give each source document a distinct reference.')

  return Promise.all(documents.map(async ({id, text}) => {
    const findings = new Map()
    const passages = sourcePassages(text)
    // Adjacent windows share one passage so a clause can be read with its surrounding terms.
    for (let start = 0; start < passages.length; start += 15) {
      const section = passages.slice(start, start + 16)
      const call = await ctx.call('read_clause', {question, passages: section})
      const result = await call.wait()
      if (result.status !== 'completed') return {id, status: 'needs_review', reason: result.value?.message ?? result.status}
      const cited = citedFindings(section, result.value.findings)
      if (!cited) return {id, status: 'needs_review', reason: 'The selected passage is outside the supplied evidence.'}
      for (const item of cited) findings.set(JSON.stringify([item.passage, item.obligation, item.followUp]), item)
      if (start + section.length === passages.length) break
    }
    const verified = [], disputed = []
    for (const item of findings.values()) {
      const check = await (await ctx.call('supports_obligation', {question, quote: item.quote, obligation: item.obligation})).wait()
      if (check.status === 'completed' && check.value) verified.push(item)
      else disputed.push({...item, reason: check.status === 'completed'
        ? 'The citation does not establish this obligation.' : 'The independent review did not complete.'})
    }
    if (disputed.length) return {id, status: 'needs_review', findings: verified, disputed}
    return {id, status: verified.length ? 'findings' : 'no_finding', findings: verified}
  }))
}
