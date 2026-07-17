import { createHash } from 'node:crypto';

// The seam cache: a POSITIVE
// answer is remembered for a bounded ttl, so the hot path stops paying
// a network round-trip per request. Fail-closed stays fail-closed:
// refusals are NEVER cached — an auth service that is down admits
// nobody, every time it is asked. The honest trade, named: a revoked
// session lingers at most ttlMs. Keys are token hashes — the cache
// never holds a bearer token in memory, only what it answered.

// Entries past this count trigger a prune of the expired; the cache is
// a courtesy, never a registry.
const PRUNE_AT = 4096;

export function withAuthCache(authenticate: any, { ttlMs, now = Date.now }: any) {
    const cache = new Map();
    return async (headers: any) => {
        const header = headers.authorization ?? '';
        if (!header.startsWith('Bearer ') || ttlMs <= 0) return authenticate(headers);
        const key = createHash('sha256').update(header).digest('hex');
        const hit = cache.get(key);
        if (hit !== undefined && hit.until > now()) return hit.principal;
        cache.delete(key);
        const principal = await authenticate(headers);
        if (principal !== undefined) {
            if (cache.size >= PRUNE_AT) {
                const at = now();
                for (const [held, entry] of cache) if (entry.until <= at) cache.delete(held);
                // Still full of live entries: drop the oldest-inserted
                // half. Evicted tokens simply re-authenticate —
                // correctness never depends on a hit.
                if (cache.size >= PRUNE_AT) {
                    let toDrop = cache.size >> 1;
                    for (const held of cache.keys()) {
                        if (toDrop-- <= 0) break;
                        cache.delete(held);
                    }
                }
            }
            cache.set(key, { principal, until: now() + ttlMs });
        }
        return principal;
    };
}
