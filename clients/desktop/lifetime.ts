import {randomUUID} from 'node:crypto'
import {lstat, mkdir, readFile, rename, unlink, writeFile} from 'node:fs/promises'
import {dirname, isAbsolute} from 'node:path'

export type DesktopProcess = Readonly<{instance: string; pid: number; executable: string; artifactId?: string}>

export function desktopQuit(value: unknown, executable: string): boolean {
  if (!value || typeof value !== 'object') return false
  const request = value as {quit?: unknown; executable?: unknown}
  return request.quit === true && request.executable === executable
}

// Ephemeral shell lifetime evidence, outside machine History. A stale record is
// never permission to signal its PID; the installer must also observe the OS
// executable. The single-instance owner alone writes/removes this profile file.
export async function readDesktopProcess(file: string): Promise<DesktopProcess | undefined> {
  let stat
  try {stat = await lstat(file)}
  catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error}
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8192 || process.platform !== 'win32' && stat.mode & 0o077)
    throw new Error('Desktop lifetime evidence must be a private regular file')
  const value = JSON.parse(await readFile(file, 'utf8')) as DesktopProcess
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !['instance', 'pid', 'executable', 'artifactId'].includes(key))
    || typeof value.instance !== 'string' || !/^[a-f0-9-]{36}$/.test(value.instance)
    || !Number.isSafeInteger(value.pid) || value.pid < 1 || typeof value.executable !== 'string'
    || !isAbsolute(value.executable) || value.executable.length > 4096 || /[\0\r\n]/.test(value.executable)
    || value.artifactId !== undefined && (typeof value.artifactId !== 'string' || value.artifactId.length > 256))
    throw new Error('Invalid desktop lifetime evidence')
  return Object.freeze(value)
}

export async function desktopProcess(file: string, executable: string, artifactId?: string) {
  const value: DesktopProcess = {instance: randomUUID(), pid: process.pid, executable,
    ...(artifactId === undefined ? {} : {artifactId})}
  await mkdir(dirname(file), {recursive: true, mode: 0o700})
  const temporary = file + '.' + value.instance + '.tmp'
  try {await writeFile(temporary, JSON.stringify(value), {flag: 'wx', mode: 0o600}); await rename(temporary, file)}
  finally {await unlink(temporary).catch(error => {if (error.code !== 'ENOENT') throw error})}
  return {value, async close() {
    if ((await readDesktopProcess(file))?.instance === value.instance) await unlink(file)
  }}
}
