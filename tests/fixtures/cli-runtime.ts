import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {on, once} from 'node:events'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {Berry} from '../../sdk/client/api.ts'
import {cliInvocation, selectRuntime} from './cli-process.ts'
import {LocalEndpoint} from '../../cli/local-endpoint.ts'
import {parseLog} from '../../utils/log.ts'

export async function launch(t: {signal: AbortSignal; after(cleanup: () => Promise<void> | void): void},
  directory: string, file?: string, store?: string, environment: NodeJS.ProcessEnv = {}, workspace?: string, foregroundArgs = ['--foreground']) {
  const token = 'isolated-process-token'
  const env: NodeJS.ProcessEnv = {...process.env, ...environment, BERRY_CONFIG_DIR: directory, BERRY_SERVER_TOKEN: token, BERRY_LOG: environment.BERRY_LOG ?? ''}
  await selectRuntime(env, 'local', directory)
  const child = spawn(...cliInvocation(env, ['runtime', 'start', ...foregroundArgs, ...(file ? [file] : []), '--port', '0', '--json',
    ...(store ? ['--store', store] : []), ...(workspace ? ['--workspace', workspace] : [])]), {
    cwd: directory, env, stdio: ['pipe', 'pipe', 'pipe'],
  })
  const exited = once(child, 'close')
  t.after(async () => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await exited})
  let diagnostic = ''
  child.stderr.setEncoding('utf8').on('data', part => {diagnostic = (diagnostic + part).slice(-262144)})
  const stdio = foregroundArgs.includes('--stdio')
  const lines = createInterface({input: stdio ? child.stderr : child.stdout})
  async function readiness() {
    // The stdio server reserves stdout for RPC. Its startup receipt shares stderr with diagnostics.
    for await (const [line] of on(lines, 'line', {signal: t.signal, close: ['close']})) {
      if (stdio && parseLog(line)) continue
      return JSON.parse(line)
    }
    throw new Error('Host closed its startup stream: ' + diagnostic)
  }
  const {url, entries, storage} = await Promise.race([
    readiness(),
    exited.then((): never => {throw new Error('Host exited before listening: ' + diagnostic)}),
  ]) as {url: string; entries: Record<string, string>; storage: string}
  assert.equal(storage, 'sqlite')
  const client = new Berry({url, token})
  t.after(() => client.dispose())
  return {client, entries, url, token, exited, child, diagnostics: () => diagnostic, async requestIdleStop() {
    const access = JSON.parse(await readFile(join(directory, 'runtime', 'connection.json'), 'utf8'))
    const response = await fetch(url + LocalEndpoint.stopIdlePath, {method: 'POST',
      headers: {authorization: 'Bearer ' + access.managementToken}, signal: t.signal})
    await response.body?.cancel()
    return response.status
  }, async stop(force = false) {
    // Windows terminates a process for both signals. SIGTERM runs the host
    // shutdown handler only on platforms with POSIX signal delivery.
    const signal = force || process.platform === 'win32' ? 'SIGKILL' : 'SIGTERM'
    child.kill(signal)
    assert.deepEqual(await exited, signal === 'SIGKILL' ? [null, signal] : [0, null], diagnostic)
  }}
}
