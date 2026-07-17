// The page-lifetime media cache — ONE uri per content address, NEVER
// revoked. A ref is the sha256 of the bytes: what it names cannot change,
// so a minted URL is valid for the document's whole life and the browser
// frees everything at unload. Revocation was the bug's whole anatomy
// (measured live, twice): every reconnect hands the feed a fresh client,
// per-component effects re-ran, cleanups revoked object URLs that state
// (or react-native-web's Image retry-on-rerender) still drew, and the
// console flooded with net::ERR_FILE_NOT_FOUND for the same handful of
// dead blob: addresses on every feed re-render. Content addressing makes
// the cache strictly better than the per-component mint it replaces: the
// same bytes fetch ONCE per page for however many bubbles and panels draw
// them, and a reconnect re-renders over the same living URL instead of
// revoke-and-refetch churn.
//
// On web the uri is an object URL (a data URI holds the whole file in the
// string and media elements choke past a few MB — measured live: of two
// uploaded videos the smaller played, the bigger silently did not; an
// object URL streams from the Blob). Native keeps the data URI — object
// URLs are web-only, and native picks small files anyway.
import { Platform } from 'react-native';

type Client = { blob(ref: string): Promise<globalThis.Blob | null> };

const minted = new Map<string, string | null>(); // ref -> uri; null = the plane does not hold it (permanent for this page)
const inflight = new Map<string, Promise<string | null>>(); // dedupe: N tiles of one ref = one fetch

const toUri = (blob: globalThis.Blob): Promise<string> => {
    if (Platform.OS === 'web' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        return Promise.resolve(URL.createObjectURL(blob));
    }
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('unreadable blob')));
        reader.onerror = () => reject(reader.error ?? new Error('unreadable blob'));
        reader.readAsDataURL(blob);
    });
};

// The bytes behind a ref as a drawable uri. Resolves null when the blob
// plane does not hold the ref (cached — the plane's answer is permanent).
// REJECTS on a transient fault (network, a restarting server) and caches
// nothing, so the next mount or reconnect retries instead of pinning a
// lie for the page's life.
export function blobUri(client: Client, ref: string): Promise<string | null> {
    if (minted.has(ref)) return Promise.resolve(minted.get(ref) ?? null);
    const going = inflight.get(ref);
    if (going !== undefined) return going;
    const fetching = (async () => {
        const blob = await client.blob(ref);
        if (blob === null) {
            minted.set(ref, null);
            return null;
        }
        const uri = await toUri(blob);
        minted.set(ref, uri);
        return uri;
    })();
    inflight.set(ref, fetching);
    void fetching.then(
        () => inflight.delete(ref),
        () => inflight.delete(ref),
    );
    return fetching;
}
