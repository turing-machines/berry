import {closeSync, fsyncSync, openSync} from 'node:fs'
import {open} from 'node:fs/promises'

// File sync does not persist its directory entry. Node exposes directory
// flushing on POSIX; Windows needs native publication guarantees separately.
const supported = process.platform !== 'win32'

export async function syncDirectory(path: string): Promise<void> {
  if (!supported) return
  const directory = await open(path, 'r')
  try {await directory.sync()} finally {await directory.close()}
}

// SQLite workers and layout admission are synchronous; asynchronous owners
// must not block their event loop on the same storage barrier.
export function syncDirectorySync(path: string): void {
  if (!supported) return
  const directory = openSync(path, 'r')
  try {fsyncSync(directory)} finally {closeSync(directory)}
}
