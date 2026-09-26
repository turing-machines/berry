import type { Machine } from '../machine/machine.ts'
import { address, immutable, type Json } from '../machine/memory/value.ts'
import type { Binding } from '../machine/control/step.ts'
import type { Tool } from '../machine/control/tool.ts'
import { validateInput, type Schema } from '../machine/control/tool-definition.ts'
import type { Clock } from '../machine/control/clock.ts'
import { validateLimits, type Limits } from '../machine/control/limits.ts'
import { buildComposition } from './build.ts'
import type { Source } from './compile.ts'

export const developmentNames = Object.freeze(['build_agent', 'install_agent', 'start_agent', 'inspect_agent'])

// Starting an agent creates separate bounded work and returns its receipt. It
// never holds a scheduler slot waiting for that work or claims to be a child call.
export function developmentTools(machine: Machine, permissions: readonly string[],
  allowance: Omit<Limits, 'deadline'> & Readonly<{ timeout: number }>, clock: Clock,
  defaults: readonly string[] = permissions): readonly Binding[] {
  const grants = immutable(permissions), limits = immutable(allowance), defaultGrants = immutable(defaults)
  validateLimits({ ...limits, deadline: limits.timeout }, 0)
  if (new Set(grants).size !== grants.length || defaultGrants.some(id => !grants.includes(id))) throw new Error('Invalid development grants')
  const version = address({ implementation: 'development-v1', grants, limits, defaults: defaultGrants })
  const strings: Schema = { type: 'array', items: { type: 'string' } }
  const authorized = (root: string) => {
    const installed = machine.installations.find(item => item.root === root)?.installation
    if (!installed || installed.permissions.some(id => !grants.includes(id))) throw new Error('Installation is outside the development grant')
    return installed
  }
  function binding(name: string, description: string, properties: Readonly<Record<string, Schema>>, required: readonly string[],
    execute: (args: Record<string, Json>, call: Parameters<Tool['execute']>[1]) => Json | Promise<Json>): Binding {
    const definition = immutable({ name, description, input: { type: 'object' as const, properties, required, additionalProperties: false },
      output: { type: 'object' as const } })
    return { id: name, version, tool: { definition, async execute(args, call) {
      call.signal.throwIfAborted()
      try {
        validateInput(definition, args)
        return { isError: false, content: await execute(args as Record<string, Json>, call) }
      } catch (error) {
        return { isError: true, content: { error: error instanceof Error ? error.message : 'Development operation failed' } }
      }
    } } }
  }
  return [
    binding('build_agent', 'Build and retain a native agent or routine library. Returns a composition root; does not install or run it.', {
      sources: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content'], additionalProperties: false } },
      entry: { type: 'string', description: 'Native entry name. Omit for a library with explicit exports.' },
      exports: strings, requirements: strings,
      imports: { type: 'array', items: { type: 'object', properties: {
        name: { type: 'string' }, root: { type: 'string', description: 'Accepted library installation root.' }, export: { type: 'string' },
      }, required: ['name', 'root', 'export'], additionalProperties: false } },
    }, ['sources'], async args => ({ root: await machine.admit(buildComposition(args.sources as readonly Source[],
      args.entry as string | undefined ?? null, args.exports as readonly string[] | undefined ?? [],
      args.requirements as readonly string[] | undefined ?? [],
      (args.imports as readonly Readonly<{ name: string; root: string; export: string }>[] | undefined ?? []).map(item => ({
        name: item.name, export: item.export, bundle: machine.export(authorized(item.root).composition.$ref),
      })))) })),
    binding('install_agent', 'Bind a retained composition to permitted machine resources. Returns an immutable installation and its callable exports.', {
      root: { type: 'string' }, permissions: strings,
    }, ['root'], async args => {
      const requested = args.permissions as readonly string[] | undefined ?? defaultGrants
      if (requested.some(id => !grants.includes(id))) throw new Error('Requested permissions exceed the development grant')
      const root = await machine.install(machine.export(args.root as string), requested)
      return { root, exports: machine.installations.find(item => item.root === root)!.installation.exports }
    }),
    binding('start_agent', 'Start an installed export as separate bounded work. Returns immediately; inspect its execution to obtain the result.', {
      root: { type: 'string' }, entry: { type: 'string' },
      input: { type: 'string', description: 'Optional text input for the exported routine.' },
    }, ['root', 'entry'], async (args, call) => {
      authorized(args.root as string)
      const { timeout, ...budget } = limits
      const executionId = await machine.startInstalled(args.root as string, args.entry as string, args.input,
        { ...budget, deadline: clock.now() + timeout }, `agent:${address(call.id).slice(7)}`)
      return { executionId }
    }),
    binding('inspect_agent', 'Inspect work started through start_agent. Reading does not restart it or renew its limits.', {
      executionId: { type: 'string' },
    }, ['executionId'], args => {
      const execution = machine.inspect(args.executionId as string)
      if (!execution.requestId?.startsWith('agent:')) throw new Error('Execution was not started through start_agent')
      const installed = machine.installations.find(item => item.installation.exports.some(entry => entry.target === execution.target.id))
      if (!installed) throw new Error('Execution has no installed export')
      authorized(installed.root)
      return { executionId: execution.id, outcome: execution.outcome }
    }),
  ]
}
