import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {basename, dirname, join} from 'node:path'
import {tmpdir} from 'node:os'
import {discoverRuntimes, inspectRuntime} from '../../adapters/discovery/executables.ts'
import {fileURLToPath} from 'node:url'

// The controlled executable speaks ACP over its real stdin/stdout. Its native
// archive and credential home stay isolated from the developer's account.
export async function controlledACP(t: {signal: AbortSignal; after(cleanup: () => Promise<void>): void}, id: string, title: string, interactive = false) {
  const root = await mkdtemp(join(tmpdir(), 'berry-acp-native-'))
  const cwd = join(root, 'project'), home = join(root, 'home'), profile = join(root, 'profile')
  t.after(() => rm(root, {recursive: true, force: true, maxRetries: 10, retryDelay: 100}))
  await Promise.all([cwd, home, profile].map(path => mkdir(path)))
  const peer = fileURLToPath(new URL('./acp-sessions-peer.mjs', import.meta.url))
  const profiles = [{id: 'controlled', title, commands: {[process.platform]: [basename(process.execPath)]}, args: [peer]}]
  const place = {platform: process.platform, workspace: cwd, paths: [dirname(process.execPath)]}
  const candidate = (await discoverRuntimes(profiles, place, t.signal)).candidates[0]!
  const {integrity} = await inspectRuntime(candidate, place, profiles, t.signal)
  const configuration = join(root, 'accounts.json')
  await writeFile(configuration, JSON.stringify({accounts: [{id, title, configuration: {runtime: {candidate, integrity},
    cwd, home, seconds: 30, session: {interaction: interactive, authentication: interactive}}}]}))
  return {root, cwd, home, profile, configuration}
}
