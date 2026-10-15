import {credentialEnvironment} from './credential-environment.ts'
import {buildAssembly} from './assembly.ts'
import {runHost} from './run-host.ts'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import {hostConfiguration} from './host-configuration.ts'
import {readHostedAccount} from '@berry/cloud-client/machines'
import {NodeLogging} from '../adapters/log/node.ts'
import {logError} from '../utils/log.ts'
import {shareEgress} from '../adapters/http/egress.ts'

shareEgress()

const args = process.argv.slice(2)
const bundleIndex = args.indexOf('--bundle')
const bundlePath = bundleIndex < 0 ? undefined : args.splice(bundleIndex, 2)[1]
const [state, sourceOrWorkspace, explicitWorkspace, ...extra] = args
const declaration = bundleIndex < 0 ? sourceOrWorkspace : undefined
const workspace = bundleIndex < 0 ? explicitWorkspace : sourceOrWorkspace
let phase = 'configuration'
const logging = new NodeLogging({service: 'machine', ...(process.env.BERRY_LOG ? {level: process.env.BERRY_LOG} : {}),
  ...(process.env.BERRY_ARTIFACT_ID ? {artifactId: process.env.BERRY_ARTIFACT_ID} : {}),
  ...(process.env.BERRY_LOG_FILE ? {file: process.env.BERRY_LOG_FILE} : {})})
const log = logging.log
try {
  if (!state || extra.length || bundleIndex >= 0 && (!bundlePath || explicitWorkspace)
    || args.some(value => value.startsWith('--'))) throw new Error('Usage: npm start -- <state-file> [assembly.yaml] [workspace] | <state-file> --bundle <bundle> [workspace]')
  const token = process.env.BERRY_SERVER_TOKEN
  if (!token) throw new Error('BERRY_SERVER_TOKEN is required')
  const port = Number(process.env.BERRY_SERVER_PORT ?? '8080')
  const bind = process.env.BERRY_SERVER_BIND ?? 'loopback'
  if (bind !== 'loopback' && bind !== 'all-ipv4') throw new Error('BERRY_SERVER_BIND must be loopback or all-ipv4')
  const accountPath = process.env.BERRY_HOSTED_ACCOUNT
  const accountBytes = accountPath === undefined ? undefined : readFileSync(accountPath)
  if (accountBytes && accountBytes.length > 4096) throw new Error('Hosted account projection exceeds 4096 bytes')
  const account = accountBytes ? readHostedAccount(JSON.parse(accountBytes.toString('utf8'))) : undefined
  const bytes = bundlePath ? readFileSync(bundlePath)
    : await buildAssembly(declaration ?? fileURLToPath(new URL('../assemblies/assistant/machine.yaml', import.meta.url)))
  const cancellation = new AbortController()
  const stop = () => {
    log.emit('info', 'process.stop-requested')
    cancellation.abort()
  }
  process.once('SIGINT', stop); process.once('SIGTERM', stop)
  try {
    phase = 'activation'
    await runHost({bundle: bytes, token, port, bind,
      ...(process.env.BERRY_CLIENT_ORIGIN === undefined ? {} : {clientOrigin: process.env.BERRY_CLIENT_ORIGIN}),
      ...(process.env.BERRY_BUDGET_USD === undefined ? {} : {budgetUSD: process.env.BERRY_BUDGET_USD}),
      components: {workspace: workspace ?? process.cwd(), state, ...hostConfiguration(process.env),
        ...(account ? {hostedAccount: account} : {}),
        credentialEnvironment: credentialEnvironment(process.env),
        environment: {PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8',
          LC_ALL: process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8',
          ...Object.fromEntries(['SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'PATHEXT'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))}}},
      cancellation.signal, value => console.log(JSON.stringify(value)), log).closed
  } finally {
    process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop)
  }
} catch (error) {
  log.emit('error', 'process.failed', {...logError(error), phase})
  process.exitCode = 1
} finally {
  await logging.close()
}
