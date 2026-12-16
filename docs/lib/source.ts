import {docs} from '../.source/server'
import {loader, llms} from 'fumadocs-core/source'
import {createFromSource} from 'fumadocs-core/search/server'
import publication from '../publication.json'

export {publication}
export const source = loader({baseUrl: '/', source: docs.toFumadocsSource()})
export const docsLlms = llms(source, {
  renderPage: async page => `# ${page.data.title}\n\n${page.data.description ?? ''}\n\nSource: ${publication.runtime}\nURL: ${page.url}\n\n${await page.data.getText('processed')}`,
})
export const search = createFromSource(source)
