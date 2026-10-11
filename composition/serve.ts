import {credentialEnvironment} from './credential-environment.ts'
import { assemblyConfiguration, buildAssembly, openAssembly, startAssembly } from './assembly.ts'
import { HostComponents } from './components.ts'
import { Host } from './host.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import {usageResource} from './usage.ts'
import {hostConfiguration} from './host-configuration.ts'
import {readHostedAccount} from '@berry/cloud-client/machines'

const args = process.argv.slice(2)
const bundleIndex = args.indexOf('--bundle')
const bundlePath = bundleIndex < 0 ? undefined : args.splice(bundleIndex, 2)[1]
const [state, declaration, workspace, ...extra] = args
let installed: HostComponents | undefined
let host: Host | undefined
try {
  if (!state || extra.length || bundleIndex >= 0 && (!bundlePath || declaration)
    || args.some(value => value.startsWith('--'))) throw new Error('Usage: npm start -- <state-file> [assembly.yaml] [workspace] | <state-file> --bundle <bundle>')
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
  let stopping = false
  const stop = () => {stopping = true; void host?.close()}
  process.once('SIGINT', stop); process.once('SIGTERM', stop)
  try {
    let reopen: boolean
    do {
      reopen = false
      let current: Awaited<ReturnType<typeof openAssembly>> | undefined
      const modelsAvailable = () => {
        // Finish only an unstarted, already-authorized initial configuration.
        // Existing executions, retained ceilings and component choices are never
        // changed by catalog discovery or by opening another browser window.
        if (!current || !host || stopping || reopen || current.machine.executions.length) return
        reopen = true
        const original = host
        setImmediate(() => {if (!stopping && host === original) void original.close()})
      }
      installed = await new HostComponents({ workspace: workspace ?? process.cwd(), state, ...hostConfiguration(process.env),
        ...(account ? {hostedAccount: account, accountModelsAvailable: modelsAvailable} : {}),
        credentialEnvironment: credentialEnvironment(process.env),
        environment: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8',
          ...Object.fromEntries(['SystemRoot', 'TEMP', 'TMP', 'PATHEXT'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : [])) } }, undefined, assemblyConfiguration(bytes)).open()
      current = await openAssembly(state, bytes, installed, {}, fetch, installed.code, undefined, installed.files, process.env.BERRY_BUDGET_USD)
      const {machine, assembly} = current
      let executionId: string | undefined
      try {
        executionId = await startAssembly(machine, assembly, Date.now())
        const usage = usageResource(assembly.usage)
        host = new Host(machine, { entry: assembly.entry, limits: assembly.limits, token, bind,
          entrySelection: assembly.entrySelection, startup: assembly.startup,
          ...(process.env.BERRY_CLIENT_ORIGIN === undefined ? {} : { clientOrigin: process.env.BERRY_CLIENT_ORIGIN }),
          ...(executionId === undefined ? {} : { executionId }) }, new SystemClock(), () => [...installed!.channels(machine), usage])
      } catch (error) {await machine.close(); throw error}
      try {
        if (stopping) await host.close()
        else {
          const url = await host.listen(port)
          console.log(JSON.stringify({ url, machineId: machine.id, ...(executionId === undefined ? {} : { executionId }) }))
        }
        await host.closed
      } finally {
        try {await host.close()} finally {await installed.close()}
        host = undefined; installed = undefined; current = undefined
      }
    } while (reopen && !stopping)
  } finally {
    process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop)
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Host failed')
  process.exitCode = 1
} finally {
  try {
    try { await host?.close() }
    finally { await installed?.close() }
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Host cleanup failed')
    process.exitCode = 1
  }
}
