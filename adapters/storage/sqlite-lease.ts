import {setTimeout as delay} from 'node:timers/promises'
import {statSync} from 'node:fs'
import {openDatabase} from './sqlite-database.ts'

const busy = (error: unknown) => ((error as {errcode?: number}).errcode ?? 0) % 256 === 5

// Readers coexist. Only the lease owner's exclusive transaction blocks this
// read on the dedicated lock file, and process exit releases that transaction.
export function databaseLeaseHeld(path: string): boolean {
  if (!statSync(path, {throwIfNoEntry: false})) return false
  const reader = openDatabase(path, {timeout: 0, readOnly: true})
  try {
    reader.prepare('SELECT name FROM sqlite_schema LIMIT 1').get()
    return false
  } catch (error) {
    if (!busy(error)) throw error
    return true
  } finally {reader.close()}
}

// Waiting asynchronously lets the preceding owner release on this event loop.
export async function databaseLease(path: string, signal: AbortSignal, mode: 'exclusive' | 'shared' = 'exclusive'): Promise<() => void> {
  const writer = openDatabase(path, {timeout: 0})
  try {
    for (;;) {
      signal.throwIfAborted()
      try {
        writer.exec(mode === 'exclusive' ? 'BEGIN EXCLUSIVE' : 'BEGIN')
        writer.prepare('SELECT name FROM sqlite_schema LIMIT 1').get()
        break
      }
      catch (error) {
        if (!busy(error)) throw error
        if (writer.isTransaction) writer.exec('ROLLBACK')
        await delay(50, undefined, {signal})
      }
    }
    return () => writer.close()
  } catch (error) {writer.close(); throw error}
}
