import manifest from '../agents/deep-researcher/berry.json' with {type: 'json'}
import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'
import {agentBrowserBuild} from './agent-browser.mjs'
import {writePortableArticle} from '../berry-ui/scripts/portable-article.mjs'

const root = new URL('../', import.meta.url), directory = fileURLToPath(root)
const worker = {absWorkingDir: directory, bundle: true, minify: true, format: 'esm'}
// The worker and browser use the same Markdown parser.
const web = new URL(manifest.ui + '/', new URL('agents/deep-researcher/', root))
const markdown = await build({...worker, entryPoints: ['berry-ui/shared/article-markdown.ts'],
  metafile: true, outfile: 'agents/deep-researcher/js/markdown-it.mjs'})
const html = await build({...worker, stdin: {contents: "export {convert} from 'html-to-text'; export {pageMetadata, challenged} from './adapters/web/html.ts'", resolveDir: directory},
  metafile: true, outfile: 'agents/deep-researcher/js/html-to-text.mjs'})
await build({...worker, stdin: {contents: "export {mediaFormat} from './utils/file-format.ts'; export {utf8Length} from './utils/utf8.ts'", resolveDir: directory},
  outfile: 'agents/deep-researcher/js/source-content.mjs'})
await writePortableArticle(web, {...agentBrowserBuild, entryPoints: ['agents/deep-researcher/js/browser.jsx']},
  [markdown.metafile.inputs, html.metafile.inputs])
