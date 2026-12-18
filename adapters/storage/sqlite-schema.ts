import {existsSync, renameSync, rmSync} from 'node:fs'
import type {DatabaseSync} from 'node:sqlite'

const applicationId = 1112693081, schemaVersion = 2

type SchemaMigration = Readonly<{from: number; to: number; sql: string}>

// Runtime identity is stable across ordered one-way storage upgrades. The stopped
// host can select it without opening a writer or changing the operator's data.
export function schemaState(db: DatabaseSync) {
  const app = Number(db.prepare('PRAGMA application_id').get()!.application_id)
  const ver = Number(db.prepare('PRAGMA user_version').get()!.user_version)
  if (app === applicationId && ver === schemaVersion) return 'current'
  if (app === applicationId && ver > schemaVersion) {
    throw new Error(`Unsupported storage schema: database version ${ver} is newer than supported version ${schemaVersion}`)
  }
  if (app === applicationId && migrations.some(step => step.from === ver)) return 'upgrade'
  if (!app && !ver && !db.prepare("SELECT 1 FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' LIMIT 1").get()) return 'empty'
  throw new Error('Unsupported storage schema')
}

// Snapshot the live pre-migration database into a standalone SQLite file via
// VACUUM INTO so an interrupted or incompatible upgrade always has a clean restore point.
function backupBeforeUpgrade(db: DatabaseSync, path: string, fromVersion: number) {
  const target = `${path}.v${fromVersion}.backup`
  if (existsSync(target)) return
  const temporary = `${target}.${process.pid}.${Date.now()}.tmp`
  try {
    rmSync(temporary, {force: true})
    db.prepare('VACUUM INTO ?').run(temporary)
    // Another opener may have completed the migration before VACUUM INTO acquired its read lock.
    if (Number(db.prepare('PRAGMA user_version').get()!.user_version) === fromVersion && !existsSync(target)) {
      renameSync(temporary, target)
    }
  } finally {
    rmSync(temporary, {force: true})
  }
}

