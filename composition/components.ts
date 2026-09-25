import { WordCount } from '../bundles/text/word-count.ts'
import { definition, report } from '../bundles/text/report.ts'
import type { Binding } from '../machine/control/step.ts'
import { Workspace } from '../adapters/workspace/workspace.ts'
import { fileTools } from '../adapters/workspace/files.ts'
import { Exec } from '../adapters/workspace/exec.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { existsSync, realpathSync } from 'node:fs'
import { dirname, basename, resolve, relative, sep } from 'node:path'

// Installed host code. An assembly selects these IDs; it cannot import code.
export function components(options?: Readonly<{ workspace: string; environment: Readonly<Record<string, string>>; state: string }>) {
  const bindings: Binding[] = [
    { id: 'word-count', version: '1', tool: new WordCount() },
    { id: 'text-report', version: '1', definition, step: report },
  ]
  let workspace: Workspace | undefined, exec: Exec | undefined
  if (options) {
    workspace = new Workspace(options.workspace)
    // Resolve the existing prefix too: a symlink must not place history in the workspace.
    function physical(path: string): string {
      return existsSync(path) ? realpathSync(path) : resolve(physical(dirname(path)), basename(path))
    }
    const state = relative(workspace.root, physical(resolve(options.state)))
    if (!state || state !== '..' && !state.startsWith(`..${sep}`)) {
      throw new Error('Machine state must be outside the workspace')
    }
    exec = new Exec(workspace, options.environment, new SystemClock())
    bindings.push(...fileTools(workspace).map(tool => ({ id: tool.definition.name, version: workspace!.version, tool })),
      { id: exec.definition.name, version: exec.version, port: exec.port, tool: exec })
  }
  return { bindings: bindings as readonly Binding[], async close(): Promise<void> {
    try { await exec?.close() } finally { await workspace?.close() }
  } }
}
