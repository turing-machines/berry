import type { UIStorage } from '../ui-outbox.ts'
import {openDatabaseAsync} from 'expo-sqlite'

const database = openDatabaseAsync('berry-client.sqlite').then(async value => {
  await value.execAsync('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS ui_outbox (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  return value
})

// SQLite owns cross-connection atomicity, including independently recreated views.
export const uiStorage: UIStorage = {
  async change(key, update) {
    const db = await database
    let result = ''
    await db.withExclusiveTransactionAsync(async transaction => {
      const current = await transaction.getFirstAsync<{value: string}>('SELECT value FROM ui_outbox WHERE key = ?', key)
      result = update(current?.value ?? null)
      if (current?.value !== result) await transaction.runAsync('INSERT INTO ui_outbox (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, result)
    })
    return result
  },
}
