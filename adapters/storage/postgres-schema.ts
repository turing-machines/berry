import {createHash} from 'node:crypto'
import type {PoolClient} from 'pg'

export function storageSchema(namespace?: string): string {
  return namespace === undefined ? 'berry_store' : 'berry_' + createHash('sha224').update(namespace).digest('hex')
}

export const format = 'berry-runtime-store/2'
type PostgresMigration = Readonly<{from: string; to: string; sql: string}>
export function storageIdentity(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)
}
export function identifySchema(schemaName: string, id: string) {
  if (!storageIdentity(id)) throw new Error('Invalid PostgreSQL storage identity')
  return `COMMENT ON SCHEMA ${schemaName} IS '${format} ${id}';`
}
export async function postgresLayout(client: PoolClient, name: string) {
  return (await client.query<{description: string | null; current: boolean}>(`
    SELECT obj_description(oid,'pg_namespace') AS description,
      to_regclass($1||'.sessions') IS NOT NULL AND to_regclass($1||'.blobs') IS NOT NULL
      AND to_regclass($1||'.entities') IS NOT NULL AND to_regclass($1||'.events') IS NOT NULL AS current
    FROM pg_namespace WHERE nspname=$1`, [name])).rows[0]
}

const versionIndexes = `
CREATE INDEX active_entities ON entities(sid, entity, id) WHERE until_revision=0;
CREATE UNIQUE INDEX shared_state ON state(runtime, namespace, key) WHERE sid IS NULL;
CREATE UNIQUE INDEX session_state ON state(sid, namespace, key, until_revision) WHERE sid IS NOT NULL;
CREATE INDEX state_versions ON state(sid,namespace,version DESC) WHERE sid IS NOT NULL;
CREATE INDEX branch_parent ON sessions(base_sid,recorded_from) WHERE base_sid IS NOT NULL;`

const migrations: readonly PostgresMigration[] = [
  {
    from: 'berry-runtime-store/1',
    to: 'berry-runtime-store/2',
    sql: `
    ALTER TABLE sessions ADD COLUMN recorded_from bigint NOT NULL DEFAULT 1;
    UPDATE sessions SET recorded_from=revision;
    ALTER TABLE session_blobs ADD COLUMN revision bigint NOT NULL DEFAULT 1;
    UPDATE session_blobs SET revision=s.recorded_from FROM sessions s WHERE session_blobs.sid=s.sid;
    ALTER TABLE events ADD COLUMN accepted_at bigint;
    ALTER TABLE sessions ADD COLUMN base_sid bigint REFERENCES sessions(sid);
    ALTER TABLE entities ADD COLUMN until_revision bigint NOT NULL DEFAULT 0,
      DROP CONSTRAINT entities_pkey, ADD PRIMARY KEY(sid, entity, id, until_revision);
    UPDATE entities SET revision=s.recorded_from FROM sessions s WHERE entities.sid=s.sid;
    ALTER TABLE state ADD COLUMN sid bigint REFERENCES sessions(sid) ON DELETE CASCADE,
      ADD COLUMN revision bigint, ADD COLUMN until_revision bigint NOT NULL DEFAULT 0,
      DROP CONSTRAINT state_pkey;
    UPDATE state AS item SET sid=own.sid, revision=own.revision FROM (
      SELECT j.runtime,j.sid,m->>'namespace' AS namespace,j.recorded_from AS revision
      FROM sessions j JOIN receipts r USING(sid),json_array_elements(r.states::json) m
      WHERE j.kind='session' AND r.revision>1 AND m->>'namespace' NOT LIKE 'facility:%'
      GROUP BY j.runtime,j.sid,j.recorded_from,m->>'namespace'
    ) own WHERE item.runtime=own.runtime AND item.namespace=own.namespace;
    DELETE FROM namespaces n USING state s WHERE s.runtime=n.runtime AND s.namespace=n.namespace AND s.sid IS NOT NULL;
    ${versionIndexes}`,
  },
]

export async function upgradeSchema(client: PoolClient, name: string, previous: string | null, expected?: string) {
  if (!previous) return
  const space = previous.indexOf(' ')
  if (space <= 0) return
  let current = previous.slice(0, space)
  const identity = previous.slice(space + 1)
  if (!storageIdentity(identity) || !migrations.some(step => step.from === current)) return
  if (expected !== undefined && expected !== identity) throw new Error('The original PostgreSQL storage identity is unavailable')
  while (current !== format) {
    const step = migrations.find(candidate => candidate.from === current)
    if (!step) throw new Error(`Unsupported PostgreSQL storage schema: no migration from ${current}`)
    await client.query(`SET LOCAL search_path TO ${name}, pg_catalog, pg_temp;${step.sql}`)
    current = step.to
  }
  await client.query(identifySchema(name, identity))
}

