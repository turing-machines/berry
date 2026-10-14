import {chmodSync, lstatSync, readFileSync, readdirSync, rmSync} from 'node:fs'
import {join} from 'node:path'

// node-pty 1.1.0 publishes both macOS spawn helpers as mode 0644
// (microsoft/node-pty#919). Correct permissions during preparation, never from a
// running machine or after signing. The lockfile remains the byte authority.
export function preparePty(root: string, platform: string, arch: string): void {
  const dependency = join(root, 'node_modules/node-pty')
  if (JSON.parse(readFileSync(join(dependency, 'package.json'), 'utf8')).version !== '1.1.0')
    throw new Error('Review PTY native preparation before changing the pinned dependency')
  const directory = join(dependency, 'prebuilds', `${platform}-${arch}`)
  const regular = (name: string) => {
    const file = join(directory, name), stat = lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink() || !stat.size) throw new Error('PTY requires a regular native binary: ' + name)
    return file
  }
  regular(platform === 'win32' ? 'conpty.node' : 'pty.node')
  if (platform === 'darwin') chmodSync(regular('spawn-helper'), 0o755)
}

// Only the generated distribution uses this pruning step. Source dependency
// installations retain their other host prebuilds for independent checkouts.
export function stagePty(root: string, platform: string, arch: string): void {
  preparePty(root, platform, arch)
  const directory = join(root, 'node_modules/node-pty/prebuilds')
  for (const name of readdirSync(directory)) if (name !== `${platform}-${arch}`) {
    if (!/^(win32|darwin|linux)-(x64|arm64)$/.test(name)) throw new Error('Review the unexpected PTY prebuild layout: ' + name)
    rmSync(join(directory, name), {recursive: true, force: true})
  }
}
