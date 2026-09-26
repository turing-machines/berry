import { fileURLToPath } from 'node:url'
import { compose } from './compose.ts'
import { checkAssembly, type Assembly } from './assembly.ts'
import { loadSources } from './load.ts'
import { compositionLoader } from '../routines/load.ts'
import { buildComposition } from '../routines/build.ts'
import { developmentTools, developmentNames } from '../routines/development.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { javascript } from '../adapters/code/javascript.ts'

// The host explicitly enables development authority. Created agents receive
// the assembly's external grants, without the developer's ability to start work.
export async function develop(path: string, assembly: Assembly) {
  const tools = new Set(assembly.bindings.filter(binding => 'tool' in binding).map(binding => binding.id))
  const permissions = assembly.permissions.filter(id => tools.has(id))
  const grants = [...permissions, ...developmentNames]
  const machine = await compose(path, assembly.bindings, assembly.limits.concurrency, {
    load: compositionLoader(assembly.catalog, grants, javascript),
    tools: machine => developmentTools(machine, permissions, assembly.limits, new SystemClock()),
  })
  try {
    checkAssembly(machine, assembly)
    await machine.admit(assembly.bundle)
    const sources = loadSources(fileURLToPath(new URL('../bundles/development/main.md', import.meta.url)))
    const root = await machine.install(buildComposition(sources, 'developer', [], developmentNames), grants)
    return { machine, root }
  } catch (error) { await machine.close(); throw error }
}
