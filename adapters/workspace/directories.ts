import type { Binding } from '../../machine/control/step.ts'
import type { Tool } from '../../machine/control/tool.ts'
import { validateInput } from '../../machine/control/tool-definition.ts'
import { address } from '../../machine/memory/value.ts'
import type { BundleLimits } from '../../machine/memory/bundle.ts'
import { readDirectory, directoryLimits, directoryBundleLimits } from './directory.ts'
import { Workspace, Refusal, workspacePath } from './workspace.ts'

// This grant covers retained directory snapshots shared by the machine, not
// arbitrary addressed values, executions, or compositions. No mutable registry.
export type DirectoryContent = Readonly<{
  admit(bytes: Uint8Array): Promise<string>
  export(root: string, limits: BundleLimits): Promise<Uint8Array>
}>

export function directoryTools(workspace: Workspace, content: DirectoryContent): readonly Binding[] {
  const version = address({ workspace: workspace.version, limits: directoryLimits, bundle: directoryBundleLimits })
  return [false, true].map(write => {
    const name = write ? 'export_directory' : 'import_directory'
    const definition = { name, description: write
      ? 'Restore a retained directory snapshot to an absent workspace path. Requires root from import_directory or an explicitly admitted directory bundle. Restores exact bytes and empty directories; refuses existing destinations and other content types. Parent must exist. All directory snapshots are shared under this grant.'
      : 'Retain a selected workspace directory as an immutable bundle graph. Captures every regular file, including binary bytes and empty directories, within 1024 entries, 32 levels, 1 MiB per file and 16 MiB total. Refuses links and partial capture. Returns a root for export_directory. This is a bounded observation, not an atomic filesystem snapshot. Its root identifies directory content for export_directory; it is not a prepared agent, a UI document or authority to execute captured files.',
    input: { type: 'object' as const, properties: { path: workspacePath, ...(write ? { root: { type: 'string' as const, description: 'Exact retained directory snapshot root. Copy the import_directory receipt unchanged. Agent, package and history roots have different formats and cannot be restored as directories.' } } : {}) },
      required: write ? ['path', 'root'] : ['path'], additionalProperties: false }, output: { type: 'object' as const } }
    const tool: Tool = { definition, async execute(args, call) {
      validateInput(definition, args)
      const { path, root } = args as { path: string; root?: string }
      call.signal.throwIfAborted()
      try {
        if (write) {
          // The strict directory decoder refuses history and composition roots.
          // The adapter gets only these two content operations.
          const bundle = await content.export(root!, directoryBundleLimits)
          return { isError: false, content: await workspace.restore(path, bundle, call.signal) }
        }
        const bundle = await workspace.capture(path, call.signal)
        const { root: expected, directory: _, ...totals } = readDirectory(bundle)
        call.signal.throwIfAborted()
        const accepted = await content.admit(bundle)
        if (accepted !== expected) throw new Error('Directory admission returned a different root')
        return { isError: false, content: { path, root: accepted, ...totals } }
      } catch (error) {
        if (error instanceof Refusal) return { isError: true, content: error.message }
        throw error
      }
    } }
    return { id: name, version, tool }
  })
}
