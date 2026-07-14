import pg from 'pg';
import { blobRef } from '../../core/blob/index.ts';

// store-pg — the enterprise archive,
// behind the same port the conformance suite
// guards. Three laws it lives by:
//
//   canonical text, never jsonb — a key-reordering backend lies about
//     identity; the journal column stores the record's own bytes;
//   the fence is an EPOCH, not a pid — pids do not travel between
//     hosts. claim() bumps the epoch; every append asserts its epoch is
//     still current, so a second writer's claim makes the first
//     writer's next append FAIL LOUDLY instead of interleaving
//     (fencing tokens, the distributed-systems canon);
//   order is the primary key — replay is ORDER BY pos, and bigserial
//     is the LSN.
//
// Schema is created on first claim (three tables; a migrations runner
// arrives when the schema learns to change).
export class PgStore {
    #pool;
    #epoch: any = null;

    constructor(url: any) {
        this.#pool = new pg.Pool({ connectionString: url, max: 4 });
    }

    // Schema is idempotent and fence-neutral: READERS need it too, and
    // a reader must never bump the epoch (replaying an archive would
    // fence out its own writer).
    #schema_: any = null;
    #schema() {
        this.#schema_ ??= this.#pool.query(`
            CREATE TABLE IF NOT EXISTS ratchet_journal (pos BIGSERIAL PRIMARY KEY, epoch BIGINT NOT NULL, record TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS ratchet_blobs (ref TEXT PRIMARY KEY, media_type TEXT NOT NULL, bytes BYTEA NOT NULL);
            CREATE TABLE IF NOT EXISTS ratchet_fence (id INT PRIMARY KEY CHECK (id = 1), epoch BIGINT NOT NULL);
            INSERT INTO ratchet_fence (id, epoch) VALUES (1, 0) ON CONFLICT (id) DO NOTHING;
        `);
        return this.#schema_;
    }

    async #claim() {
        if (this.#epoch !== null) return this.#epoch;
        await this.#schema();
        const bumped = await this.#pool.query('UPDATE ratchet_fence SET epoch = epoch + 1 WHERE id = 1 RETURNING epoch');
        this.#epoch = Number(bumped.rows[0].epoch);
        return this.#epoch;
    }

    // Appends land in CALL order — the port's own law, and the pool's
    // four connections would break it: two fire-and-forget INSERTs may
    // commit in either order, and a dying process cuts whatever is
    // still in flight. The store-fs chain discipline, exactly: a
    // failed write rejects ITS caller's promise but never poisons the
    // chain, and release() drains the tail so a closing machine
    // flushes every record it journaled.
    #chain = Promise.resolve();
    append(record: any) {
        const line = JSON.stringify(record);
        const write = this.#chain.then(async () => {
            const epoch = await this.#claim();
            const landed = await this.#pool.query(
                'INSERT INTO ratchet_journal (epoch, record) SELECT $1, $2 WHERE (SELECT epoch FROM ratchet_fence WHERE id = 1) = $1',
                [epoch, line],
            );
            if (landed.rowCount === 0) {
                throw new Error('store-pg: fenced out — a newer writer claimed the archive; this machine must stop writing');
            }
        });
        this.#chain = write.catch(() => {});
        return write;
    }

    // Drain the append queue — the burst boundary's checkpoint
    // (core/store port). A committed INSERT is already durable, so the
    // drain is the whole answer. Never rejects: every faulted append
    // already rejected its own caller.
    flush() {
        return this.#chain;
    }

    async *replay() {
        // One pass, batched by pos — the journal from the beginning, in
        // order; a broken line is real corruption and throws (a
        // transactional store has no torn tail to forgive).
        await this.#schema();
        let after = 0;
        for (;;) {
            const page = await this.#pool.query(
                'SELECT pos, record FROM ratchet_journal WHERE pos > $1 ORDER BY pos LIMIT 500',
                [after],
            );
            for (const row of page.rows) {
                yield JSON.parse(row.record);
                after = Number(row.pos);
            }
            if (page.rows.length < 500) return;
        }
    }

    async put(data: any, mediaType: any) {
        const bytes = Buffer.from(data, 'base64');
        const { createHash } = await import('node:crypto');
        const ref = blobRef(createHash('sha256').update(bytes).digest('hex'));
        await this.#claim();
        await this.#pool.query(
            'INSERT INTO ratchet_blobs (ref, media_type, bytes) VALUES ($1, $2, $3) ON CONFLICT (ref) DO NOTHING',
            [ref, mediaType, bytes],
        );
        return ref;
    }

    async get(ref: any) {
        await this.#schema();
        const found = await this.#pool.query('SELECT bytes FROM ratchet_blobs WHERE ref = $1', [ref]);
        return found.rows[0]?.bytes.toString('base64') ?? null;
    }

    // The plane, enumerated — refs only cross the wire in pages; this
    // medium recorded media types, so they travel too.
    async *list() {
        await this.#schema();
        let after = '';
        for (;;) {
            const page = await this.#pool.query(
                'SELECT ref, media_type FROM ratchet_blobs WHERE ref > $1 ORDER BY ref LIMIT 500',
                [after],
            );
            for (const row of page.rows) {
                yield { ref: row.ref, mediaType: row.media_type };
                after = row.ref;
            }
            if (page.rows.length < 500) return;
        }
    }

    // The epoch fence needs no release: the next claimant bumps it and
    // this writer's appends start failing loudly — that IS the goodbye.
    // The chain drains FIRST: a close must flush the journal's tail.
    async release() {
        await this.#chain;
        await this.#pool.end();
    }
}
