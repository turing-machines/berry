import {articleHeadings, articleMarkdown} from './markdown-it.mjs'
import {documentUrl} from './sources.ts'
import {checkBlock} from './findings.ts'

export function documentLinks(question) {
  const urls = new Set()
  for (const token of parser.parse(question, {})) for (const child of token.children ?? []) {
    if (child.type !== 'link_open') continue
    const url = documentUrl(child.attrGet('href'))
    if (url) urls.add(url)
  }
  return [...urls]
}

const literal = text => text.replace(/([\\\x60*_[\]|<>~&])/gu, '\\$1')
  .replace(/^(#{1,6}|[+=-])(?=\s|$)/u, '\\$1').replace(/^(\d+)([.)])(?=\s)/u, '$1\\$2')
const inline = text => literal(text.replace(/\s+/gu, ' ').trim())
const link = url => '<' + url.replace(/[<>\s\\]/gu, char => encodeURIComponent(char)) + '>'

const parser = articleMarkdown('default', {linkify: true})
const quotation = articleMarkdown('zero').enable('fence')

function quotedText(text) {
  let result = '', offset = 0
  for (const match of parser.linkify.match(text) ?? []) {
    if (match.schema !== 'https:' && match.schema !== 'http:') continue
    result += literal(text.slice(offset, match.index)) + link(match.raw)
    offset = match.lastIndex
  }
  return result + literal(text.slice(offset))
}

function evidenceMarkdown(quote) {
  const lines = quote.split(/\r\n?|\n/u)
  // Only math, closed fences and web addresses carry markup in a verbatim passage.
  for (const token of quotation.parse(quote, {})) {
    if (!token.map) continue
    const [start, end] = token.map
    if (token.type === 'fence' && end > start + 1 && lines[end - 1].trimEnd().endsWith(token.markup)) continue
    if (token.type.startsWith('math_block')) continue
    if (token.type !== 'inline' && token.type !== 'fence') continue
    for (let i = start; i < end; i++) {
      const [line] = quotation.parseInline(lines[i], {})
      lines[i] = line.children.map(part => part.tag === 'math'
        ? part.markup + part.content + (part.markup === '\\(' ? '\\)' : part.markup)
        : quotedText(part.content)).join('')
    }
  }
  return lines.join('\n')
}

function sourceQuotation(citation) {
  return {markdown: '> ' + quotedText(citation.quote).replaceAll('\n', '\n> '), citations: [citation]}
}

// The proposal is private. Only a source-backed answer and explicitly approved
// findings cross the publication boundary. A broken reference cannot erase other findings.
export async function reviewedReport(draft, review, issues, ctx) {
  if (!review) return {blocks: Object.values(draft.passages).map(sourceQuotation)}
  const blocks = [], citations = []
  const answer = review.answer.trim(), markdown = inline(answer)
  for (const n of new Set(review.citations)) {
    if (Object.hasOwn(draft.passages, n)) citations.push(draft.passages[n])
    else issues.push('Unknown answer passage ' + n + '. Choose from the numbered passages in this draft.')
  }
  let answered = false
  if (answer && !issues.length) {
    const reason = citations.length ? await checkBlock(markdown, citations, new Set(), ctx) : 'The answer needs a supporting passage.'
    if (reason) issues.push(reason)
    else {
      blocks.push({markdown, citations})
      answered = true
    }
  }
  const selected = new Set(review.findings)
  for (const claim of draft.claims) if (selected.delete(claim.id))
    blocks.push({markdown: claim.markdown, citations: claim.citations.map(n => draft.passages[n])})
  if (selected.size) issues.push('Unknown supporting finding: ' + [...selected].join(', ') + '. Use the IDs in claims.')
  const title = review.title.trim()
  return {answered, title: answered && !/[\r\n]/u.test(title) && draft.question.includes(title) ? title : '', blocks}
}

export function reportMarkdown(question, issues, edition) {
  const notes = new Map(), body = []
  const evidence = new Map()
  for (const block of edition.blocks) {
    // The document has one title. Keep the body and its citations when the author repeats it.
    const lines = block.markdown.split('\n')
    for (const token of parser.parse(block.markdown, {})) {
      if (token.type === 'heading_open' && token.tag === 'h1' && token.level === 0)
        lines.fill('', token.map[0], token.map[1])
    }
    const markdown = lines.join('\n').replace(/^\n+/u, '').trimEnd()
    if (!markdown) continue
    if (!evidence.has(markdown)) evidence.set(markdown, [])
    evidence.get(markdown).push(...block.citations)
  }
  for (const [markdown, citations] of evidence) {
    const cited = new Set()
    for (const citation of citations) {
      const key = citation.url || JSON.stringify([citation.filename, citation.sha256])
      if (!notes.has(key)) notes.set(key, {number: notes.size + 1, citation: {...citation}, evidence: new Map()})
      const note = notes.get(key)
      if (!note.citation.title && citation.title) note.citation.title = citation.title
      if (!note.citation.bibtex && citation.bibtex) note.citation.bibtex = citation.bibtex
      const locator = (citation.page ? 'p. ' + citation.page + ' ' : '') + (citation.observation ? '(observation) ' : '')
      const quote = locator + citation.quote.trim()
      if (!note.evidence.has(quote)) note.evidence.set(quote, note.number + '.' + (note.evidence.size + 1))
      cited.add(note.evidence.get(quote))
    }
    const markers = [...cited].map(n => '[^' + n + ']').join('')
    if (/(?:^|\n) *\|[^\n]*\|$/u.test(markdown)) body.push(markdown.slice(0, -1) + markers + ' |')
    else if (/^(?: {0,3}(?:~{3,}|\x60{3,}|\$\$)|\\\[)/u.test(markdown)) body.push(markdown, markers)
    else body.push(markdown + markers)
  }
  if (!notes.size) body.push('No finding could be verified from the retrieved sources.')
  if (issues.length) body.push(issues.map(item => '> ' + inline(item)).join('\n>\n'))
  if (notes.size) body.push('---')
  const title = '# ' + inline(edition.title || (notes.size && !issues.length ? question : 'Partial research report'))
  const headings = articleHeadings(parser.parse([title, ...body].join('\n\n'), {}))
  const toc = headings.filter(h => h.level === 'h2').map(h => '- [' + inline(h.title) + '](#' + encodeURIComponent(h.id) + ')').join('\n')
  const request = question.split(/\r\n?|\n/u).map(line => '> ' + quotedText(line)).join('  \n')
  const parts = [title, request]
  if (toc) parts.push(toc)
  parts.push(...body)
  for (const {citation, evidence} of notes.values()) {
    const source = citation.url ? (citation.title ? '[' + inline(citation.title) + '](' + link(citation.url) + ')' : link(citation.url)) : 'Attachment: ' + inline(citation.filename)
    let bibliography = evidence.has(citation.bibtex) ? undefined : citation.bibtex
    for (const [quote, label] of evidence) {
      const note = ['[^' + label + ']: ' + source]
      if (bibliography) {
        note.push(bibliography.split('\n').map(line => '    ' + line).join('\n'))
        bibliography = undefined
      }
      note.push(evidenceMarkdown(quote).split(/\r\n?|\n/u).map(line => '    > ' + line).join('\n'))
      parts.push(note.join('\n\n'))
    }
  }
  return parts.join('\n\n') + '\n'
}
