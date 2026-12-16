import {existsSync, mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'

const fileName = 'shell.sqlite'
const latest = ' FROM workspaces ORDER BY rowid DESC LIMIT 1'

export function latestWorkspaceSession(directory: string): string | null {
  const file = join(directory, fileName)
  if (!existsSync(file)) return null
  const db = new DatabaseSync(file, {readOnly: true})
  try {
    const row = db.prepare('SELECT session' + latest).get()
    return row ? String(row.session) : null
  }
  finally {db.close()}
}

export function openWorkspace(directory: string, sessionId: string) {
  mkdirSync(directory, {recursive: true, mode: 0o700})
  const db = new DatabaseSync(join(directory, fileName))
  try {
    db.exec('PRAGMA busy_timeout = 3000; CREATE TABLE IF NOT EXISTS workspaces (session TEXT PRIMARY KEY, view TEXT NOT NULL)')
    const previous = db.prepare('SELECT session, view FROM workspaces WHERE session = ?').get(sessionId)
      ?? db.prepare('SELECT session, view' + latest).get()
    const write = db.prepare('INSERT OR REPLACE INTO workspaces (session, view) VALUES (?, ?)')
    let last: string | undefined
    return {
      session: previous?.session,
      view: previous && JSON.parse(String(previous.view)),
      save(view: unknown, activeSessionId = sessionId) {
        const key = activeSessionId || sessionId
        const encoded = JSON.stringify(view)
        if (encoded !== last) {
          write.run(key, encoded)
          last = encoded
        }
      },
      close() {db.close()},
    }
  } catch (error) {db.close(); throw error}
}
