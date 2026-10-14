import {readFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'

// Resource scheduling uses the same per-user selection as the OS workload
// owners. Writer exclusion and cache-use leases never consult this policy.
let accepted: {path: string; unrestricted: boolean} | undefined
export async function unrestrictedWorkloads(): Promise<boolean> {
  try {
    let path: string
    if (process.platform === 'win32' && process.env.BERRY_WORKLOAD_CONFIG === undefined) {
      const directory = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')
      path = join(directory, 'BerryDiagnostics', 'workloads', 'mode')
    } else {
      const config = JSON.parse(await readFile(process.env.BERRY_WORKLOAD_CONFIG ?? join(homedir(), '.config/berry/workloads.json'), 'utf8')) as {windowsDirectory: string}
      path = join(config.windowsDirectory, 'mode')
    }
    if (accepted?.path !== path) accepted = {path, unrestricted: false}
    try {
      const mode = (await readFile(path, 'utf8')).trim()
      if (mode === 'guarded' || mode === 'unrestricted') accepted.unrestricted = mode === 'unrestricted'
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') accepted.unrestricted = false
    }
    return accepted.unrestricted
  } catch {return false}
}
