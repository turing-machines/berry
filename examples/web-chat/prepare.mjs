import manifest from './berry.json' with {type: 'json'}
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'
import {agentBrowserBuild} from '../../scripts/agent-browser.mjs'
import {licenseNotices} from '../../berry-ui/scripts/license-notices.mjs'

export async function prepareChat() {
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const directory = new URL(manifest.ui + '/', import.meta.url)
  const result = await build({...agentBrowserBuild, entryPoints: ['examples/web-chat/browser.jsx'],
    outfile: fileURLToPath(new URL('chat.js', directory)), format: 'esm', write: true, legalComments: 'inline',
    supported: {'template-literal': false}})
  const notices = await licenseNotices([result.metafile.inputs], new URL('../../package.json', import.meta.url))
  const licenses = await Promise.all(['LICENSE', 'berry-ui/shared/assets/icons/LICENSE', 'berry-ui/shared/assets/icons/MATERIAL-LICENSE']
    .map(path => readFile(join(root, path), 'utf8')))
  await writeFile(new URL('NOTICES.txt', directory), [...licenses, notices].join('\n\n').trimEnd() + '\n')
}

if (import.meta.main) await prepareChat()
