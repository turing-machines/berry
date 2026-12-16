import {tmpdir} from 'node:os'
import {join} from 'node:path'

// Only the process owner allocates endpoint identities. The caller cannot
// supply a filesystem path, host or port for the application proxy to dial.
export function applicationSocket(id: string): string {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new TypeError('Invalid process application endpoint')
  const name = 'berry-app-' + id
  return process.platform === 'win32' ? '\\\\.\\pipe\\' + name : join(tmpdir(), name + '.sock')
}
