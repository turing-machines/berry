import type { Binding } from '../../machine/control/step.ts'
import {createHash} from 'node:crypto'
import type { Tool } from '../../machine/control/tool.ts'
import { validateInput } from '../../machine/control/tool-definition.ts'
import { address } from '../../machine/memory/value.ts'
import type { BundleLimits } from '../../machine/memory/bundle.ts'
import { readDirectory, directoryLimits, directoryBundleLimits, type Directory } from './directory.ts'
import { Workspace, Refusal, workspacePath } from './workspace.ts'

// This grant covers retained directory snapshots shared by the machine, not
// arbitrary addressed values, executions, or compositions. No mutable registry.
export type DirectoryContent = Readonly<{
  admit(bytes: Uint8Array): Promise<string>
  export(root: string, limits: BundleLimits): Promise<Uint8Array>
}>

export function directoryTools(installation: string, workspace: Workspace, content: DirectoryContent): readonly Binding[] {
  const version = address({ workspace: workspace.version, limits: directoryLimits, bundle: directoryBundleLimits })
  return ['retain_directory', 'computer.export_directory', 'inspect_directory'].map(operation => {
    const write = operation === 'computer.export_directory', inspect = operation === 'inspect_directory'
    const name = `${installation}.${operation}`
    const definition = { name, description: inspect
      ? 'Inspect a retained directory snapshot: file paths, sizes, SHA-256 digests, executable flags and empty directories. Reads the bounded snapshot without writing the workspace. This grant covers machine-shared directory snapshots, not packages or arbitrary History.'
      : write
        ? `Restore a retained directory snapshot to an absent workspace path. Requires root from ${installation}.retain_directory or an explicitly admitted directory bundle. Restores exact bytes and empty directories; refuses existing destinations and other content types. Parent must exist. All directory snapshots are shared under this grant.`
        : `Retain a selected workspace directory as an immutable bundle graph. Captures every regular file, including binary bytes and empty directories, within 1024 entries, 32 levels, 1 MiB per file and 16 MiB total. Refuses links and partial capture. Returns a root for ${installation}.export_directory or ${installation}.inspect_directory. This is a bounded observation, not an atomic filesystem snapshot. Its root identifies directory content, not a prepared package, a UI document or authority to execute captured files.`,
    input: { type: 'object' as const, properties: { ...(inspect ? {} : {path: workspacePath}),
      ...(write || inspect ? {root: {type: 'string' as const, description: `Exact retained directory snapshot root from ${installation}.retain_directory or a service program receipt. Agent, package and History roots have different formats.`}} : {}) },
      required: inspect ? ['root'] : write ? ['path', 'root'] : ['path'], additionalProperties: false }, output: { type: 'object' as const } }
    const tool: Tool = { definition, async execute(args, call) {
      validateInput(definition, args)
      const { path, root } = args as { path: string; root?: string }
      call.signal.throwIfAborted()
      try {
        if (inspect) {
          const snapshot = readDirectory(await content.export(root!, directoryBundleLimits))
          call.signal.throwIfAborted()
          const files: {path: string; bytes: number; sha256: string; executable: boolean}[] = [], directories: string[] = []
          const walk = (directory: Directory, prefix: string) => {
            for (const child of directory.children) {
              const path = prefix + child.name
              if (child.value.type === 'directory') { directories.push(path); walk(child.value, path + '/'); continue }
              const bytes = Buffer.from(child.value.blob, 'base64')
              files.push({path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), executable: child.value.executable})
            }
          }
          walk(snapshot.directory, '')
          return {isError: false, content: {root: snapshot.root, files, directories, bytes: snapshot.bytes}}
        }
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
