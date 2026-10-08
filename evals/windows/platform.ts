import {execFileSync} from 'node:child_process'
import {join, resolve, win32} from 'node:path'
import {access, realpath} from 'node:fs/promises'

export type DesktopRuntime = Readonly<{
  identity: string; executable: string; node: string; job: string; root: string; playwright: string; playwrightVersion: string
}>
export function windowsPath(path: string): string {
  if (win32.isAbsolute(path) && !path.startsWith('/')) return path
  if (process.platform === 'win32') return resolve(path)
  return execFileSync('wslpath', ['-w', resolve(path)], {encoding: 'utf8'}).trim()
}
export function hostPath(path: string): string {
  if (process.platform === 'win32' || path.startsWith('/')) return path
  return execFileSync('wslpath', ['-u', path], {encoding: 'utf8'}).trim()
}
// Windows CommandLineToArgvW quoting; never invoke a shell for scenario arguments.
export function windowsArgument(value: string): string {
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1') + '"'
}
export async function prepareDesktop(source: string, directory: string, node: string, dependencies: string): Promise<DesktopRuntime> {
  // Windows cannot traverse a worktree's WSL dependency symlink.
  const appPackage = join(await realpath(dependencies), 'berry-evaluation-anchor.cjs')
  const result = execFileSync(hostPath(node), [windowsPath(resolve(source, 'evals/windows/prepare.mjs')),
    windowsPath(directory), windowsPath(appPackage)], {encoding: 'utf8', timeout: 900000, maxBuffer: 1048576})
  const runtime = JSON.parse(result.trim()) as DesktopRuntime
  if (!/^[a-f0-9]{64}$/.test(runtime.identity)) throw new Error('Invalid desktop identity')
  // This is a deployment receipt; the isolated cache is read-only during trials.
  await access(hostPath(runtime.executable))
  return runtime
}
