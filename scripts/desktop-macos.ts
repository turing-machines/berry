import {execFile, spawnSync} from 'node:child_process'
import {existsSync, lstatSync, readFileSync, realpathSync} from 'node:fs'
import {userInfo} from 'node:os'
import {join, resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {promisify} from 'node:util'
import {readDesktopProcess} from '../clients/desktop/lifetime.ts'
import {macPath, updateMacDesktop} from './desktop-macos-update.ts'

const execute = promisify(execFile)
const sessionKeys = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH'] as const
type Options = {source?: string; destination?: string; profile?: string; expectedInstalled?: string; assembly?: string; isolated: boolean; repack: boolean}

export function macDesktopOptions(args: readonly string[]): Options {
  const value: Options = {isolated: false, repack: false}
  const names = {'--source': 'source', '--destination': 'destination', '--profile': 'profile',
    '--expected-installed': 'expectedInstalled', '--machine-config': 'assembly'} as const
  const seen = new Set<string>()
  for (let index = 0; index < args.length; index++) {
    const name = args[index]!
    if (seen.has(name)) throw new Error('Duplicate macOS desktop option: ' + name)
    seen.add(name)
    if (name === '--isolated') {value.isolated = true; continue}
    if (name === '--repack-history') {value.repack = true; continue}
    const key = names[name as keyof typeof names], argument = args[++index]
    if (!key || !argument || argument.startsWith('--') || argument.length > 4096 || /[\0\r\n]/.test(argument))
      throw new Error('Usage: npm run desktop -- [--source <Berry.app>] [--destination <Berry.app>] [--profile <directory>] [--expected-installed sha256:<identity>] [--repack-history] [--isolated --machine-config <assembly.yaml>]')
    value[key] = argument
  }
  if (value.expectedInstalled && !/^sha256:[a-f0-9]{64}$/.test(value.expectedInstalled)) throw new Error('Invalid installed macOS artifact identity')
  if (value.isolated && (!value.profile || !value.destination) || value.assembly && !value.isolated)
    throw new Error('An isolated macOS launch requires explicit profile and destination; assembly overrides require isolation')
  return value
}

export function macLaunchEnvironment(account: Readonly<{homedir: string; username: string; shell: string | null}>,
  session: Readonly<Record<string, string | undefined>>, temporary: string): Record<string, string> {
  return {HOME: account.homedir, USER: account.username, LOGNAME: account.username, SHELL: account.shell ?? '/bin/zsh', TMPDIR: temporary,
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8', ...Object.fromEntries(sessionKeys.flatMap(key => session[key] ? [[key, session[key]!]] : []))}
}

async function launchEnvironment(): Promise<Record<string, string>> {
  const observed = await Promise.allSettled(sessionKeys.map(async key => {
    const {stdout} = await execute('/bin/launchctl', ['getenv', key], {encoding: 'utf8', timeout: 3000, maxBuffer: 16384})
    return [key, stdout.replace(/\n$/, '')] as const
  }))
  const session = Object.fromEntries(observed.flatMap(result => result.status === 'fulfilled' ? [result.value] : []))
  const {stdout} = await execute('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], {encoding: 'utf8', timeout: 3000, maxBuffer: 4096})
  return macLaunchEnvironment(userInfo(), session, stdout.trim())
}

export function macProcessTable(output: string): ReadonlyMap<number, string> {
  if (output.length > 8 * 1024 * 1024) throw new Error('macOS process observation exceeds its bound')
  const result = new Map<number, string>()
  for (const line of output.split('\n')) {
    if (!line.trim()) continue
    const value = /^\s*([1-9]\d*)\s+(.+)$/.exec(line)
    if (!value || !Number.isSafeInteger(Number(value[1]))) throw new Error('Invalid macOS process observation')
    result.set(Number(value[1]), value[2]!)
  }
  return result
}

async function processes() {
  const {stdout} = await execute('/bin/ps', ['-ww', '-axo', 'pid=,comm='], {encoding: 'utf8', timeout: 3000,
    maxBuffer: 8 * 1024 * 1024, env: {PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C'}})
  return macProcessTable(stdout)
}

function endpoint(profile: string): {pid: number; url: string; token: string; machineId: string} | undefined {
  const file = join(profile, 'machine/connection.json')
  if (!existsSync(file)) return
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8192 || stat.mode & 0o077) throw new Error('Local machine endpoint must be a private regular file')
  const value = JSON.parse(readFileSync(file, 'utf8'))
  const url = new URL(value.url)
  if (!Number.isSafeInteger(value.pid) || value.pid < 1 || url.origin !== value.url || url.hostname !== '127.0.0.1'
    || url.protocol !== 'http:' || typeof value.token !== 'string' || !/^[\x21-\x7e]{32,256}$/.test(value.token)
    || typeof value.machineId !== 'string') throw new Error('Invalid local machine endpoint')
  return value
}

async function until<T>(milliseconds: number, observe: () => Promise<T | undefined>, message: string): Promise<T> {
  const end = Date.now() + milliseconds
  do {
    const value = await observe()
    if (value !== undefined) return value
    await delay(200)
  } while (Date.now() < end)
  throw new Error(message)
}

export async function macDesktop(args: readonly string[]): Promise<void> {
  if (process.platform !== 'darwin') throw new Error('Native macOS delivery requires a Mac')
  const options = macDesktopOptions(args), account = userInfo()
  const destination = macPath(options.destination ?? (existsSync('/Applications/Berry.app') ? '/Applications/Berry.app' : join(account.homedir, 'Applications/Berry.app')))
  const profile = macPath(options.profile ?? join(account.homedir, 'Library/Application Support/Berry Language Machine'))
  if (!options.source) {
    const npm = process.env.npm_execpath
    if (!npm) throw new Error('Use npm run desktop')
    const catalog = join(destination, 'Contents/Resources/runtime/host/adapters/json-render/dist')
    const result = spawnSync(process.execPath, [npm, 'run', 'desktop:build', '--', 'darwin', process.arch], {
      stdio: 'inherit', timeout: 600000, env: {...process.env, ...(existsSync(join(catalog, 'catalog.json')) ? {BERRY_UI_CATALOG_SOURCE: catalog} : {})}})
    if (result.error || result.status !== 0) throw new Error('macOS build failed: ' + (result.error?.message ?? result.status))
  }
  const source = resolve(options.source ?? `clients/desktop/release/mac${process.arch === 'arm64' ? '-arm64' : ''}/Berry.app`)
  const environment = await launchEnvironment()
  if (options.isolated) {
    environment.HOME = profile
    environment.BERRY_SERVER_PORT = '0'
    if (options.assembly) environment.BERRY_MACHINE_CONFIG = resolve(options.assembly)
  }
  const executable = join(destination, 'Contents/MacOS/Berry'), node = join(destination, 'Contents/Resources/runtime/node/bin/node')
  const profileArguments = options.profile ? [`--user-data-dir=${profile}`] : []
  const stop = async () => {
    const record = await readDesktopProcess(join(profile, 'desktop-process.json')), table = await processes(), saved = endpoint(profile)
    const incumbent = record && table.get(record.pid) === record.executable ? record : undefined
    if (incumbent && incumbent.executable !== realpathSync(executable)) throw new Error('This profile belongs to another running Berry installation')
    const shells = [...table].filter(([, path]) => path === executable)
    if (shells.some(([pid]) => pid !== incumbent?.pid)) throw new Error('Another profile or unobserved shell uses this Berry bundle; independent trials require a separate application copy')
    if (saved && table.has(saved.pid) && (!incumbent || table.get(saved.pid) !== node))
      throw new Error('The local backend has no confirmed shell owner in this installation')
    if (!incumbent) return
    const result = spawnSync(executable, [...profileArguments, '--berry-quit'], {env: environment, stdio: 'ignore', timeout: 15000})
    if (result.error || result.status !== 0) throw new Error('The installed Berry did not accept its bounded Quit request')
    await until(30000, async () => {
      const current = await processes()
      return current.get(incumbent.pid) !== incumbent.executable && (!saved || current.get(saved.pid) !== node) ? true : undefined
    }, 'The original Berry shell or owned runtime has not confirmed exit; no replacement was performed')
  }
  const restart = async (candidate: string) => {
    const {macArtifact} = await import(new URL('../clients/desktop/signature.mjs', import.meta.url).href)
    const artifactId = await macArtifact(destination) as string
    const result = spawnSync('/usr/bin/open', ['-n', '-a', destination, '--args', ...profileArguments, ...(options.isolated ? ['--client-port=0'] : [])],
      {env: environment, stdio: 'ignore', timeout: 15000})
    if (result.error || result.status !== 0) throw new Error('The installed macOS application could not be opened')
    return until(60000, async () => {
      const record = await readDesktopProcess(join(profile, 'desktop-process.json')), saved = endpoint(profile)
      if (!record || record.executable !== realpathSync(executable) || record.artifactId !== artifactId || !saved) return
      const table = await processes()
      if (table.get(record.pid) !== record.executable || table.get(saved.pid) !== node) return
      try {
        const response = await fetch(saved.url + '/machine', {headers: {authorization: 'Bearer ' + saved.token}, signal: AbortSignal.timeout(2000)})
        if (!response.ok || (await response.json()).machineId !== saved.machineId) return
      } catch {return}
      return {candidate, artifactId, shellPid: record.pid, runtimePid: saved.pid, machineId: saved.machineId, profile, executable: record.executable}
    }, 'The installed macOS shell/runtime did not reach verified startup; the previous bundle remains retained')
  }
  const receipt = await updateMacDesktop(source, destination, join(profile, 'machine/machine.sqlite'), stop,
    {restart, repack: options.repack, ...(options.expectedInstalled === undefined ? {} : {expectedInstalled: options.expectedInstalled})})
  console.log(JSON.stringify(receipt))
}
