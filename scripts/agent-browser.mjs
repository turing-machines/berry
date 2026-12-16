import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {browserBuild} from '../berry-ui/renderers/browser-build.mjs'
import {publicSourceImports} from './public-package.ts'

const root = fileURLToPath(new URL('../', import.meta.url))

export const agentBrowserBuild = {
  ...browserBuild,
  absWorkingDir: root,
  alias: {...browserBuild.alias, ...publicSourceImports('ui', root), ...publicSourceImports('sdk', root)},
  // esbuild leaves regex literals outside its ASCII conversion. Preserve
  // citeproc's multilingual separators in the checked-in browser bundles.
  plugins: [{name: 'citeproc-ascii', setup(build) {
    build.onLoad({filter: /[/\\]citeproc_commonjs\.js$/}, async ({path}) => ({
      contents: (await readFile(path, 'utf8')).replace(/[^\x00-\x7f]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')),
    }))
  }}],
}
