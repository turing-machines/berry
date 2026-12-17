import {docs} from '../.source/server'
import {loader, llms} from 'fumadocs-core/source'
import {createFromSource} from 'fumadocs-core/search/server'
import publication from '../publication.json'

export {publication}
export const source = loader({baseUrl: '/', source: docs.toFumadocsSource()})
export function docsUrl(path: string) {
  return new URL(path, publication.documentationOrigin).href
}

export const docsLlms = llms(source, {
  renderPage: async page => `# ${page.data.title}\n\n${page.data.description ?? ''}\n\nSource: ${publication.sourceUrl}\nBuild: ${publication.runtime}\nURL: ${docsUrl(page.url)}\n\n${await page.data.getText('processed')}`,
})
export const search = createFromSource(source, {
  tokenizer: {
    language: 'english',
    stemming: true,
    stopWords: ['a', 'an', 'and', 'are', 'can', 'do', 'does', 'for', 'how', 'i', 'in', 'is', 'my', 'of', 'the', 'to', 'what', 'with'],
  },
})
