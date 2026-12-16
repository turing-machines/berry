import {createHash} from 'node:crypto'
import {array, integer, object, operand, text, completed, track, valueOf} from './tools.ts'
import {sourcesKey, updateList} from './question.mjs'
import {mediaFormat, utf8Length} from './source-content.mjs'

// A suspended source routine resumes through an export of its own module.
export {completed}

const sectionCharacters = 32768

search_sources.description = 'Search the public web and return source URLs, titles and snippets.'
search_sources.input = object({query: text, limit: integer}, ['query'])
export async function search_sources(input, ctx) {
  const {results} = await track(ctx, 'Searching for “' + input.query + '”', () => valueOf(ctx.call('web_search', input)))
  await ctx.io.write({progress: 'Search results for “' + input.query + '”: ' + results.length})
  return results
}

examine.description = 'Open a web document and return its first numbered passage and remaining section keys.'
examine.input = object({url: text, question: text})
export async function examine(input, ctx) {
  const url = documentUrl(input.url)
  if (!url) throw new Error('Expected an HTTP or HTTPS document URL.')
  const source = await captureWeb({url, question: input.question}, ctx)
  // The next investigation has its own model context. Keep an address into the
  // edition, not another copy of its paragraphs. A section can search the entire edition.
  if (source.sections.length || source.pdf) {
    const handle = {url: source.url, ...(source.title && {title: source.title}), sections: source.sections.slice(0, 1),
      ...(source.pdf && {pdf: source.pdf})}
    await updateList(ctx, sourcesKey, existing => {
      const items = [...existing], index = items.findIndex(s => s.url === handle.url)
      items[index < 0 ? items.length : index] = handle
      return {items}
    })
  }
  return firstPassage(source, ctx)
}

delegate_reading.description = 'Delegate a focused reading question about retained sections or a PDF. Returns the reader\'s findings.'
delegate_reading.input = object({question: text, sections: array(text), pdf: operand}, ['question'])
export function delegate_reading(input, ctx) {
  // One reader can spend at most half the remaining calls. The author still needs to inspect the result and finish.
  const calls = Math.floor(ctx.remainingCalls / 2)
  if (calls < 2) throw new Error('Too few calls remain to start a reader. Finish with the available evidence.')
  // The reader publishes progress while it works. Forward it until the outcome arrives.
  return {resume: completed, state: null, wait: {operation: 'call', binding: 'extract_findings', input,
    access: {calls, timeout: Math.max(1, Math.floor(ctx.remainingTimeMs / 2))}, io: {output: 'parent'}}}
}

async function firstPassage({sections: [section, ...remainingSections], ...source}, ctx) {
  return {...source, ...(section && await read_section({section}, ctx)), remainingSections}
}

export const documentUrl = source => webUrl(source)?.split('#')[0]

export async function captureWeb({url: address, question}: {url: string; question: string}, ctx) {
  return track(ctx, 'Opening ' + address, async () => {
    const original = await valueOf(ctx.call('web_download', {url: address, filename: 'source'}))
    const origin = {url: original.url}
    const format = sourceFormat({...original, filename: new URL(origin.url).pathname})
    if (format.kind === 'pdf') {
      const captured = await readPdf(original.file, question, origin, ctx)
      for (const issue of captured.issues) await ctx.io.write({progress: address + ' — ' + issue})
      return captured
    }
    if (!readableText(format)) throw new Error('No text reader for ' + original.mediaType)
    const texts = await sections(ctx, original, origin.url, false, origin)
    return {...origin, sections: await retain(ctx, origin, texts), issues: []}
  })
}

