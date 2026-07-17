import test from 'node:test';
import assert from 'node:assert/strict';

// The store port's conformance suite:
// the contract written twice — once as the port's
// doc (core/store.js), once as tests EVERY adapter must pass. A second
// adapter (store-pg, store-s3…) earns its name by running this same
// function, not by resembling the first one.
//
// makeStore() -> a FRESH, empty store instance on every call, writable
// by this process; reopen(store) -> a new handle on the SAME archive
// (the power boundary).
export function conform(name: any, makeStore: any, reopen: any) {
    const drain = async (store: any) => {
        const records = [];
        for await (const record of store.replay()) records.push(record);
        return records;
    };

    test(`${name}: append then replay — the journal comes back whole, in call order`, async () => {
        const store = await makeStore();
        const records = [
            { kind: 'bind', name: 'a', seq: 2 },
            { kind: 'message', agent: 1, seq: 3, role: 'user', content: 'hi' },
            { kind: 'bind', name: 'a', seq: 7 },
        ];
        for (const record of records) await store.append(record);
        assert.deepEqual(await drain(await reopen(store)), records);
    });

    test(`${name}: a fresh archive replays empty, not as a fault`, async () => {
        assert.deepEqual(await drain(await makeStore()), []);
    });

    test(`${name}: fire-and-forget appends land in call order; release drains the tail`, async () => {
        const store = await makeStore();
        // The machine's #journal never awaits (a burst must not block
        // on the archive) — call order and the flush-at-close are the
        // ADAPTER's own law, not the caller's courtesy: a pooled
        // backend that lets two inflight writes commit swapped, or a
        // close that cuts the tail, loses records the park window
        // already names.
        for (let seq = 0; seq < 20; seq++) void store.append({ kind: 'bind', name: 'n', seq });
        await store.release?.();
        const back = await drain(await reopen(store));
        assert.deepEqual(back.map(record => record.seq), [...Array(20).keys()]);
    });

    test(`${name}: the blob plane — content identity, dedup, honest absence`, async () => {
        const store = await makeStore();
        const bytes = Buffer.from('the same bytes').toString('base64');
        const ref = await store.put(bytes, 'text/plain');
        assert.match(ref, /^sha256:[0-9a-f]{64}$/);
        assert.equal(await store.put(bytes, 'text/plain'), ref); // dedup by construction
        assert.equal(await store.get(ref), bytes);
        assert.equal(await store.get('sha256:' + 'f'.repeat(64)), null); // absence degrades, never throws
    });

    test(`${name}: the plane enumerates what rests — a put grows it by one, a duplicate by zero`, async () => {
        // list() answers the RESTING plane, so the law is growth, not
        // ref equality: an enveloping decorator's put returns the
        // plaintext identity while its plane rests ciphertext — both
        // honest, and only growth is common to every adapter.
        const store = await makeStore();
        const count = async () => {
            let n = 0;
            for await (const { ref } of store.list()) {
                assert.match(ref, /^sha256:[0-9a-f]{64}$/);
                n++;
            }
            return n;
        };
        assert.equal(await count(), 0); // a fresh plane enumerates empty, not as a fault
        const bytes = Buffer.from('enumerable bytes').toString('base64');
        await store.put(bytes, 'text/plain');
        assert.equal(await count(), 1);
        await store.put(bytes, 'text/plain'); // dedup is visible to the enumeration too
        assert.equal(await count(), 1);
        await store.put(Buffer.from('other bytes').toString('base64'), 'text/plain');
        assert.equal(await count(), 2);
    });
}
