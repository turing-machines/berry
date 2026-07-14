// Canonical serialization — the ONE home for every string that keys a
// derivation or addresses a cache. Two
// encodings of the same request must be byte-equal, or replay silently
// forks: the same compaction keyed by two key-orderings is two cache entries
// for one payment. Stable key order, no whitespace, undefined-as-absent
// (a field not set and a field absent are the same declaration).
export function canonical(value: any) {
    return JSON.stringify(sort(value)) ?? 'null';
}

function sort(value: any): any {
    if (Array.isArray(value)) return value.map(item => (item === undefined ? null : sort(item)));
    if (value !== null && typeof value === 'object') {
        const out: Record<string, any> = {};
        for (const key of Object.keys(value).sort()) {
            if (value[key] !== undefined) out[key] = sort(value[key]);
        }
        return out;
    }
    return value;
}
