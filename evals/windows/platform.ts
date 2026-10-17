import {execFileSync, spawn} from 'node:child_process'
import {join, resolve, win32} from 'node:path'
import {access, mkdir, readFile, readdir, realpath, rename, stat, utimes} from 'node:fs/promises'
import {createHash, randomUUID} from 'node:crypto'
import {lease} from '../lease.ts'

export type DesktopRuntime = Readonly<{
  identity: string; executable: string; node: string; job: string; root: string; playwright: string; playwrightVersion: string
}>
export function retainDesktop(runtime: DesktopRuntime, directory: string): Promise<() => Promise<void>> {
  if (!/^[a-f0-9]{64}$/.test(runtime.identity)) throw new Error('Invalid retained desktop identity')
  return lease('desktop-cache-use:' + runtime.identity + ':' + randomUUID(), directory, hostPath(runtime.root))
}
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
// A Windows program run from here, without a shell, ended with the signal when it
// overruns its bound: WSL ends the direct Windows child of a killed interop stub.
function windows(command: string, args: readonly string[], options: Readonly<{input?: NodeJS.ReadableStream; timeoutMs: number}>): Promise<string> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, {stdio: [options.input ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true})
    let output = '', errors = ''
    child.stdout!.on('data', chunk => {output += chunk})
    child.stderr!.on('data', chunk => {errors = (errors + chunk).slice(-4000)})
    // A child that exits early closes its input; its exit status and stderr,
    // not the writer's EPIPE, report why.
    if (options.input) {child.stdin!.on('error', () => {}); options.input.pipe(child.stdin!)}
    const timer = setTimeout(() => child.kill('SIGKILL'), options.timeoutMs)
    child.on('error', error => {clearTimeout(timer); fail(error)})
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      if (code === 0) done(output)
      else fail(new Error(`${command} ${signal ? `was stopped by ${signal}` : `exited with ${code}`}: ${errors.trim()}`))
    })
  })
}
let localAppData: Promise<string> | undefined
const windowsLocalAppData = () => localAppData ??= process.platform === 'win32' ? Promise.resolve(process.env.LOCALAPPDATA!)
  : windows('/mnt/c/Windows/System32/cmd.exe', ['/d', '/c', 'echo %LOCALAPPDATA%'], {timeoutMs: 30000}).then(output => output.trim())

