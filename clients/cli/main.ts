import { compose } from '../../composition/compose.ts'
import { buildAssembly, loadAssembly, loadBundle, checkAssembly } from '../../composition/assembly.ts'
import { components } from '../../composition/components.ts'
import { develop } from '../../composition/development.ts'
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, statSync } from 'node:fs'
import { bundleLimits, validateBundleLimits } from '../../machine/memory/bundle.ts'
import { writeBundle } from './export.ts'

const raw = process.argv.slice(2)
let installed: Awaited<ReturnType<typeof components>> | undefined
async function main(): Promise<void> {
  function option(name: string): string | undefined {
    const index = raw.indexOf(name)
    if (index < 0) return undefined
    const value = raw[index + 1]
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${name}`)
    raw.splice(index, 2)
    if (raw.includes(name)) throw new Error(`Duplicate option: ${name}`)
    return value
  }
  const assemblyPath = option('--assembly'), bundlePath = option('--bundle'), workspace = option('--workspace')
  const maxBytes = option('--max-bytes'), maxValues = option('--max-values')
  const allowance = { bytes: maxBytes === undefined ? bundleLimits.bytes : Number(maxBytes),
    values: maxValues === undefined ? bundleLimits.values : Number(maxValues) }
  validateBundleLimits(allowance)
  if (assemblyPath && bundlePath) throw new Error('Select an assembly source or a built bundle')
  if (raw.some(value => value.startsWith('--'))) throw new Error('Unknown CLI option')
  const [command, path, ...args] = raw
  if ((maxBytes !== undefined || maxValues !== undefined) && !['export', 'restore'].includes(command ?? '')) throw new Error('Bundle limits require export or restore')
  if (!path || !['build', 'export', 'restore', 'run', 'develop', 'run-installed', 'inspect', 'resume', 'cancel', 'reconcile'].includes(command ?? '')) {
    throw new Error('Usage: cli build <assembly.yaml> <bundle> | export <history> <bundle> | restore <bundle> <empty-history> | run <history> [text] | develop <history> <request> | run-installed <history> <installation> <entry> [text] | inspect <history> | resume <history> <execution-id> | cancel <history> <execution-id> | reconcile <history> <call-id> <reason> [--assembly <yaml> | --bundle <bundle>] [--workspace <directory>]')
  }
  if (!['run', 'develop', 'run-installed'].includes(command!) && args.length !== (command === 'inspect' ? 0 : command === 'reconcile' ? 2 : 1)) throw new Error('Unexpected or missing command argument')
  if (command === 'run-installed' && args.length < 2) throw new Error('run-installed requires an installation root and exported entry')
  if (command === 'develop' && !args.length) throw new Error('develop requires a creation request')
  const executes = ['run', 'resume', 'develop', 'run-installed'].includes(command!)
  if ((assemblyPath || bundlePath || workspace) && !executes) throw new Error('Assembly, bundle and workspace options require run or resume')
  if (command === 'build') {
    const bytes = buildAssembly(path)
    writeFileSync(args[0]!, bytes, { flag: 'wx', mode: 0o600 })
    return
  }
  if (command === 'restore') {
    if (statSync(path).size > allowance.bytes) throw new Error('Bundle byte limit exceeded')
    const machine = await compose(args[0]!, [], 1, { bundle: readFileSync(path), bundleLimits: allowance })
    try { console.log(JSON.stringify({ machineId: machine.id, revision: machine.revision })) }
    finally { await machine.close() }
    return
  }
  if (executes) installed = await components(workspace ? { workspace, state: path,
    environment: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } } : undefined)
  const keys = {
    ...(process.env.ANTHROPIC_API_KEY ? { anthropic: process.env.ANTHROPIC_API_KEY } : {}),
    ...(process.env.OPENROUTER_API_KEY ? { openrouter: process.env.OPENROUTER_API_KEY } : {}),
  }
  const assembly = executes ? (bundlePath ? loadBundle(readFileSync(bundlePath), installed!.bindings, keys, fetch, installed!.code)
    : loadAssembly(assemblyPath ?? fileURLToPath(new URL(command === 'develop' || command === 'run-installed'
      ? '../../assemblies/development.yaml' : '../../assemblies/text.yaml', import.meta.url)), installed!.bindings, keys, fetch, installed!.code)) : undefined
  if (command === 'export' || command === 'reconcile') statSync(path)
  const development = command === 'develop' || command === 'run-installed' ? (await develop(path, assembly!)) : undefined
  const machine = development?.machine ?? (await compose(path, assembly?.bindings ?? [], assembly?.limits.concurrency ?? 1,
    assembly ? { load: assembly.load } : {}))
  const abort = new AbortController()
  const interrupt = () => abort.abort()
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', interrupt)
  try {
    if (assembly) {
      checkAssembly(machine, assembly)
      if (command === 'run') await machine.admit(assembly.bundle)
    }
    if (command === 'export') await writeBundle(args[0]!, machine.exportStream(undefined, allowance), abort.signal)
    else if (command === 'inspect') console.log(JSON.stringify({ machineId: machine.id, executions: machine.executions,
      unresolvedCalls: machine.unresolvedCalls, installations: machine.installations }, null, 2))
    else if (command === 'reconcile') {
      await machine.reconcile(args[0]!, args[1]!)
      console.log(JSON.stringify({ machineId: machine.id, unresolvedCalls: machine.unresolvedCalls }, null, 2))
    }
    else if (command === 'cancel') {
      await machine.cancel(args[0]!)
      console.log(JSON.stringify(machine.inspect(args[0]!), null, 2))
    } else {
      const { entry, limits } = assembly!
      const { timeout, ...allowance } = limits
      const budget = { ...allowance, deadline: Date.now() + timeout }
      const id = command === 'develop' ? (await machine.startInstalled(development!.root, 'developer', args.join(' '), budget))
        : command === 'run-installed' ? (await machine.startInstalled(args[0]!, args[1]!, args.length > 2 ? args.slice(2).join(' ') : undefined, budget))
        : command === 'run' ? (await machine.start(entry.target, args.length ? args.join(' ') : undefined, entry.permissions, budget)) : args[0]!
      const outcome = await machine.run(id, abort.signal)
      console.log(JSON.stringify({ machineId: machine.id, executionId: id, outcome,
        ...(development ? { installations: machine.installations.map(item => ({ root: item.root, exports: item.installation.exports })) } : {}) }, null, 2))
      if (outcome.status !== 'completed') process.exitCode = 1
    }
  } finally {
    process.removeListener('SIGINT', interrupt)
    process.removeListener('SIGTERM', interrupt)
    await machine.close()
  }
}
try { await main() }
catch (error) {
  console.error(error instanceof Error ? error.message : 'Machine failed')
  process.exitCode = 1
} finally {
  try { await installed?.close() }
  catch (error) {
    console.error(error instanceof Error ? error.message : 'Component cleanup failed')
    process.exitCode = 1
  }
}
