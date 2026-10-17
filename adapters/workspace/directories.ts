import type { Binding } from '../../machine/control/step.ts'
import {createHash} from 'node:crypto'
import type { Tool } from '../../machine/control/tool.ts'
import { validateInput } from '../../machine/control/tool-definition.ts'
import { address, type Json } from '../../machine/memory/value.ts'
import { readRetainedDirectory, directoryFile, directoryLimits, type Directory } from './directory.ts'
import { Workspace, Refusal, workspacePath } from './workspace.ts'

// This grant covers retained directory snapshots shared by the machine, not
// arbitrary addressed values, executions, or compositions. No mutable registry.
// A snapshot is written and read value by value; no bundle holds it whole.
export type DirectoryContent = Readonly<{
  retain(value: Json): Promise<string>
  value(root: string): Promise<Json>
}>

export function directoryTools(installation: string, workspace: Workspace, content: DirectoryContent): readonly Binding[] {
  const version = address({ workspace: workspace.version, limits: directoryLimits, format: 'directory-pages-v1' })
  return ['retain_directory', 'export_directory', 'inspect_directory'].map(operation => {
    const write = operation === 'export_directory', inspect = operation === 'inspect_directory'
    const name = `${installation}.${operation}`
    const definition = { name, description: inspect
      ? 'Inspect a retained directory snapshot: file paths, sizes, SHA-256 digests, executable flags and empty directories. Reads the snapshot without writing the workspace. This grant covers machine-shared directory snapshots, not packages or arbitrary History.'
      : write
        ? `Restore a retained directory snapshot to an absent workspace path. Requires root from ${installation}.retain_directory or an explicitly admitted directory bundle. Restores exact bytes and empty directories; refuses existing destinations and other content types. Parent must exist. All directory snapshots are shared under this grant.`
        : `Retain a selected workspace directory as an immutable snapshot. Captures every regular file of any size, including binary bytes and empty directories, within ${directoryLimits.entries} entries and ${directoryLimits.depth} levels. Refuses links and partial capture. Returns a root for ${installation}.export_directory or ${installation}.inspect_directory. This is a bounded observation, not an atomic filesystem snapshot. Its root identifies directory content, not a prepared package, a UI document or authority to execute captured files.`,
    input: { type: 'object' as const, properties: { ...(inspect ? {} : {path: workspacePath}),
      ...(write || inspect ? {root: {type: 'string' as const, description: `Exact retained directory snapshot root from ${installation}.retain_directory or a service program receipt. Agent, package and History roots have different formats.`}} : {}) },
      required: inspect ? ['root'] : write ? ['path', 'root'] : ['path'], additionalProperties: false }, output: { type: 'object' as const } }
    const read = (ref: string) => content.value(ref)
    const tool: Tool = { definition, async execute(args, call) {
      validateInput(definition, args)
      const { path, root } = args as { path: string; root?: string }
      call.signal.throwIfAborted()
      try {
        if (inspect) {
          const snapshot = await readRetainedDirectory(read, root!)
          const files: {path: string; bytes: number; sha256: string; executable: boolean}[] = [], directories: string[] = []
          let bytes = 0
          const walk = async (directory: Directory, prefix: string): Promise<void> => {
            for (const child of directory.children) {
              call.signal.throwIfAborted()
              const path = prefix + child.name
              if (child.value.type === 'directory') { directories.push(path); await walk(child.value, path + '/'); continue }
              let size = 0, sha256: string
              if ('file' in child.value) { size = child.value.file.bytes; sha256 = child.value.file.sha256.slice(7) }
              else {
                const hash = createHash('sha256')
                for await (const chunk of directoryFile(read, child.value, call.signal)) { hash.update(chunk); size += chunk.length }
                sha256 = hash.digest('hex')
              }
              bytes += size
              files.push({path, bytes: size, sha256, executable: child.value.executable})
            }
          }
          await walk(snapshot.directory, '')
          return {isError: false, content: {root: snapshot.root, files, directories, bytes}}
        }
        // The strict directory reader refuses history and composition roots.
        if (write) return { isError: false, content: await workspace.restore(path, read, root!, call.signal) }
        return { isError: false, content: { path, ...await workspace.capture(path, value => content.retain(value), call.signal) } }
      } catch (error) {
        if (error instanceof Refusal) return { isError: true, content: error.message }
        throw error
      }
    } }
    return { id: name, version, tool }
  })
}
