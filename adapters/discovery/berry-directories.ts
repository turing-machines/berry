import {homedir} from 'node:os'
import {Account} from './account.ts'

// BERRY_CONFIG_DIR selects the whole private operator profile. In particular a
// test or embedded host with this override must never write to the user's home.
export class BerryDirectories {
  readonly data: string
  readonly config: string
  readonly logs: string
  readonly cache: string

  constructor(account = new Account(process.platform, homedir(), process.env)) {
    const {platform, home, path} = account
    const profile = account.variable('BERRY_CONFIG_DIR')
    if (profile) {
      if (!account.absolute(profile)) throw new Error('Set BERRY_CONFIG_DIR to an absolute private profile path.')
      this.data = profile
      this.config = path.join(profile, 'config')
      this.logs = path.join(profile, 'logs')
      this.cache = path.join(profile, 'cache')
    } else if (platform === 'win32' || platform === 'darwin') {
      this.data = path.join(account.folder(platform === 'win32' ? 'localappdata' : 'application-support')!, 'Berry')
      this.config = path.join(this.data, 'config')
      this.logs = platform === 'win32' ? path.join(this.data, 'logs') : path.join(home, 'Library', 'Logs', 'Berry')
      this.cache = platform === 'win32' ? path.join(this.data, 'cache') : path.join(home, 'Library', 'Caches', 'Berry')
    } else {
      this.data = path.join(account.folder('xdg-data')!, 'berry')
      this.config = path.join(account.folder('xdg-config')!, 'berry')
      this.logs = path.join(account.folder('xdg-state')!, 'berry', 'logs')
      this.cache = path.join(account.folder('xdg-cache')!, 'berry')
    }
  }
}
