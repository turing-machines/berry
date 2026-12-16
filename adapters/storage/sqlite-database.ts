import {DatabaseSync, type DatabaseSyncOptions} from 'node:sqlite'
import {resolve, toNamespacedPath} from 'node:path'

// FULLFSYNC also flushes the device cache on macOS. Both the process journal
// and writable history stores use this policy at their SQLite boundary.
export const durableSync = 'PRAGMA synchronous=EXTRA; ' + (process.platform === 'darwin' ? 'PRAGMA fullfsync=ON; ' : '')

// Resolve a literal filesystem path before enabling SQLite URI parameters.
// Encoding the full native path preserves Windows' extended-length prefix and
// prevents a filename containing '#' or '?' from changing an immutable read.
export function openDatabase(path: string, options: Omit<DatabaseSyncOptions, 'readOnly'> & {readOnly?: boolean | 'immutable'} = {}): DatabaseSync {
  const filename = toNamespacedPath(resolve(path))
  const {readOnly = false, ...settings} = options
  const address = readOnly === 'immutable' ? 'file:' + encodeURIComponent(filename) + '?immutable=1' : filename
  return new DatabaseSync(address, {...settings, readOnly: !!readOnly})
}
