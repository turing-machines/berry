import {readFile} from 'node:fs/promises'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {address} from '../../machine/memory/value.ts'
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
    } else return
    if (!/^[a-f0-9]{32}$/.test(host) || /^0+$/.test(host)) return
    return readProcessBoot({host: address([process.platform, host]), boot})
  } catch {return undefined}
}