export function prepareSchema(db: DatabaseSync, writable: boolean, options?: Readonly<{backupPath?: string}>) {
  db.exec('BEGIN')
  try {
    const state = schemaState(db)
    if (state !== 'current') {
      if (!writable) throw new Error('Unsupported storage schema')
      const fromVersion = Number(db.prepare('PRAGMA user_version').get()!.user_version)
      db.exec('ROLLBACK')
      if (state === 'empty' && Number(db.prepare('PRAGMA page_count').get()!.page_count) === 0)
        db.exec('PRAGMA auto_vacuum = INCREMENTAL')
      if (state === 'upgrade' && options?.backupPath) backupBeforeUpgrade(db, options.backupPath, fromVersion)
      db.exec('BEGIN IMMEDIATE')
      // Another opener can finish installation between observation and lock.
      const current = schemaState(db)
      if (current === 'empty') db.exec(schema)
      if (current === 'upgrade') {
        let version = Number(db.prepare('PRAGMA user_version').get()!.user_version)
        while (version < schemaVersion) {
          const step = migrations.find(candidate => candidate.from === version)
          if (!step) throw new Error(`Unsupported storage schema: no migration from version ${version}`)
          db.exec(step.sql)
          db.exec(`PRAGMA user_version = ${step.to}`)
          version = step.to
        }
      }
    }
    db.exec('COMMIT')
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

// The unique open interval is the recovery head. A historical read chooses
// the interval containing the accepted revision, including its lower bound.
const versionedRows = `
CREATE TABLE entities (
  sid      INTEGER NOT NULL REFERENCES sessions(sid) ON DELETE CASCADE,
  entity   TEXT NOT NULL,
  id       TEXT NOT NULL,
  revision INTEGER NOT NULL,
  status   TEXT,
  deadline INTEGER,
  payload  TEXT,
  blob_id  INTEGER REFERENCES blobs(id),
  until_revision INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(sid, entity, id, until_revision)
) STRICT, WITHOUT ROWID;
CREATE INDEX active_entities ON entities(sid, entity, id) WHERE until_revision=0;
CREATE INDEX entity_blobs ON entities(blob_id) WHERE blob_id IS NOT NULL;

CREATE TABLE state (
  runtime   TEXT NOT NULL,
  namespace TEXT NOT NULL,
  key       TEXT NOT NULL,
  version   INTEGER NOT NULL,
  payload   TEXT,
  blob_id   INTEGER REFERENCES blobs(id),
  sid       INTEGER REFERENCES sessions(sid) ON DELETE CASCADE,
  revision  INTEGER,
  until_revision INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE UNIQUE INDEX shared_state ON state(runtime, namespace, key) WHERE sid IS NULL;
CREATE UNIQUE INDEX session_state ON state(sid, namespace, key, until_revision) WHERE sid IS NOT NULL;
CREATE INDEX state_versions ON state(sid,namespace,version DESC) WHERE sid IS NOT NULL;
CREATE INDEX branch_parent ON sessions(base_sid,recorded_from) WHERE base_sid IS NOT NULL;
CREATE INDEX state_blobs ON state(blob_id) WHERE blob_id IS NOT NULL;`

// A storage upgrade preserves recovery and all retained evidence. Missing
// transitions cannot be reconstructed. Only a session mutation receipt
// (never the start predicate or a facility) identifies private State.
// Ordered contiguous migration chain. Each step executes inside BEGIN IMMEDIATE
// and advances PRAGMA user_version atomically.
const migrations: readonly SchemaMigration[] = [
  {
    from: 1,
    to: 2,
    sql: `
ALTER TABLE sessions ADD COLUMN recorded_from INTEGER NOT NULL DEFAULT 1;
UPDATE sessions SET recorded_from=revision;
ALTER TABLE session_blobs ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
UPDATE session_blobs SET revision=s.recorded_from FROM sessions s WHERE session_blobs.sid=s.sid;
ALTER TABLE events ADD COLUMN accepted_at INTEGER;
ALTER TABLE sessions ADD COLUMN base_sid INTEGER REFERENCES sessions(sid);
ALTER TABLE entities RENAME TO previous_entities;
ALTER TABLE state RENAME TO previous_state;
DROP INDEX entity_blobs;
DROP INDEX state_blobs;
${versionedRows}
INSERT INTO entities(sid, entity, id, revision, status, deadline, payload, blob_id)
  SELECT e.sid,e.entity,e.id,s.recorded_from,e.status,e.deadline,e.payload,e.blob_id
  FROM previous_entities e JOIN sessions s USING(sid);
INSERT INTO state(runtime, namespace, key, version, payload, blob_id) SELECT * FROM previous_state;
UPDATE state AS row SET sid=own.sid, revision=own.revision FROM (
  SELECT j.runtime, j.sid, json_extract(m.value,'$.namespace') AS namespace, j.recorded_from AS revision
  FROM sessions j JOIN receipts r USING(sid), json_each(r.states) m
  WHERE j.kind='session' AND r.revision>1 AND json_extract(m.value,'$.namespace') NOT LIKE 'facility:%'
  GROUP BY j.runtime,j.sid,j.recorded_from,json_extract(m.value,'$.namespace')
) own WHERE row.runtime=own.runtime AND row.namespace=own.namespace;
DELETE FROM namespaces WHERE EXISTS (
  SELECT 1 FROM state s WHERE s.runtime=namespaces.runtime AND s.namespace=namespaces.namespace AND s.sid IS NOT NULL
);
DROP TABLE previous_entities;
DROP TABLE previous_state;
`,
  },
]

export const schema = `
CREATE TABLE runtime_identity (
  slot INTEGER PRIMARY KEY CHECK(slot = 1),
  id   TEXT NOT NULL
) STRICT;

CREATE TABLE sessions (
  sid           INTEGER PRIMARY KEY,
  runtime       TEXT NOT NULL,
  kind          TEXT NOT NULL,
  journal       TEXT NOT NULL,
  revision      INTEGER NOT NULL CHECK(revision > 0),
  generation    INTEGER NOT NULL,
  scope         TEXT,
  binding_hash  BLOB,
  binding       TEXT,
  title         TEXT,
  status        TEXT,
  custody       TEXT,
  wake_at       INTEGER,
  created_at    INTEGER,
  updated_at    INTEGER,
  activity_time INTEGER AS (coalesce(updated_at, created_at, -1)) VIRTUAL,
  recorded_from INTEGER NOT NULL DEFAULT 1,
  base_sid      INTEGER REFERENCES sessions(sid),
  last_request  TEXT,
  last_digest   BLOB,
  last_input    BLOB,
  UNIQUE(runtime, kind, journal)
) STRICT;
CREATE INDEX sessions_created ON sessions(runtime, scope, created_at DESC, journal DESC)
  WHERE kind='session' AND scope IS NOT NULL AND created_at IS NOT NULL;
CREATE INDEX sessions_updated ON sessions(runtime, scope, activity_time DESC, journal DESC)
  WHERE kind='session' AND scope IS NOT NULL AND created_at IS NOT NULL;
CREATE INDEX sessions_pending ON sessions(runtime, wake_at, journal)
  WHERE kind='session' AND custody IS NULL AND wake_at IS NOT NULL;
CREATE INDEX sessions_custody ON sessions(runtime, custody, journal)
  WHERE kind='session' AND custody IS NOT NULL;

CREATE TABLE expired_sessions (
  runtime TEXT NOT NULL,
  journal TEXT NOT NULL,
  scope   TEXT,
  PRIMARY KEY(runtime, journal)
) STRICT, WITHOUT ROWID;

CREATE TABLE blobs (
  id        INTEGER PRIMARY KEY,
  sha256    BLOB NOT NULL UNIQUE,
  codec     INTEGER NOT NULL,
  raw_bytes INTEGER NOT NULL CHECK(raw_bytes >= 0),
  data      BLOB NOT NULL
) STRICT;

CREATE TABLE session_blobs (
  sid     INTEGER NOT NULL REFERENCES sessions(sid) ON DELETE CASCADE,
  blob_id INTEGER NOT NULL REFERENCES blobs(id),
  revision INTEGER NOT NULL,
  PRIMARY KEY(sid, blob_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX blob_holders ON session_blobs(blob_id);

CREATE TABLE events (
  sid        INTEGER NOT NULL REFERENCES sessions(sid) ON DELETE CASCADE,
  ev_id      INTEGER NOT NULL,
  accepted_at INTEGER,
  revision   INTEGER NOT NULL,
  call_id    TEXT NOT NULL,
  thread_id  TEXT NOT NULL,
  parent_id  TEXT,
  kind       TEXT NOT NULL,
  primary_io INTEGER NOT NULL DEFAULT 0,
  published  INTEGER NOT NULL DEFAULT 0,
  payload    TEXT,
  blob_id    INTEGER REFERENCES blobs(id),
  PRIMARY KEY(sid, ev_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX events_published ON events(sid, ev_id) WHERE published = 1;
CREATE INDEX event_blobs ON events(blob_id) WHERE blob_id IS NOT NULL;

CREATE TABLE receipts (
  sid       INTEGER NOT NULL REFERENCES sessions(sid) ON DELETE CASCADE,
  request   TEXT NOT NULL,
  revision  INTEGER NOT NULL,
  digest    BLOB NOT NULL,
  input_ref BLOB,
  states    TEXT,
  PRIMARY KEY(sid, request)
) STRICT, WITHOUT ROWID;
CREATE INDEX receipts_revision ON receipts(sid, revision);

CREATE TABLE namespaces (
  runtime   TEXT NOT NULL,
  namespace TEXT NOT NULL,
  revision  INTEGER NOT NULL CHECK(revision > 0),
  PRIMARY KEY(runtime, namespace)
) STRICT, WITHOUT ROWID;

${versionedRows}

CREATE TABLE file_assets (
  digest BLOB PRIMARY KEY,
  bytes  INTEGER NOT NULL CHECK(bytes >= 0)
) STRICT, WITHOUT ROWID;

CREATE TABLE file_pages (
  digest   BLOB NOT NULL REFERENCES file_assets(digest) ON DELETE CASCADE,
  ordinal  INTEGER NOT NULL CHECK(ordinal >= 0),
  chunk_id INTEGER NOT NULL REFERENCES blobs(id),
  PRIMARY KEY(digest, ordinal)
) STRICT, WITHOUT ROWID;
CREATE INDEX file_page_chunks ON file_pages(chunk_id);

CREATE TABLE file_roots (
  blob_id INTEGER PRIMARY KEY REFERENCES blobs(id) ON DELETE CASCADE,
  digest  BLOB NOT NULL REFERENCES file_assets(digest)
) STRICT, WITHOUT ROWID;
CREATE INDEX file_root_assets ON file_roots(digest);

CREATE TABLE staged_chunks (
  handle   TEXT NOT NULL,
  ordinal  INTEGER NOT NULL CHECK(ordinal >= 0),
  chunk_id INTEGER NOT NULL REFERENCES blobs(id),
  PRIMARY KEY(handle, ordinal)
) STRICT, WITHOUT ROWID;
CREATE INDEX staged_chunk_refs ON staged_chunks(chunk_id);

PRAGMA application_id = ${applicationId};
PRAGMA user_version = ${schemaVersion};
`