read_section.description = 'Read numbered paragraphs. Supply terms to find passages containing every literal (case-insensitive) across the edition. If none match, nearMatches shows the closest passages and their missing terms so you can refine the query. Narrow the terms if truncated.'
read_section.input = object({section: text, terms: array(text)}, ['section'])
export async function read_section({section, terms}, ctx) {
  if (terms) {
    const match = sectionAddress(section), needles = [...new Set(terms.map(s => s.trim().toLowerCase()))]
    if (!match || !needles.length || needles.some(s => !s)) throw new Error('Supply a retained section and nonblank search terms.')
    const anchor = await readBatch(ctx, match[1])
    if (!anchor?.sections[Number(match[2]) - 1]) throw new Error('Unknown source section')
    const edition = match[1].slice(0, match[1].lastIndexOf('.')), passages = []
    let offset = 0, bytes = 0, best = 0, truncated = false
    for (;;) {
      const key = edition + '.' + offset, batch = key === match[1] ? anchor : await readBatch(ctx, key)
      if (!batch) throw new Error('Unknown source section')
      const {sections, total} = batch
      for (const [i, paragraphs] of sections.entries()) for (const [j, text] of paragraphs.entries()) {
        const lower = text.toLowerCase()
        const missingTerms = needles.filter(term => !lower.includes(term))
        const score = needles.length - missingTerms.length
        if (!score || score < best) continue
        if (score > best) {
          best = score
          passages.length = 0
          bytes = 0
          truncated = false
        }
        // Even after a full page of partial results, a later batch may contain the only exact record.
        if (truncated) continue
        bytes += utf8Length(text)
        if (passages.length && (bytes > sectionCharacters || passages.length >= 40)) {
          truncated = true
          if (!missingTerms.length) return {matches: passages, truncated}
          continue
        }
        passages.push({section: key + '.' + (i + 1), paragraph: j + 1, text, ...(missingTerms.length && {missingTerms})})
      }
      offset += sections.length
      if (offset >= total) return best && best < needles.length
        ? {matches: [], nearMatches: passages, truncated} : {matches: passages, truncated}
    }
  }
  const result = await readSection(ctx, section, new Map())
  if (!result) throw new Error('Unknown source section')
  await ctx.io.write({progress: 'Read passage from ' + (result.url ?? result.filename)})
  return {...result, section}
}

export function webUrl(value, base) {
  if (!value) return
  try {
    const url = new URL(value, base)
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href
  } catch {}
}

export const sourceFormat = part => mediaFormat(part.mediaType, part.filename)
export const readableText = format => format.text || /^(?:text\/)|(?:[+/](?:xml|json)|-flat-xml)$/.test(format.mediaTypes[0])

// A retained operand binds this edition to its origin across page reads.
export async function readPdf(file, question, origin, ctx) {
  const source = {file, origin, question}
  const pdf = await valueOf(ctx.call('content_retain', {value: source}))
  return {pdf, ...await pdfPage(source, 1, undefined, ctx)}
}

read_pdf_page.description = 'Read one numbered page from an opened PDF. Supply visualQuestion to inspect its figure or layout.'
read_pdf_page.input = object({pdf: operand, page: integer, visualQuestion: text}, ['pdf', 'page'])
export async function read_pdf_page({pdf, page, visualQuestion}, ctx) {
  const source = await valueOf(ctx.call('content_read', {operand: pdf}))
  return firstPassage(await pdfPage(source, page, visualQuestion, ctx), ctx)
}

async function pdfPage({file, origin, question}, page, visualQuestion, ctx) {
  const input = {file, pages: [page]}
  const {parts} = await valueOf(ctx.call('pdf_read', input, {permissions: ['pdf_read', 'content_retain']}))
  const {document} = parts[0].data
  const text = document.selected[0].blocks.map(block => block.type === 'text' ? block.text
    : block.cells.map(cell => '[' + (cell.row + 1) + ',' + (cell.column + 1) + '] ' + cell.text).join('\n')).join('\n')
  const pageOrigin = {...origin, page}, sections = text.trim() ? await retain(ctx, pageOrigin, splitText(text)) : []
  const issues = []
  if (!sections.length || visualQuestion) {
    let image = parts.find(part => part.file)
    if (!image && visualQuestion) {
      const rendered = await valueOf(ctx.call('pdf_render', input, {permissions: ['pdf_render', 'content_retain']}))
      image = rendered.parts.find(part => part.file)
    }
    if (image) {
      const visual = await inspectMedia(image, visualQuestion || question, pageOrigin, ctx)
      sections.push(...visual.sections)
      issues.push(...visual.issues)
    }
  }
  if (!sections.length && !issues.length) issues.push('No readable content on page ' + page + '.')
  return {...pageOrigin, pages: document.pages, sections, issues}
}

