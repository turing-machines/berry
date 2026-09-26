import { WordCount } from '../bundles/text/word-count.ts'
import { definition, report } from '../bundles/text/report.ts'
import type { Binding } from '../machine/control/step.ts'
import { Workspace } from '../adapters/workspace/workspace.ts'
import { fileTools } from '../adapters/workspace/files.ts'
import { Exec } from '../adapters/workspace/exec.ts'
import { Browser } from '../adapters/browser/browser.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { JavaScript } from '../adapters/code/javascript.ts'
import { existsSync, realpathSync } from 'node:fs'
import { dirname, basename, resolve, relative, sep } from 'node:path'

// Installed host code. An assembly selects these IDs; it cannot import code.
export async function components(options?: Readonly<{ workspace: string; environment: Readonly<Record<string, string>>; state: string;
  browser?: Readonly<{ headless: boolean; executablePath?: string; cdpEndpoint?: string }> }>) {
  const bindings: Binding[] = [
    { id: 'word-count', version: '1', tool: new WordCount() },
    { id: 'text-report', version: '1', definition, step: report },
  ]
  let workspace: Workspace | undefined, exec: Exec | undefined, browser: Browser | undefined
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
    try {
      browser = await Browser.create({ workspace: workspace.root, profile: `${physical(resolve(options.state))}.browser`,
        environment: options.environment, headless: options.browser?.headless ?? true,
        ...(options.browser?.cdpEndpoint ? { cdpEndpoint: options.browser.cdpEndpoint } : {}),
        ...(options.browser?.executablePath ? { executablePath: options.browser.executablePath } : {}) })
      bindings.push(...browser.tools.map(tool => ({ id: tool.definition.name, version: browser!.version, tool })))
    } catch (error) { await exec.close(); await workspace.close(); throw error }
  }
  const code = new JavaScript()
  return { bindings: bindings as readonly Binding[], code, resources: browser ? [browser.view] : [], async close(): Promise<void> {
    try { await code.close() } finally {
      try { await browser?.close() } finally { try { await exec?.close() } finally { await workspace?.close() } }
    }
  } }
}
