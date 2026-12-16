import {createHmac, randomBytes, randomUUID} from 'node:crypto'
import {closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readSync, unlinkSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {syncDirectorySync} from '../files/directory-sync.ts'

// Only custody can test a credential against its publicly retained revision.
export function secretRevision(key: Uint8Array, name: string, value: string): string {
  return createHmac('sha256', key).update(JSON.stringify([name, value])).digest('hex')
}

// Local environment keys have no vendor-issued revision. A durable host keeps
// this independent random key in its private profile, outside execution history.
export function revisionKey(directory: string): Buffer {
  mkdirSync(directory, {recursive: true, mode: 0o700})
  const profile = lstatSync(directory)
  if (!profile.isDirectory() || (process.getuid && (profile.uid !== process.getuid() || (profile.mode & 0o022))))
    throw new Error('Model custody needs a profile writable only by its owner')
  const path = join(directory, 'model-revision.key')
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  let fd: number
  try {fd = openSync(path, flags)}
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    const temporary = join(directory, '.model-revision-' + randomUUID())
    const write = openSync(temporary, 'wx', 0o600)
    try {
      try {writeFileSync(write, randomBytes(32)); fsyncSync(write)} finally {closeSync(write)}
      // Link only a finished file. Concurrent first opens use the winning key.
      try {linkSync(temporary, path)}
      catch (error) {if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error}
      syncDirectorySync(directory)
    } finally {unlinkSync(temporary)}
    fd = openSync(path, flags)
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size !== 32 || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077))))
      throw new Error('Invalid private model revision key')
    const key = Buffer.alloc(32)
    if (readSync(fd, key) !== key.length) throw new Error('Incomplete model revision key')
    return key
  } finally {closeSync(fd)}
}