export async function inspectMedia(media, question, origin, ctx, context = [], refine?) {
  const sections = []
  try {
    const observed = {...origin, observation: true}
    const input = {parts: [{text: question}, ...context, media]}
    // The PDF reader and video sampler have already produced the pixels.
    // The observer returns its reading; this caller retains it with the origin.
    const result = await valueOf(refine || origin.page !== undefined
      ? ctx.call('inspect_attachment', input, {permissions: ['inspect_attachment', 'generation']})
      : ctx.call('inspect_attachment', input, {calls: Math.min(16, ctx.remainingCalls)}))
    async function save(texts) {
      if (texts.length) sections.push(...await retain(ctx, observed, splitText(texts.join('\n\n'))))
    }
    await save(result.observations)
    if (refine && result.followup) await save(await refine(result.followup))
    // Retain the limitation with the observation it qualifies.
    if (sections.length && result.limitation) await save(['Inspection limit: ' + result.limitation])
    return {sections, issues: sections.length ? [] : [result.limitation || 'No media observation was available.']}
  } catch (error) {return {sections, issues: [error.message]}}
}

// Read every byte before publishing any citeable part of the source.
export async function sections(ctx, original, address, documentXml = false, origin?) {
  const decoder = new TextDecoder('utf-8', {fatal: true}), decoded = []
  let offset = 0
  while (offset < original.bytes) {
    const part = await valueOf(ctx.call('files_read', {file: original.file, encoding: 'base64', offset, length: 1 << 20}))
    const bytes = Uint8Array.fromBase64(part.data)
    const end = offset + bytes.length
    if (!bytes.length || part.bytes !== original.bytes || part.sha256 !== original.sha256 || part.range.offset !== offset
      || part.range.bytes !== bytes.length || end > original.bytes || part.range.next !== (end === original.bytes ? null : end)) {
      throw new Error('Incomplete retained source at byte ' + offset)
    }
    decoded.push(decoder.decode(bytes, {stream: end < original.bytes}))
    offset = end
  }
  const document = decoded.join('')
  const type = original.mediaType.split(';')[0].trim().toLowerCase()
  if (['text/csv', 'text/tab-separated-values'].includes(type) || (['text/plain', 'application/octet-stream'].includes(type)
    && /\.(csv|tsv)$/iu.test(address ? new URL(address).pathname : original.filename ?? '')))
    return tabularSections(document)
  if (!documentXml && !/(?:html|xhtml)/i.test(original.mediaType)) return splitText(document)
  const html = await import('./html-to-text.mjs')
  if (!documentXml && html.challenged(document)) throw new Error('The publisher returned a browser verification page.')
  if (address && origin) {
    const {title} = html.pageMetadata(document, address)
    if (title) origin.title = title
  }
  const destination = {pathRewrite: value => webUrl(value, address) ?? '', linkBrackets: ['<', '>']}
  const body = documentXml ? html.convert(document, {wordwrap: false, limits: {maxInputLength: document.length},
    selectors: ['w\\:p', 'a\\:p', 'text\\:p'].map(selector => ({selector, format: 'block',
      options: {leadingLineBreaks: 1, trailingLineBreaks: 1}}))}) : html.convert(document, {
    wordwrap: false, limits: {maxInputLength: document.length}, selectors: [
      {selector: 'img', options: destination}, {selector: 'a', options: destination},
      {selector: 'math', format: 'formula'}, {selector: 'annotation', format: 'skip'},
      {selector: 'pre', format: 'code'},
      {selector: 'figcaption', format: 'block', options: {leadingLineBreaks: 1, trailingLineBreaks: 1}},
      ...['video', 'audio', 'source'].map(selector => ({selector, format: 'media'})),
      {selector: 'table', format: 'dataTable'},
    ], formatters: {
      formula(element, walk, builder) {
        const annotation = element.children.find(child => child.name === 'semantics')?.children.find(child => child.name === 'annotation' && child.attribs.encoding === 'application/x-tex')
        const tex = element.attribs.alttext || annotation?.children[0]?.data
        if (!tex) return walk(element.children, builder)
        if (element.attribs.display === 'block') {
          builder.openBlock({leadingLineBreaks: 2})
          builder.addLiteral('$$\n' + tex.trim() + '\n$$')
          builder.closeBlock({trailingLineBreaks: 2})
        } else {
          // Bracket delimiters still identify inline math directly between digits, as in 8×7B.
          builder.addInline('\\(' + tex.trim() + '\\)')
        }
      },
      code(element, walk, builder) {
        function content(node) {return node.data ?? (node.children ?? []).map(content).join('')}
        const source = content(element).trimEnd()
        const language = element.children[0]?.attribs?.class?.match(/(?:^|\s)language-([\w-]+)/u)?.[1] ?? (/^@\w+\s*[{(]/u.test(source) ? 'bibtex' : '')
        const fence = '`'.repeat(Math.max(3, ...Array.from(source.matchAll(/`+/gu), match => match[0].length + 1)))
        const code = fence + language + '\n' + source + '\n' + fence
        if (origin && language === 'bibtex' && source.includes(address)) origin.bibtex = code
        builder.openBlock({leadingLineBreaks: 2})
        builder.addLiteral(code)
        builder.closeBlock({trailingLineBreaks: 2})
      },
      media(element, walk, builder) {
      const url = webUrl(element.attribs.src, address)
      if (url) builder.addInline(' ' + element.name + ' <' + url + '> ')
      walk(element.children, builder)
    }},
  })
  return splitText(body)
}

export function splitText(body) {
  if (!body.trim()) throw new Error('Empty readable source')
  // Partition model work at paragraph boundaries. Long single paragraphs
  // still progress, and concatenating all sections reproduces the text.
  const sections = []
  for (let start = 0; start < body.length;) {
    let end = Math.min(start + sectionCharacters, body.length)
    if (end < body.length) {
      const paragraph = body.lastIndexOf('\n\n', end - 2)
      if (paragraph >= start) end = paragraph + 2
      else if (body.charCodeAt(end - 1) >= 0xd800 && body.charCodeAt(end - 1) <= 0xdbff) end--
    }
    sections.push(body.slice(start, end).match(/[\s\S]+?(?:\n\s*\n|$)/gu))
    start = end
  }
  return sections
}

// A quoted field may contain record separators. Keep exact record text and
// group rows for reading without making an entire CSV section one citation.
function tabularSections(text) {
  if (!text.trim()) throw new Error('Empty readable source')
  const sections = []
  let rows = [], size = 0, start = 0, quoted = false
  for (let i = 0; i <= text.length; i++) {
    if (text[i] === '"') quoted = !quoted
    if (i !== text.length && (quoted || (text[i] !== '\r' && text[i] !== '\n'))) continue
    if (text[i] === '\r' && text[i + 1] === '\n') i++
    const row = text.slice(start, i + 1)
    start = i + 1
    if (!row) break
    if (rows.length && size + row.length > sectionCharacters) {sections.push(rows); rows = []; size = 0}
    if (row.length > sectionCharacters) sections.push(...splitText(row))
    else {rows.push(row); size += row.length}
  }
  if (rows.length) sections.push(rows)
  return sections
}

// Pack sections into bounded State values. Model reading granularity does
// not determine the number of storage calls. Only the downloaded text crosses
// this boundary. PDF operands travel separately with their edition.
export async function retain(ctx, origin, sections) {
  const edition = createHash('sha256').update(JSON.stringify(origin))
  for (const paragraphs of sections) edition.update(JSON.stringify(paragraphs))
  const snapshot = 'source.' + edition.digest('hex'), keys = []
  let batch = [], bytes = 0
  async function flush() {
    const key = snapshot + '.' + keys.length
    await valueOf(ctx.call('state_cas', {key, expectedVersion: 0, value: {...origin, total: sections.length, sections: batch}}))
    batch.forEach((_, i) => keys.push(key + '.' + (i + 1)))
    batch = []
    bytes = 0
  }
  for (const paragraphs of sections) {
    const size = paragraphs.reduce((n, text) => n + utf8Length(text, 'json-string') + 1, 2)
    if (batch.length && bytes + size > (1 << 20)) await flush()
    batch.push(paragraphs)
    bytes += size
  }
  if (batch.length) await flush()
  return keys
}

export const sectionAddress = key => /^(source\.[\da-f-]+\.\d+)\.([1-9]\d*)$/u.exec(key)

async function readBatch(ctx, key) {
  const {value} = await valueOf(ctx.call('state_read', {key}))
  return value
}

export async function readSection(ctx, key, cache) {
  const match = sectionAddress(key)
  if (!match) return null
  if (cache.has(key)) return cache.get(key)
  const [, snapshot, number] = match
  if (!cache.has(snapshot)) cache.set(snapshot, await readBatch(ctx, snapshot))
  if (!cache.get(snapshot)) return null
  const {sections, total, ...origin} = cache.get(snapshot)
  const paragraphs = sections[Number(number) - 1]
  if (!paragraphs) return null
  const section = {...origin, paragraphs: Object.fromEntries(paragraphs.map((text, i) => [i + 1, text]))}
  cache.set(key, section)
  return section
}
