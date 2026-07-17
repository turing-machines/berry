import { randomBytes, createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { writeFile, readFile, readdir, rename, rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { MESSAGE, EPISODE, PARK } from '../../core/store/index.ts';
import { blobRef, blobHash } from '../../core/blob/index.ts';

// A blob's key-file id — the ref's hash truncated to a filesystem stem
// (the key file's existence IS "these bytes are owned"). ONE derivation:
// put, get and destroy must agree on the name, or a blob's key orphans
// from its bytes and the erasure door misses.
const blobId = (ref: any) => `b${blobHash(ref).slice(0, 32)}`;

// Crypto-shredding — the answer to the
// one honest conflict of this platform: the archive is FOREVER (CANON
// §10) and the law says ERASE. Both hold, because destruction is a key
// operation, not a log operation: a Store decorator encrypts what it
// journals (AES-256-GCM, a key per item, keys in their own little
// directory), and destroy() kills the KEY — the journal keeps its
// bytes, replay keeps its order, and the destroyed content reads as an
// honest tombstone (§5: the loss is said), never as data.
//
// What is enveloped: the WAL's payloads — MESSAGE.content (keyed
// m<seq>, so an erasure request can name trajectory coordinates), the
// legacy verbatim EPISODE.episode / PARK.messages, and the blob plane
// (a key per blob; the ref stays the PLAINTEXT's content identity, so
// dedup survives encryption — two puts of the same bytes find the same
// key file and write nothing).
//
// The decorator speaks the store port exactly (the conformance suite
// runs over it); destroy() is ITS verb, the operator's door — the
// machine never destroys.
//
// The envelope — the vault's second wall: with
// a KEK offered, key files at rest are themselves ciphertext — data
// keys wrap under a NAMED master from the deployment's secret channel,
// the keyfile's own name rides as AAD (a wrapped key transplanted
// between names fails authentication), and the KEK is never stored:
// holding the journal and the key directory without it is holding
// nothing, which is what "KMS-backed" ever meant. Reads accept the
// current KEK, any retired one (the rotation window), and bare legacy
// keys (a pre-envelope vault stays readable forever); writes always
// wrap under the current. A key under a KEK nobody offered refuses
// LOUDLY (§5) — reading it as a tombstone would bury live content
// behind a config typo.
export class ShreddedStore {
    #inner;
    #keys;
    #keks; // [current, ...retired]; empty = the bare vault, verbatim

    constructor(inner: any, { keys, kek, retired = [] }: { keys: any; kek?: any; retired?: any[] }) {
        this.#inner = inner;
        this.#keys = keys; // the key directory — the ONE thing a backup may exclude and an erasure must reach
        this.#keks = kek ? [kek, ...retired] : [];
    }

    // Serialized like every writer in the stack (the store-fs chain):
    // sealing awaits key material, so a payload-bearing record takes
    // more turns than a bare one — two un-awaited appends of mixed
    // kinds would reach the inner store out of call order.
    #chain = Promise.resolve();
    append(record: any) {
        const write = this.#chain.then(async () => {
            // The payload-bearing kinds are named by the dialect's OWN
            // constants (core/store) — the shredder and the writer cannot
            // disagree on what a message is called: a literal here would be
            // one rename away from silent plaintext at rest.
            const enveloped = { ...record };
            if (record.kind === MESSAGE && record.content !== undefined) {
                enveloped.content = await this.#seal(`m${record.seq}`, record.content);
            } else if (record.kind === EPISODE && record.episode !== undefined) {
                enveloped.episode = await this.#seal(`e${record.n}`, record.episode);
            } else if (record.kind === PARK && record.messages !== undefined) {
                enveloped.messages = await this.#seal(`p${record.agent}-${randomBytes(4).toString('hex')}`, record.messages);
            }
            await this.#inner.append(enveloped);
        });
        this.#chain = write.catch(() => {});
        return write;
    }

    async *replay() {
        for await (const record of this.#inner.replay()) {
            const opened = { ...record };
            if (isEnvelope(record.content)) opened.content = await this.#open(record.content, TOMBSTONE);
            if (isEnvelope(record.episode)) opened.episode = await this.#open(record.episode, []);
            if (isEnvelope(record.messages)) opened.messages = await this.#open(record.messages, []);
            yield opened;
        }
    }

    // The blob plane: ref = the PLAINTEXT's identity; bytes at rest are
    // ciphertext under a per-blob key. Dedup by construction: the key
    // file's existence IS "these bytes are owned".
    async put(data: any, mediaType: any) {
        const plain = Buffer.from(data, 'base64');
        const ref = blobRef(createHash('sha256').update(plain).digest('hex'));
        const id = blobId(ref);
        const existing = await this.#key(id);
        if (existing !== null) return ref;
        const key = randomBytes(32);
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', key, iv);
        const sealed = Buffer.concat([cipher.update(plain), cipher.final()]);
        const cipherRef = await this.#inner.put(
            Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64'),
            mediaType,
        );
        await this.#keep(id, { key: key.toString('hex'), at: cipherRef });
        return ref;
    }

    async get(ref: any) {
        const id = blobId(ref);
        const keyfile = await this.#key(id);
        if (keyfile === null) return null; // destroyed or never owned — absence, honestly
        const sealed = await this.#inner.get(keyfile.at);
        if (sealed === null) return null;
        const bytes = Buffer.from(sealed, 'base64');
        const decipher = createDecipheriv('aes-256-gcm', Buffer.from(keyfile.key, 'hex'), bytes.subarray(0, 12));
        decipher.setAuthTag(bytes.subarray(12, 28));
        try {
            return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('base64');
        } catch {
            return null; // a torn envelope is absence, never a crash
        }
    }

    // The erasure door — the operator's, never the machine's. Kills
    // keys: by trajectory coordinate ({ seq }), by blob ({ ref }), or a
    // raw key id. Idempotent; the journal is untouched.
    async destroy(target: any) {
        const id =
            typeof target === 'string' ? target : target.seq !== undefined ? `m${target.seq}` : blobId(target.ref);
        await rm(join(this.#keys, id), { force: true });
    }

    // The checkpoint passes through: the envelope queue drains, then
    // the inner medium answers for durability (core/store port flush).
    async flush() {
        await this.#chain;
        return this.#inner.flush?.();
    }

    async release() {
        await this.#chain; // the envelope queue drains before the inner store says goodbye
        return this.#inner.release?.();
    }

    async #seal(id: any, payload: any) {
        const key = randomBytes(32);
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', key, iv);
        const sealed = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
        await this.#keep(id, { key: key.toString('hex') });
        return {
            shred: id,
            iv: iv.toString('base64'),
            tag: cipher.getAuthTag().toString('base64'),
            data: sealed.toString('base64'),
        };
    }

    async #open(envelope: any, gone: any) {
        const keyfile = await this.#key(envelope.shred);
        if (keyfile === null) return gone; // the key is dead: the content reads as its tombstone
        try {
            const decipher = createDecipheriv(
                'aes-256-gcm',
                Buffer.from(keyfile.key, 'hex'),
                Buffer.from(envelope.iv, 'base64'),
            );
            decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
            const plain = Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]);
            return JSON.parse(plain.toString('utf8'));
        } catch {
            return gone;
        }
    }

    // A missing or torn key file is absence (the shred, honored); a
    // WRAPPED file is a different matter — unwrap failures throw, they
    // never read as tombstones (§5: a config typo must not bury live
    // content as "destroyed").
    async #key(id: any) {
        let stored;
        try {
            stored = JSON.parse(await readFile(join(this.#keys, id), 'utf8'));
        } catch {
            return null;
        }
        if (stored === null || typeof stored !== 'object' || typeof stored.kek !== 'string') {
            return stored; // a bare legacy key — a pre-envelope vault stays readable forever
        }
        return unwrapKeyfile(this.#keks, id, stored);
    }

    async #keep(id: any, keyfile: any) {
        await mkdir(this.#keys, { recursive: true });
        await writeFile(join(this.#keys, id), wrapKeyfile(this.#keks[0], id, keyfile), { mode: 0o600 });
    }

    // The resting plane, enumerated (the mover's door): under this
    // decorator the bytes at rest are ciphertext, and that is exactly
    // what a faithful copy carries — plaintext identities live in the
    // key files, which never travel through the port.
    list() {
        return this.#inner.list();
    }
}

// The envelope at rest: { kek, iv, tag, data } — data seals the keyfile
// JSON under the named master (AES-256-GCM), and the keyfile's own NAME
// plus the KEK's id ride as AAD, so a wrapped key transplanted between
// names (or between masters' stories) fails authentication instead of
// opening the wrong door. No KEK offered = the bare vault, verbatim.
const wrapKeyfile = (kek: any, id: any, keyfile: any) => {
    if (kek === undefined) return JSON.stringify(keyfile);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', kek.key, iv);
    cipher.setAAD(Buffer.from(`${id}:${kek.id}`));
    const data = Buffer.concat([cipher.update(JSON.stringify(keyfile), 'utf8'), cipher.final()]);
    return JSON.stringify({
        kek: kek.id,
        iv: iv.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        data: data.toString('base64'),
    });
};

const unwrapKeyfile = (keks: any, id: any, stored: any) => {
    const kek = keks.find((candidate: any) => candidate.id === stored.kek);
    if (kek === undefined) {
        throw new Error(
            `store-shred: key "${id}" is wrapped under KEK "${stored.kek}" and nobody offered it — a wrapped vault without its master is nothing; offer it as current, retired, or the sweep's --from`,
        );
    }
    try {
        const decipher = createDecipheriv('aes-256-gcm', kek.key, Buffer.from(stored.iv, 'base64'));
        decipher.setAAD(Buffer.from(`${id}:${kek.id}`));
        decipher.setAuthTag(Buffer.from(stored.tag, 'base64'));
        return JSON.parse(
            Buffer.concat([decipher.update(Buffer.from(stored.data, 'base64')), decipher.final()]).toString('utf8'),
        );
    } catch {
        throw new Error(
            `store-shred: key "${id}" fails its envelope under KEK "${stored.kek}" — the key file was altered or transplanted`,
        );
    }
};

// "<id>=<hex64>" from the deployment's secret channel -> { id, key }.
// Loud on malformation: a half-read KEK that silently mounted a bare
// vault would write the very plaintext keys the envelope exists to end.
export const parseKek = (spec: any) => {
    const eq = spec.indexOf('=');
    const id = eq > 0 ? spec.slice(0, eq).trim() : '';
    const hex = eq > 0 ? spec.slice(eq + 1).trim() : '';
    if (id === '' || !/^[0-9a-fA-F]{64}$/.test(hex)) {
        throw new Error(`store-shred: malformed KEK "${spec}" — expected <id>=<64 hex chars> (mint one: openssl rand -hex 32)`);
    }
    return { id, key: Buffer.from(hex, 'hex') };
};

// The rotation sweep: every key
// file in the vault rewraps under `to` — bare legacy keys and keys
// under the `from` KEKs alike. No journal or blob ciphertext is
// touched: the KEK only ever encrypted keys, and that indirection is
// the entire reason rotating the master costs kilobytes. A key under a
// KEK not offered fails the WHOLE sweep, named — never skipped silently
// into unreadability (§5); files that are not shred keys (a co-located
// signing.json) are counted as skipped and left alone.
export async function rewrapKeys(dir: any, { to, from = [] }: any) {
    let rewrapped = 0;
    let current = 0;
    let skipped = 0;
    for (const name of await readdir(dir)) {
        const path = join(dir, name);
        if (name.endsWith('.rewrap')) {
            // a sweep died between write and rename — the real key file
            // is whole (rename is atomic), this is the torn half: healed
            await rm(path, { force: true });
            continue;
        }
        let stored;
        try {
            stored = JSON.parse(await readFile(path, 'utf8'));
        } catch {
            skipped++; // unreadable as JSON — not a key file; counted, untouched
            continue;
        }
        let keyfile;
        if (stored !== null && typeof stored === 'object' && typeof stored.kek === 'string') {
            if (stored.kek === to.id) {
                current++;
                continue;
            }
            keyfile = unwrapKeyfile(from, name, stored);
        } else if (stored !== null && typeof stored === 'object' && typeof stored.key === 'string') {
            keyfile = stored; // a bare legacy key counts as retiring
        } else {
            skipped++; // JSON, but not a shred key (signing.json lives beside some vaults)
            continue;
        }
        // Atomic per key: a crash leaves the old wrap or the new, never
        // a torn file — the vault stays readable through the sweep.
        await writeFile(`${path}.rewrap`, wrapKeyfile(to, name, keyfile), { mode: 0o600 });
        await rename(`${path}.rewrap`, path);
        rewrapped++;
    }
    return { rewrapped, current, skipped };
}

// §5: a destroyed message says what it is — machine restore carries it
// as ordinary content, memory search never sees the plaintext again.
const TOMBSTONE = '[destroyed by disposition — the key is gone]';

const isEnvelope = (value: any) => value !== null && typeof value === 'object' && typeof value.shred === 'string';
