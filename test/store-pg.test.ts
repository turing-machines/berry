import test from 'node:test';
import assert from 'node:assert/strict';
import { conform } from './store-conformance.ts';

// The enterprise archive's suite — needs a real Postgres; skipped
// honestly where the medium is absent. RATCHET_PG_TEST_URL wires it
// (CI runs a service container; locally: docker run postgres).
const url = process.env.RATCHET_PG_TEST_URL;
const opts = url ? {} : { skip: 'no RATCHET_PG_TEST_URL — the pg suite needs its medium' };

if (url) {
    const { PgStore } = await import('../adapters/store-pg/index.ts');
    const pg = (await import('pg')).default;
    // each makeStore() gets a FRESH database: conformance demands empty archives
    let n = 0;
    const admin = new pg.Pool({ connectionString: url, max: 2 });
    const databases = new WeakMap();
    const makeStore = async () => {
        const name = `ratchet_conf_${Date.now()}_${n++}`;
        await admin.query(`CREATE DATABASE ${name}`);
        const dbUrl = url.replace(/\/[^/]*$/, `/${name}`);
        const store = new PgStore(dbUrl);
        databases.set(store, dbUrl);
        return store;
    };
    conform('store-pg', makeStore, async (store: any) => new PgStore(databases.get(store))); // the power boundary: a NEW handle on the same archive

    test('the epoch fence: a newer writer makes the older one fail loudly', opts, async () => {
        const name = `ratchet_fence_${Date.now()}`;
        await admin.query(`CREATE DATABASE ${name}`);
        const dbUrl = url.replace(/\/[^/]*$/, `/${name}`);
        const first = new PgStore(dbUrl);
        await first.append({ kind: 'bind', name: 'a', seq: 1 }); // claims epoch 1
        const second = new PgStore(dbUrl);
        await second.append({ kind: 'bind', name: 'b', seq: 2 }); // claims epoch 2 — the fence moves
        await assert.rejects(() => first.append({ kind: 'bind', name: 'c', seq: 3 }), /fenced out/);
        const records = [];
        for await (const record of second.replay()) records.push(record);
        assert.deepEqual(records.map(r => r.name), ['a', 'b']); // no interleaving, no loss
        await first.release();
        await second.release();
    });

    test.after?.(async () => admin.end());
} else {
    test('store-pg conformance', opts, () => {});
}
