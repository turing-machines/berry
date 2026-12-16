import {schemaState} from './sqlite-schema.ts'
import {openDatabase} from './sqlite-database.ts'
import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {isUUID} from '../../utils/uuid.ts'

const scopedTables = ['sessions', 'namespaces', 'state', 'expired_sessions'] as const

export function checkVolumeScope(db: DatabaseSync, id: string) {
  for (const table of scopedTables) {
    if (db.prepare('SELECT 1 FROM ' + table + ' WHERE runtime < ? LIMIT 1').get(id)
      || db.prepare('SELECT 1 FROM ' + table + ' WHERE runtime > ? LIMIT 1').get(id))
      throw new Error('Storage belongs to another runtime')
  }
}

function assignedId(db: DatabaseSync): string | undefined {
  const row = db.prepare('SELECT id FROM runtime_identity WHERE slot=1').get()
  if (!row) return undefined
  if (!isUUID(row.id)) throw new Error('Invalid stored runtime ID')
  return row.id
}

export function readVolumeId(path: string): string | undefined {
  using db = openDatabase(path, {readOnly: true, timeout: 500})
  db.exec('PRAGMA trusted_schema=OFF')
  if (schemaState(db) === 'empty') throw new Error('Unsupported storage schema')
  return assignedId(db)
}

export function volumeRuntime(db: DatabaseSync, writable: boolean, expected?: string): string {
  db.exec(writable ? 'BEGIN IMMEDIATE' : 'BEGIN')
  try {
    let id = assignedId(db)
    if (id !== undefined) {
      if (expected !== undefined && expected !== id) throw new Error('Storage belongs to another runtime')
    } else if (expected !== undefined && !isUUID(expected)) {
      id = expected
    } else {
      const prior = db.prepare('SELECT runtime FROM sessions LIMIT 1').get()?.runtime
      if (prior !== undefined && (!isUUID(prior) || expected !== undefined && expected !== prior)) {
        throw new Error('Storage belongs to another runtime')
      }
      id = (prior as string | undefined) ?? expected ?? randomUUID()
      checkVolumeScope(db, id)
      if (writable) db.prepare('INSERT INTO runtime_identity(slot, id) VALUES (1, ?)').run(id)
    }
    db.exec('COMMIT')
    return id
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}
