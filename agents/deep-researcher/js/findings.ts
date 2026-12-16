import {readSection, sectionAddress, webUrl} from './sources.ts'
import {array, integer, object, text, valueOf} from './tools.ts'
import {findingId, findingsKey, updateList} from './question.mjs'
import {articleMarkdown} from './markdown-it.mjs'

// Inspect HTML and every link scheme, including ones a browser renderer normally
// suppresses: the same source text will also be opened in other Markdown readers.
const parser = articleMarkdown('default', {html: true, linkify: true})
parser.validateLink = () => true

function* tokens(items) {
  for (const token of items) {
    yield token
    if (token.children) yield* tokens(token.children)
  }
}

function resources(token) {
  if (token.type === 'image') return token.attrGet('src')
  if (token.type === 'link_open') return token.attrGet('href')
}

// Retrying an intermediate or final submission addresses the original finding.
const findingKey = block => JSON.stringify([block.markdown, block.citations.map(c => c.section + '.' + c.paragraph).sort()])

export async function checkBlock(markdown, citations, images, ctx, allowImageRead = () => true) {
  const env = {}, parsed = parser.parse(markdown, env)
  if (!parsed.length || env.references)
    return 'Use a self-contained Markdown block with inline links. The publisher owns reference definitions.'
  if (/\[\^\d+(?:\.\d+)?\]/u.test(markdown))
    return 'Use the citations field for attribution. The publisher assigns all reference numbers.'
  let known
  for (const token of tokens(parsed)) {
    if (token.type.startsWith('html_')) return 'Use Markdown for content, including images and resource links.'
    if (token.type === 'fence') {
      const last = markdown.split('\n')[token.map[1] - 1]?.trim()
      if (token.map[1] - token.map[0] < 2 || !last || last.length < token.markup.length || [...last].some(c => c !== token.markup[0]))
        return 'Close the code fence before submitting this block.'
    }
    const target = resources(token)
    if (target === undefined) continue
    if (!known) {
      known = new Set(citations.map(source => source.url))
      for (const {quote} of citations) for (const part of tokens(parser.parse(quote, {}))) {
        const href = webUrl(resources(part))
        if (href) known.add(href)
      }
    }
    const url = webUrl(target)
    if (!url || !known.has(url)) return 'Use an absolute web address present in the cited passage or its source: ' + target
    if (token.type === 'image' && !images.has(url)) {
      if (!citations.some(source => source.url)) return 'Use a link for an image referenced by an attachment.'
      if (!allowImageRead()) return 'Insufficient calls to verify this image before saving. Use a source link instead.'
      try {
        const file = await valueOf(ctx.call('web_download', {url, filename: 'figure'}))
        if (!file.bytes || !file.mediaType?.startsWith('image/')) return 'The selected image URL did not return an image.'
        images.add(url)
      } catch (error) {return 'Could not verify the selected image: ' + error.message}
    }
  }
}

record_findings.description = 'Check and save cited Markdown. Each citation addresses a numbered paragraph. An alreadySaved receipt identifies an unchanged finding. When it answers the question, return the final response.'
record_findings.input = object({blocks: array(object({markdown: text, citations: array(object({section: text, paragraph: integer}))}))})
export async function record_findings({blocks}, ctx) {
  const snapshots = new Map(), sources = new Map(), images = new Set(), checked = [], rejected = []
  // The uncontended commit reads the findings list and commits via state_cas.
  // Validate as many complete blocks as fit before that commit.
  let readsLeft = ctx.remainingCalls - 2
  const allowImageRead = () => {
    if (readsLeft <= 0) return false
    readsLeft--
    return true
  }
  for (const block of blocks) {
    const markdown = block.markdown.trim(), refs = new Set(), missing = []
    if (!markdown || !block.citations.length) {
      rejected.push({markdown, reason: 'Supply a Markdown block and at least one cited paragraph.'})
      continue
    }
    const needed = new Set(block.citations.filter(c => Number.isSafeInteger(c.paragraph) && c.paragraph > 0)
      .map(c => sectionAddress(c.section)?.[1]).filter(key => key && !snapshots.has(key)))
    if (needed.size > readsLeft) {
      rejected.push({markdown, reason: 'Insufficient calls to verify this block before saving. Reduce its distinct sources.'})
      continue
    }
    readsLeft -= needed.size
    for (const {section, paragraph} of block.citations) {
      if (!section || !Number.isSafeInteger(paragraph) || paragraph < 1) {missing.push({section, paragraph}); continue}
      const key = section + '.' + paragraph
      if (!sources.has(key)) {
        const result = await readSection(ctx, section, snapshots)
        const text = result?.paragraphs[paragraph]?.trim()
        if (!text) {missing.push({section, paragraph, reason: 'Unknown section or paragraph.'}); continue}
        const {paragraphs, ...origin} = result
        sources.set(key, {...origin, section, paragraph, quote: text})
      }
      refs.add(key)
    }
    if (missing.length) {rejected.push({markdown, missing}); continue}
    const citations = [...refs].map(key => sources.get(key))
    const reason = await checkBlock(markdown, citations, images, ctx, allowImageRead)
    if (reason) rejected.push({markdown, reason})
    else checked.push({markdown, citations})
  }
  let accepted = []
  if (checked.length) {
    const saved = await updateList(ctx, findingsKey, existing => {
      const blocks = [...existing]
      const ids = new Map(existing.map((block, i) => [findingKey(block), findingId(i)]))
      const receipts = checked.map(block => {
        const key = findingKey(block)
        const existingId = ids.get(key)
        if (existingId) return {id: existingId, alreadySaved: true}
        const id = findingId(blocks.length)
        ids.set(key, id)
        blocks.push(block)
        return {id, markdown: block.markdown}
      })
      const changed = blocks.length !== existing.length
      return {items: changed ? blocks : existing, result: {receipts, total: changed ? blocks.length : 0}}
    })
    accepted = saved.receipts
    if (saved.total) await ctx.io.write({progress: 'Saved cited findings: ' + saved.total})
  }
  if (rejected.length) await ctx.io.write({progress: 'Findings returned for revision: ' + rejected.length})
  return {accepted, rejected}
}

read_findings.description = 'Read the current question\'s saved finding IDs and text, including delegated findings.'
read_findings.input = object({})
export async function read_findings(_, ctx): Promise<{id: string; markdown: string}[]> {
  const {value} = await valueOf(ctx.call('state_read', {key: findingsKey}))
  return (value ?? []).map(({markdown}, i) => ({id: findingId(i), markdown}))
}
