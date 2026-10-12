import { spawn } from 'node:child_process'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { HostComponents } from '../../composition/components.ts'
import { buildAssembly, openAssembly, startAssembly } from '../../composition/assembly.ts'
import { Host } from '../../composition/host.ts'
import { SystemClock } from '../../adapters/clock/system.ts'
import { Api } from '../../clients/shared/api.ts'
import { token } from './server-bindings.ts'

export async function machineClient(t: TestContext, state: string, source = 'assemblies/machine.yaml', network: typeof fetch = fetch, keys: Record<string, string> = {}) {
  const installed = await new HostComponents().open()
  const {machine, assembly} = await openAssembly(state, await buildAssembly(source), installed, keys, network, installed.code)
  const executionId = await startAssembly(machine, assembly, Date.now())
  const host = new Host(machine, {entry: assembly.entry, entrySelection: assembly.entrySelection, startup: assembly.startup, limits: assembly.limits, token,
    ...(executionId ? {executionId} : {})}, new SystemClock(), installed.channels(machine))
  const url = await host.listen()
  const close = async () => { try { await host.close() } finally { await installed.close() } }
  t.after(close)
  return {machine, assembly, host, close, url, api: new Api({url, token}, fetch),
    run: (...args: string[]) => cli(args, {BERRY_MACHINE_URL: url, BERRY_SERVER_TOKEN: token})}
}

export async function cli(args: string[], env: NodeJS.ProcessEnv = {}, success = true): Promise<any> {
  const child = spawn(process.execPath, ['clients/cli/main.ts', ...args], {env: {...process.env, ...env}, stdio: ['ignore', 'pipe', 'pipe']})
  let output = '', errors = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { errors += chunk })
  // This bounds the entire child, including module loading under host backoff;
  // command-specific deadlines still belong to the CLI and machine owners.
  let timedOut = false
  const timer = setTimeout(() => {timedOut = true; child.kill('SIGKILL')}, 120000)
  try {
    const {code, signal} = await new Promise<{code: number | null; signal: NodeJS.Signals | null}>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (code, signal) => resolve({code, signal}))
    })
    assert.equal(timedOut, false, `CLI ${args[0]} exceeded its 120-second fixture deadline\n${errors}${output}`)
    assert.equal(signal, null, `CLI ${args[0]} terminated with ${signal}\n${errors}${output}`)
    if (!success) { assert.notEqual(code, 0); return errors }
    assert.equal(code, 0, errors + output)
    return JSON.parse(output)
  } finally { clearTimeout(timer) }
}
