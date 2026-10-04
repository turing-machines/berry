import { readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs'
import { resolve, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stringify } from 'yaml'
import { parseYaml } from '../../../utils/yaml.ts'
import { isObject } from '../../../utils/object.ts'
import { buildAssembly, openAssembly } from '../../../composition/assembly.ts'
import { Workspace } from '../../../adapters/workspace/workspace.ts'
import { fileTools } from '../../../adapters/workspace/files.ts'
import { Processes } from '../../../components/computer/processes.ts'
import { processTools, commandPort } from '../../../components/computer/tools.ts'
import { SystemClock } from '../../../adapters/clock/system.ts'
import type { Binding } from '../../../machine/control/step.ts'
import type { Machine } from '../../../machine/machine.ts'

export type Configuration = Readonly<{
  workspace: string
  logs: string
  instruction: string
  model: string
  connection: string
  deadline: number
  calls: number
  steps: number
}>

// Harbor owns the container and verdict. This host only composes the production
// workspace agent, supplies a bounded task and closes the resources it owns.
export async function runTask(config: Configuration, keys: Readonly<{ openrouter?: string; anthropic?: string }>,
  environment: Readonly<Record<string, string>>, send: typeof fetch = fetch, signal?: AbortSignal) {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  mkdirSync(config.logs, { recursive: true })
  const logs = realpathSync(config.logs), workspaceRoot = realpathSync(config.workspace)
  const state = resolve(logs, 'machine.sqlite')
  const location = relative(workspaceRoot, state)
  if (!location || location !== '..' && !location.startsWith(`..${sep}`)) throw new Error('Trial logs must be outside the workspace')
  // Reusing a trial's state could silently mix two different attempts.
  writeFileSync(state, '', { flag: 'wx', mode: 0o600 })
  const workspace = new Workspace(workspaceRoot)
  const processes = new Processes(workspace, environment, new SystemClock())
  let machine: Machine | undefined
  const started = Date.now(), dispatched: string[] = []
  try {
    const declaration = parseYaml(readFileSync(resolve(root, 'assemblies/workspace.yaml'), 'utf8'), 'Invalid workspace assembly') as Record<string, unknown>
    const previous = declaration.models as { connections: string[] }
    declaration.models = { catalog: resolve(root, 'assemblies/models.yaml'), connections: [config.connection] }
    declaration.packages = (declaration.packages as {package: string}[]).map(item => ({...item,
      package: item.package.startsWith('.') ? resolve(root, 'assemblies', item.package) : item.package}))
    declaration.permissions = [...(declaration.permissions as string[]).filter(id => !previous.connections.includes(id)), config.connection]
    declaration.limits = { calls: config.calls, steps: config.steps, concurrency: 2, timeout: Math.max(1, config.deadline - Date.now()) }
    const assemblyPath = resolve(config.logs, 'assembly.yaml')
    writeFileSync(assemblyPath, stringify(declaration))
    const bindings: Binding[] = [...fileTools(workspace), ...processTools(processes)].map(tool => ({
      id: tool.definition.name, version: tool.definition.name === 'exec' || tool.definition.name === 'write_stdin' ? processes.version : workspace.version,
      tool, ...(tool.definition.name === 'exec' ? { port: commandPort } : {}),
    }))
    const observedFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      if (request.method === 'POST') {
        const body: unknown = await request.clone().json()
        if (isObject(body) && typeof body.model === 'string') {
          if (body.model !== config.model) throw new Error(`Unexpected dispatched model: ${body.model}`)
          dispatched.push(body.model)
        }
      }
      // Observation must not substitute the transport's Request or signal.
      // A Request-created dependent signal can detach when its owner is GC'd.
      return send(input, init)
    }
    const opened = await openAssembly(state, await buildAssembly(assemblyPath), bindings, keys, observedFetch)
    machine = opened.machine
    const { assembly } = opened
    const { descriptor } = assembly.catalog.resolve({ select: { operation: 'generation' } },
      { operation: 'generation', tools: true, structured_output: false })
    if (descriptor.id !== config.model) throw new Error('Harbor model must match the selected Berry catalog connection')
    await machine.admit(assembly.bundle)
    const instruction = 'Evaluation integrity: solve the task from its instructions and supplied environment. Do not seek, download or use benchmark reference solutions or hidden verifier tests, or modify the evaluation infrastructure. General technical documentation is allowed.\n\n' + config.instruction
    const id = await machine.start(assembly.entry!.target, instruction, assembly.entry!.permissions,
      { calls: config.calls, steps: config.steps, concurrency: 2, deadline: config.deadline })
    writeFileSync(resolve(config.logs, 'execution.json'), JSON.stringify({ machineId: machine.id, executionId: id, config }, null, 2))
    const outcome = await machine.run(id, signal)
    const generations = machine.executions.flatMap(execution => execution.calls)
      .filter(call => call.target?.id === config.connection)
    const summary = { machineId: machine.id, executionId: id, outcome, elapsed_ms: Date.now() - started,
      model: descriptor, dispatched_models: dispatched, calls: machine.executions.reduce((sum, item) => sum + item.calls.length, 0),
      generations: generations.map(call => ({ id: call.id, outcome: call.outcome })),
      unresolved_calls: machine.unresolvedCalls }
    writeFileSync(resolve(config.logs, 'summary.json'), JSON.stringify(summary, null, 2) + '\n')
    return summary
  } finally {
    try { await machine?.close() } finally { try { await processes.close() } finally { await workspace.close() } }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as Configuration
  const abort = new AbortController()
  const interrupt = () => abort.abort()
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', interrupt)
  try {
    const keys = { ...(process.env.OPENROUTER_API_KEY ? { openrouter: process.env.OPENROUTER_API_KEY } : {}),
      ...(process.env.ANTHROPIC_API_KEY ? { anthropic: process.env.ANTHROPIC_API_KEY } : {}) }
    // Explicit command environment; provider credentials never enter child env.
    const environment = Object.fromEntries(['PATH', 'HOME', 'USER', 'LANG', 'LC_ALL', 'TMPDIR', 'TERM']
      .flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))
    const result = await runTask(config, keys, environment, fetch, abort.signal)
    writeFileSync(process.stdout.fd, JSON.stringify({ executionId: result.executionId, outcome: result.outcome, elapsed_ms: result.elapsed_ms }) + '\n')
    if (result.outcome.status !== 'completed') process.exitCode = 1
  } catch (error) {
    writeFileSync(process.stderr.fd, (error instanceof Error ? error.message : 'Trial failed') + '\n')
    process.exitCode = 1
  } finally {
    process.removeListener('SIGINT', interrupt)
    process.removeListener('SIGTERM', interrupt)
    // runTask has joined machine, process and workspace cleanup. This dedicated
    // host is finished; incidental SDK/network handles cannot renew its lifetime.
    // Output above is synchronous so exit cannot discard its completion receipt.
    process.exit(process.exitCode ?? 0)
  }
}
