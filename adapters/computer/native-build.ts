import {chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {dirname, join} from 'node:path'

// node-pty 1.1.0 publishes both macOS spawn helpers as mode 0644
// (microsoft/node-pty#919). Correct permissions during preparation, never from a
// running runtime or after signing. The lockfile remains the byte authority.
export function preparePty(root: string, platform: string, arch: string): void {
  const dependency = join(root, 'node_modules/node-pty')
  if (JSON.parse(readFileSync(join(dependency, 'package.json'), 'utf8')).version !== '1.1.0')
    throw new Error('Review PTY native preparation before changing the pinned dependency')
  if (platform === 'linux') {
    if (process.platform !== platform || process.arch !== arch) throw new Error('Linux PTY requires a native target build')
    const npm = process.env.npm_execpath
    if (!npm) throw new Error('Prepare native dependencies through npm')
    // The installed Node distribution already owns matching headers. Fetching
    // them again exhausted CI's preparation deadline before compilation began.
    // Run only install: npm rebuild also runs the unsupported ES5 prepare step.
    const result = spawnSync(process.execPath, [npm, 'run', 'install', '--foreground-scripts'], {
      cwd: dependency, stdio: 'inherit', timeout: 180000,
      env: {...process.env, npm_package_config_node_gyp_nodedir: dirname(dirname(process.execPath))},
    })
    if (result.status !== 0) throw new Error('Native PTY preparation failed', {cause: result.error ?? result.signal ?? result.status})
    return
  }
  const directory = join(dependency, 'prebuilds', `${platform}-${arch}`)
  const regular = (name: string) => {
    const file = join(directory, name), stat = lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink() || !stat.size) throw new Error('PTY requires a regular native binary: ' + name)
    return file
  }
  regular(platform === 'win32' ? 'conpty.node' : 'pty.node')
  if (platform === 'win32') {
    // node-pty#887: each ConPTY output worker serves one socket. Its listener
    // survives EOF and keeps Node alive. Close admission when that socket
    // connects; the accepted stream still drains the terminal's final bytes.
    const file = join(dependency, 'lib/worker/conoutSocketWorker.js')
    const source = readFileSync(file, 'utf8'), pipe = '        conoutSocket.pipe(workerSocket);'
    const once = '        server.close()\n' + pipe
    if (!source.includes(pipe)) throw new Error('Review the pinned ConPTY output worker')
    if (!source.includes(once)) {
      const temporary = file + '.' + randomUUID()
      try {
        writeFileSync(temporary, source.replace(pipe, once), {flag: 'wx'})
        renameSync(temporary, file)
      } finally {rmSync(temporary, {force: true})}
    }
  }
  if (platform === 'darwin') chmodSync(regular('spawn-helper'), 0o755)
}

// Only the generated distribution uses this pruning step. Source dependency
// installations retain their other host prebuilds for independent checkouts.
// The package keeps its JavaScript and this target's prebuilds; its sources,
// build files and the second ConPTY copy only build it.
export function stagePty(root: string, platform: string, arch: string): void {
  preparePty(root, platform, arch)
  const dependency = join(root, 'node_modules/node-pty'), directory = join(dependency, 'prebuilds')
  for (const name of ['binding.gyp', 'deps', 'node-addon-api', 'scripts', 'src', 'third_party', 'typings']) rmSync(join(dependency, name), {recursive: true, force: true})
  for (const name of readdirSync(directory)) if (name !== `${platform}-${arch}`) {
    if (!/^(win32|darwin|linux)-(x64|arm64)$/.test(name)) throw new Error('Review the unexpected PTY prebuild layout: ' + name)
    rmSync(join(directory, name), {recursive: true, force: true})
  }
  if (platform === 'win32') {
    // node-pty resolves build/Release first. Its bundled ConPTY loader uses
    // MAX_PATH for the DLL beside the addon; the multiarch directory pushed
    // this path past the limit in an installed CLI. Ship one native tree.
    const native = join(dependency, 'build/Release')
    mkdirSync(dirname(native), {recursive: true})
    renameSync(join(directory, `${platform}-${arch}`), native)
    rmSync(directory, {recursive: true})
    for (const file of readdirSync(native)) if (file.endsWith('.pdb')) rmSync(join(native, file))
  }
}
