import {readFile} from 'node:fs/promises'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {Content} from '../../runtime/memory/content.ts'
import {hasKeys, isObject} from '../../utils/object.ts'

export type ProcessBoot = Readonly<{host: string; boot: string}>

export function readProcessBoot(value: unknown): ProcessBoot {
  if (!isObject(value) || !hasKeys(value, ['host', 'boot']) || typeof value.host !== 'string'
    || !/^sha256:[a-f0-9]{64}$/.test(value.host) || typeof value.boot !== 'string'
    || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value.boot)
    || value.boot === '00000000-0000-0000-0000-000000000000') throw new Error('Invalid process boot identity')
  return Object.freeze({host: value.host, boot: value.boot})
}

// This evidence concerns local OS processes only. A Docker daemon, remote
// sandbox or earlier external effect does not end with this host's boot.
export async function processBoot(environment: Readonly<Record<string, string>>): Promise<ProcessBoot | undefined> {
  try {
    let host: string, boot: string
    if (process.platform === 'linux') {
      const values = await Promise.all([readFile('/etc/machine-id', 'utf8'), readFile('/proc/sys/kernel/random/boot_id', 'utf8')])
      host = values[0].trim(); boot = values[1].trim()
    } else if (process.platform === 'win32') {
      const systemRoot = Object.entries(environment).find(([key]) => key.toUpperCase() === 'SYSTEMROOT')?.[1]
      if (!systemRoot) return
      const {stdout} = await promisify(execFile)(join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', fileURLToPath(new URL('./boot.ps1', import.meta.url))],
        {windowsHide: true, timeout: 10000, maxBuffer: 4096, env: {SystemRoot: systemRoot}})
      const value = JSON.parse(stdout)
      if (!isObject(value) || typeof value.host !== 'string' || typeof value.boot !== 'string') return
      host = value.host.replaceAll('-', '').toLowerCase(); boot = value.boot.toLowerCase()
    } else if (process.platform === 'darwin') {
      // XNU's boot session UUID changes on reboot, unlike the boot volume UUID
      // or a wall-clock estimate. Missing evidence must never imply termination.
      const observe = promisify(execFile)
      const options = {timeout: 10000, maxBuffer: 65536, env: {PATH: '/usr/bin:/bin:/usr/sbin:/sbin'}}
      const [runtime, session] = await Promise.all([
        observe('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], options),
        observe('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], options),
      ])
      return macProcessBoot(runtime.stdout, session.stdout)
    } else return
    if (!/^[a-f0-9]{32}$/.test(host) || /^0+$/.test(host)) return
    return readProcessBoot({host: new Content([process.platform, host], Number.MAX_SAFE_INTEGER).ref, boot})
  } catch {return undefined}
}

export function macProcessBoot(registry: string, session: string): ProcessBoot {
  const identities = [...registry.matchAll(/"IOPlatformUUID"\s*=\s*"([a-f0-9-]+)"/gi)]
  if (identities.length !== 1) throw new Error('macOS host identity is unavailable or ambiguous')
  const host = identities[0]![1]!.toLowerCase()
  readProcessBoot({host: new Content(['darwin', host.replaceAll('-', '')], Number.MAX_SAFE_INTEGER).ref, boot: host})
  return readProcessBoot({host: new Content(['darwin', host.replaceAll('-', '')], Number.MAX_SAFE_INTEGER).ref, boot: session.trim().toLowerCase()})
}
