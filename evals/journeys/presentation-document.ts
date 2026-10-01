import {readPackageArchive} from '../../adapters/packages/archive.ts'
import type {Page} from '../../clients/app/node_modules/playwright-core/index.js'

export type SlideEvidence = Readonly<{part: string; texts: readonly string[]; notes: string; shapes: number}>

// Inspect the downloaded document rather than a model's claim about its export.
// OPC relationships determine slide order; ZIP entry order does not.
export async function presentationDocument(page: Page, bytes: Uint8Array, signal: AbortSignal): Promise<readonly SlideEvidence[]> {
  const archive = await readPackageArchive(bytes, signal)
  const files = Object.fromEntries([...archive].filter(([name]) => name.endsWith('.xml') || name.endsWith('.rels'))
    .map(([name, content]) => [name, new TextDecoder('utf-8', {fatal: true}).decode(content)]))
  return page.evaluate(files => {
    const xml = (name: string) => {
      const text = files[name]
      if (!text) throw new Error('Missing PPTX part: ' + name)
      const doc = new DOMParser().parseFromString(text, 'application/xml')
      if (doc.getElementsByTagName('parsererror').length) throw new Error('Malformed PPTX XML: ' + name)
      return doc
    }
    const elements = (doc: Document | Element, local: string) => [...doc.getElementsByTagNameNS('*', local)]
    const resolve = (base: string, target: string) => new URL(target, 'https://document.invalid/' + base).pathname.slice(1)
    const relationships = (part: string) => {
      const slash = part.lastIndexOf('/'), path = part.slice(0, slash + 1) + '_rels/' + part.slice(slash + 1) + '.rels'
      return new Map(elements(xml(path), 'Relationship').map(item => {
        if (item.getAttribute('TargetMode') === 'External') return [item.getAttribute('Id'), null]
        return [item.getAttribute('Id'), {target: resolve(part, item.getAttribute('Target') ?? ''), type: item.getAttribute('Type') ?? ''}]
      }))
    }
    xml('[Content_Types].xml')
    const manifest = 'ppt/presentation.xml', links = relationships(manifest)
    return elements(xml(manifest), 'sldId').map(item => {
      const id = [...item.attributes].find(attribute => attribute.localName === 'id' && attribute.prefix)?.value
      const relation = links.get(id ?? '')
      if (!relation?.type.endsWith('/slide')) throw new Error('Unresolved slide relationship')
      const part = relation.target, slide = xml(part), shapes = elements(slide, 'sp')
      const text = (node: Document | Element) => elements(node, 't').map(value => value.textContent ?? '')
      const note = [...relationships(part).values()].find(value => value?.type.endsWith('/notesSlide'))
      return {part, texts: shapes.map(shape => elements(shape, 'p').map(paragraph => text(paragraph).join('')).join('\n')),
        shapes: shapes.length, notes: note ? text(xml(note.target)).join('\n') : ''}
    })
  }, files)
}