// A build crosses into Windows once, as one tar stream that Windows tar.exe
// unpacks into a new directory, and is published by one rename once its files
// are on disk: a directory named for a build that holds the build's manifest is
// complete and is used as it is. A host crash once kept the rename of unflushed
// files, leaving the name over zeros; a directory that does not hold its build
// is replaced, never used. Thousands of files read one by one through
// \\wsl.localhost cost a round trip each, so nothing reads them that way. Builds
// live under %LOCALAPPDATA%, which Windows does not clean as it cleans %TEMP%.
export async function stageDesktop(distribution: string): Promise<string> {
  const manifest = await readFile(join(distribution, '.berry-desktop-files.json')), identity = createHash('sha256').update(manifest).digest('hex')
  const store = win32.join(await windowsLocalAppData(), 'BerryEvaluations', 'd'), destination = win32.join(store, identity.slice(0, 16))
  const held = () => readFile(join(hostPath(destination), '.berry-desktop-files.json')).then(held => held.equals(manifest), () => false)
  // A build in use stays among the newest.
  if (await held()) return utimes(hostPath(destination), new Date(), new Date()).then(() => destination)
  await removeTree(destination)
  const partial = `${destination}.${randomUUID().slice(0, 8)}.partial`
  await mkdir(hostPath(partial), {recursive: true})
  try {
    // Windows' own bsdtar on both ends: a Git or MSYS tar earlier on PATH does
    // not open native drive paths.
    const systemTar = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
    const packing = spawn(process.platform === 'win32' ? systemTar : 'tar', ['-cf', '-', '-C', distribution, '.'], {stdio: ['ignore', 'pipe', 'inherit']})
    const packed = new Promise<void>((done, fail) => packing.on('close', code => code === 0 ? done() : fail(new Error(`tar exited with ${code}`))))
    await windows(process.platform === 'win32' ? systemTar : '/mnt/c/Windows/System32/tar.exe', ['-xf', '-', '-C', partial], {input: packing.stdout!, timeoutMs: 600000})
    await packed
    // Write-VolumeCache writes the file system cache of the build's volume to disk.
    const volume = /^([A-Za-z]):\\/.exec(partial)?.[1]
    if (!volume) throw new Error('Desktop builds are staged on a lettered Windows volume')
    await windows(process.platform === 'win32' ? 'powershell.exe' : '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', 'Write-VolumeCache -DriveLetter ' + volume], {timeoutMs: 120000})
    await rename(hostPath(partial), hostPath(destination)).catch(async error => {
      // Another preparation published the same build first.
      if (!await held()) throw error
    })
  } finally {
    await removeTree(partial).catch(() => {})
  }
  return destination
}
// The newest three builds are kept with those a run's lease holds; a partial
// one an hour old was abandoned. A trial lasts at most an hour, so a trial
// profile a day old is gone with its trial; removing it does not delay a run.
async function retainNewest(staged: string, leases: string) {
  const trials = join(hostPath(leases), 'trials')
  void readdir(trials).then(async names => {
    for (const name of names) if (Date.now() - ((await stat(join(trials, name)).catch(() => undefined))?.mtimeMs ?? Date.now()) > 86400000)
      await removeTree(win32.join(leases, 'trials', name)).catch(() => {})
  }, () => {})
  const store = win32.dirname(staged)
  const held = (await readdir(hostPath(leases)).catch(() => [] as string[])).filter(name => /^berry-eval-lease-.*\.json$/.test(name))
  const pinned = new Set<string>([win32.basename(staged)])
  for (const name of held) (await readFile(join(hostPath(leases), name), 'utf8').catch(() => '')).match(/desktop-cache-use:([a-f0-9]{16})/)?.slice(1).forEach(id => pinned.add(id))
  const entries = await Promise.all((await readdir(hostPath(store))).map(async name => ({name, at: (await stat(join(hostPath(store), name)).catch(() => undefined))?.mtimeMs ?? 0})))
  const builds = entries.filter(entry => /^[a-f0-9]{16}$/.test(entry.name)).sort((a, b) => b.at - a.at)
  for (const entry of [...builds.slice(3).filter(entry => !pinned.has(entry.name)),
    ...entries.filter(entry => entry.name.endsWith('.partial') && Date.now() - entry.at > 3600000)])
    await removeTree(win32.join(store, entry.name)).catch(() => {})
}
// Windows removes its own tree natively; through WSL each file would be a round trip.
async function removeTree(path: string) {
  if (!await stat(hostPath(path)).then(() => true, () => false)) return
  await windows(process.platform === 'win32' ? 'cmd.exe' : '/mnt/c/Windows/System32/cmd.exe', ['/d', '/c', 'rmdir', '/s', '/q', path], {timeoutMs: 300000})
}
export async function prepareDesktop(source: string, directory: string, node: string, dependencies: string): Promise<DesktopRuntime> {
  // Windows cannot traverse a worktree's WSL dependency symlink.
  const appPackage = join(await realpath(dependencies), 'berry-evaluation-anchor.cjs')
  const staged = await stageDesktop(directory)
  const output = await windows(process.platform === 'win32' ? node : hostPath(windowsPath(node)),
    [windowsPath(resolve(source, 'evals/windows/prepare.mjs')), staged, windowsPath(appPackage)], {timeoutMs: 300000})
  const runtime = JSON.parse(output.trim()) as DesktopRuntime
  if (!/^[a-f0-9]{64}$/.test(runtime.identity)) throw new Error('Invalid desktop identity')
  // This is a deployment receipt; the staged build is read-only during trials.
  await access(hostPath(runtime.executable))
  await retainNewest(staged, runtime.root).catch(() => {})
  return runtime
}
