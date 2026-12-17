import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'

export function openWorkspace(directory: string) {
  mkdirSync(directory, {recursive: true, mode: 0o700})
  const db = new DatabaseSync(join(directory, 'shell.sqlite'))
  try {
    db.exec('PRAGMA busy_timeout = 3000; BEGIN IMMEDIATE')
    // Keep the most recent layout, including its session routes and unsent drafts.
    if (db.prepare('PRAGMA user_version').get()?.user_version === 0) {
      db.exec('CREATE TABLE layout (id INTEGER PRIMARY KEY CHECK(id = 1), view TEXT NOT NULL)')
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'workspaces'").get()) {
        db.exec('INSERT INTO layout SELECT 1, view FROM workspaces ORDER BY rowid DESC LIMIT 1')
      }
      db.exec('PRAGMA user_version = 1')
    }
    db.exec('COMMIT')
    const previous = db.prepare('SELECT view FROM layout').get()
    const write = db.prepare('INSERT OR REPLACE INTO layout (id, view) VALUES (1, ?)')
    let last = previous && String(previous.view)
    return {
      view: last && JSON.parse(last),
      save(view: unknown) {
        const encoded = JSON.stringify(view)
        if (encoded !== last) {
          write.run(encoded)
          last = encoded
        }
      },
      close() {db.close()},
    }
  } catch (error) {db.close(); throw error}
}