export const schema = (schemaName: string, identity: string) => `
CREATE SCHEMA ${schemaName};
SET LOCAL search_path TO ${schemaName}, pg_catalog, pg_temp;
${identifySchema(schemaName, identity)}

CREATE TABLE sessions (
  sid          bigserial PRIMARY KEY,
  runtime      text COLLATE "C" NOT NULL,
  kind         text COLLATE "C" NOT NULL,
  journal      text COLLATE "C" NOT NULL,
  revision     bigint NOT NULL CHECK(revision > 0),
  generation   bigint NOT NULL,
  scope        text COLLATE "C",
  binding_hash bytea,
  binding      text,
  title        text,
  status       text,
  custody      text,
  wake_at      bigint,
  created_at   bigint,
  updated_at   bigint,
  recorded_from bigint NOT NULL DEFAULT 1,
  base_sid      bigint REFERENCES sessions(sid),
  last_request text COLLATE "C",
  last_digest  bytea,
  last_input   bytea,
  UNIQUE(runtime, kind, journal)
);
CREATE INDEX sessions_created ON sessions(runtime, scope, created_at DESC, journal DESC)
  WHERE kind='session' AND scope IS NOT NULL AND created_at IS NOT NULL;
CREATE INDEX sessions_updated ON sessions(runtime, scope, coalesce(updated_at,created_at,-1) DESC, journal DESC)
  WHERE kind='session' AND scope IS NOT NULL AND created_at IS NOT NULL;
CREATE INDEX sessions_pending ON sessions(runtime, wake_at, journal)
  WHERE kind='session' AND custody IS NULL AND wake_at IS NOT NULL;
CREATE INDEX sessions_custody ON sessions(runtime, custody, journal)
  WHERE kind='session' AND custody IS NOT NULL;

CREATE TABLE expired_sessions (
  runtime text COLLATE "C" NOT NULL,
  journal text COLLATE "C" NOT NULL,
  scope   text COLLATE "C",
  PRIMARY KEY(runtime, journal)
);

CREATE TABLE blobs (
  id        bigserial PRIMARY KEY,
  sha256    bytea NOT NULL UNIQUE,
  codec     smallint NOT NULL,
  raw_bytes integer NOT NULL CHECK(raw_bytes >= 0),
  data      bytea NOT NULL
);

CREATE TABLE session_blobs (
  sid     bigint NOT NULL REFERENCES sessions(sid) ON DELETE CASCADE,
  blob_id bigint NOT NULL REFERENCES blobs(id),
  revision bigint NOT NULL,
  PRIMARY KEY(sid, blob_id)
);
CREATE INDEX blob_holders ON session_blobs(blob_id);

CREATE TABLE entities (
  sid      bigint NOT NULL REFERENCES sessions(sid) ON DELETE CASCADE,
  entity   text COLLATE "C" NOT NULL,
  id       text COLLATE "C" NOT NULL,
  revision bigint NOT NULL,
  status   text,
  deadline bigint,
  payload  text,
  blob_id  bigint REFERENCES blobs(id),
  until_revision bigint NOT NULL DEFAULT 0,
  PRIMARY KEY(sid, entity, id, until_revision)
);
CREATE INDEX entity_blobs ON entities(blob_id) WHERE blob_id IS NOT NULL;

CREATE TABLE events (
  sid        bigint NOT NULL REFERENCES sessions(sid) ON DELETE CASCADE,
  ev_id      bigint NOT NULL,
  accepted_at bigint,
  revision   bigint NOT NULL,
  call_id    text COLLATE "C" NOT NULL,
  thread_id  text COLLATE "C" NOT NULL,
  parent_id  text COLLATE "C",
  kind       text COLLATE "C" NOT NULL,
  primary_io boolean NOT NULL DEFAULT false,
  published  boolean NOT NULL DEFAULT false,
  payload    text,
  blob_id    bigint REFERENCES blobs(id),
  PRIMARY KEY(sid, ev_id)
);
CREATE INDEX events_published ON events(sid, ev_id) WHERE published = true;
CREATE INDEX event_blobs ON events(blob_id) WHERE blob_id IS NOT NULL;

CREATE TABLE receipts (
  sid       bigint NOT NULL REFERENCES sessions(sid) ON DELETE CASCADE,
  request   text COLLATE "C" NOT NULL,
  revision  bigint NOT NULL,
  digest    bytea NOT NULL,
  input_ref bytea,
  states    text,
  PRIMARY KEY(sid, request)
);
CREATE INDEX receipts_revision ON receipts(sid, revision);

CREATE TABLE namespaces (
  runtime   text COLLATE "C" NOT NULL,
  namespace text COLLATE "C" NOT NULL,
  revision  bigint NOT NULL CHECK(revision > 0),
  PRIMARY KEY(runtime, namespace)
);

CREATE TABLE state (
  runtime   text COLLATE "C" NOT NULL,
  namespace text COLLATE "C" NOT NULL,
  key       text COLLATE "C" NOT NULL,
  version   bigint NOT NULL,
  payload   text,
  blob_id   bigint REFERENCES blobs(id),
  sid       bigint REFERENCES sessions(sid) ON DELETE CASCADE,
  revision  bigint,
  until_revision bigint NOT NULL DEFAULT 0
);
CREATE INDEX state_blobs ON state(blob_id) WHERE blob_id IS NOT NULL;

${versionIndexes}

CREATE TABLE uploads (
  handle    uuid PRIMARY KEY,
  staged_by text COLLATE "C"
);
CREATE INDEX staged_uploads ON uploads(staged_by) WHERE staged_by IS NOT NULL;

CREATE TABLE file_pages (
  handle  uuid REFERENCES uploads ON DELETE CASCADE,
  ordinal integer,
  hash    bytea NOT NULL,
  data    bytea NOT NULL,
  PRIMARY KEY(handle, ordinal)
);

CREATE TABLE file_assets (
  digest bytea PRIMARY KEY,
  handle uuid NOT NULL UNIQUE REFERENCES uploads
);

CREATE TABLE file_roots (
  blob_id bigint PRIMARY KEY REFERENCES blobs(id) ON DELETE CASCADE,
  digest  bytea NOT NULL REFERENCES file_assets(digest)
);
CREATE INDEX file_root_assets ON file_roots(digest);
`
