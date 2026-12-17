import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {createReadStream} from 'node:fs'
import {readFile, stat} from 'node:fs/promises'
import {createServer} from 'node:http'
import {join, relative} from 'node:path'
import {pipeline} from 'node:stream/promises'
import {promisify} from 'node:util'
import type {Target} from '../adapters/distribution/release.ts'
import {berryEntry} from '../cli/installation.ts'

const execute = promisify(execFile)

export async function installCLI(files: string, directory: string, repository: string, signal?: AbortSignal) {
  const windows = process.platform === 'win32', name = windows ? 'install.ps1' : 'install.sh'
  const profile = join(directory, 'home [CLI]'), data = join(directory, 'data [CLI]')
  const home = windows ? join(directory, 'installed [CLI]') : process.platform === 'darwin'
    ? join(profile, 'Library/Application Support/Berry/cli') : join(data, 'berry/cli')
  const bin = windows ? join(directory, 'bin [CLI]') : join(profile, '.local/bin')
  const executable = join(bin, windows ? 'berry.cmd' : 'berry')
  const env: NodeJS.ProcessEnv = {...process.env, BERRY_REPOSITORY: repository, BERRY_CONFIG_DIR: directory, BERRY_AUTO_UPDATE: '0',
    BERRY_INSTALL_DIR: windows ? relative(directory, home) : undefined, XDG_DATA_HOME: data,
    ...windows ? {BERRY_BIN_DIR: relative(directory, bin)} : {HOME: profile, SHELL: '/bin/sh', BERRY_BIN_DIR: undefined},
    BERRY_INSTALLER_URL: repository + '/' + name,
    BERRY_CLI_EXECUTABLE: executable}
  // Windows PowerShell must not inherit PowerShell 7's module paths through Node.
  if (windows) for (const key of Object.keys(env)) if (key.toUpperCase() === 'PSMODULEPATH') delete env[key]
  const bootstrap = (pipeline: boolean) => execute(windows ? 'powershell.exe' : 'sh', windows
    ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...pipeline
      ? ['-Command', '$ErrorActionPreference = "Stop"; $ProgressPreference = "SilentlyContinue"; irm $env:BERRY_INSTALLER_URL | iex; '
        + 'if ((Get-Command berry).Path -ne $env:BERRY_CLI_EXECUTABLE) { throw "Installed command is not discoverable" }; berry --version; exit $LASTEXITCODE']
      : ['-File', join(files, name)]]
    : pipeline ? ['-c', 'curl -fsSL "$BERRY_INSTALLER_URL" | sh'] : [join(files, name)], {
      // A temporary PATH in the installer process must not mask a missing login registration.
      windowsHide: true, env: windows ? env : {...env, PATH: bin + ':' + env.PATH}, cwd: directory, timeout: 360000, signal})
  const launch = async (command: '--help' | 'session list --json' | 'runtime start' | 'runtime stop' = '--help') => {
    const timeout = AbortSignal.timeout(60000)
    const lifetime = signal && command !== 'runtime stop' ? AbortSignal.any([signal, timeout]) : timeout
    const result = await execute(windows ? 'powershell.exe' : 'sh', windows
      ? ['-NoProfile', '-NonInteractive', '-Command', '& $env:BERRY_CLI_EXECUTABLE ' + command + '; exit $LASTEXITCODE']
      : ['-c', '. "$HOME/.profile" && [ "$(command -v berry)" = "$BERRY_CLI_EXECUTABLE" ] && exec berry "$@"', 'sh', ...command.split(' ')],
    {windowsHide: true, env, cwd: directory, signal: lifetime, timeout: 60000})
    lifetime.throwIfAborted()
    return result
  }
  const install = async (pipeline: boolean) => {
    const transfer = await bootstrap(pipeline)
    assert.match(transfer.stderr, /Downloading Berry.*#+\s+100(?:\.0+)?%[\r\n]+[^\r\n]*Verifying.*Extracting.*Installing.*Setting up.*Cleaning up/s,
      'The completed download must lead directly into checksum verification and the remaining install phases')
    assert.match(transfer.stdout, /Berry installed/)
  }
  await install(true)
  try {
    const ready = (await launch('runtime start')).stdout.trim()
    assert.match(ready, /^Local runtime running at http:\/\/127\.0\.0\.1:\d+$/)
    assert.deepEqual(JSON.parse((await launch('session list --json')).stdout).items, [])
  } finally {await launch('runtime stop')}
  assert.match((await launch()).stdout, /^Usage: berry /)
  const checksum = join(files, 'berry.tar.gz.sha256'), expected = await readFile(checksum, 'utf8')
  const installed = join(home, expected.trim())
  return {executable, node: join(installed, windows ? 'node.exe' : 'node'), entry: await berryEntry(installed), install, launch, env}
}

export async function serveCLI(files: string, build: number, target: Target, interruptArchive = false) {
  const archive = join(files, 'berry.tar.gz'), size = (await stat(archive)).size
  let resumed = false
  let nextArchive = interruptArchive ? 'interrupt' : ''
  const prefix = `/v1/packages/cli/${build}/${target}/files/`
  const server = createServer({requestTimeout: 300000, headersTimeout: 5000}, (request, response) => {
    const url = new URL(request.url!, 'http://127.0.0.1')
    if (url.pathname === '/install' && url.searchParams.get('target') === target) {
      response.writeHead(302, {Location: prefix + 'berry.tar.gz.sha256'}).end(); return
    }
    if (['/install.sh', '/install.ps1'].includes(url.pathname)) {
      response.writeHead(302, {Location: prefix + url.pathname.slice(1)}).end(); return
    }
    const file = url.pathname.slice(prefix.length)
    if (!url.pathname.startsWith(prefix) || !['install.sh', 'install.ps1', 'berry.tar.gz', 'berry.tar.gz.sha256'].includes(file)) {
      response.writeHead(404).end(); return
    }
    if (file === 'berry.tar.gz') {
      if (nextArchive === 'corrupt') {
        nextArchive = ''
        response.writeHead(200, {'Content-Length': 1}).end('!')
        return
      }
      if (nextArchive === 'interrupt') {
        nextArchive = ''
        response.writeHead(200, {'Content-Length': size})
        void pipeline(createReadStream(archive, {end: Math.floor(size / 2) - 1}), response, {end: false})
          .finally(() => response.destroy()).catch(() => {})
        return
      }
      if (request.headers.range) {
        const match = /^bytes=(\d+)-$/.exec(request.headers.range), start = Number(match?.[1])
        if (!Number.isSafeInteger(start) || start < 0 || start >= size) {response.writeHead(416).end(); return}
        resumed ||= start > 0
        response.writeHead(206, {'Content-Length': size - start, 'Content-Range': `bytes ${start}-${size - 1}/${size}`})
        void pipeline(createReadStream(archive, {start}), response).catch(() => response.destroy())
        return
      }
      response.setHeader('Content-Length', size)
    }
    void pipeline(createReadStream(join(files, file)), response).catch(() => response.destroy())
  })
  await new Promise<void>((resolve, reject) => {server.once('error', reject); server.listen(0, '127.0.0.1', resolve)})
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Installer fixture did not bind a port')
  const origin = `http://127.0.0.1:${address.port}`
  return {origin, get resumed() {return resumed}, corruptNextArchive() {nextArchive = 'corrupt'}, async close() {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }}
}
