import { createHash, generateKeyPairSync, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { canonical } from '../../core/std/index.ts';

// The signed archive — tamper-evidence for the truth about the past
// (CANON §11 test 2):
// every record carries the digest of its predecessor and an ed25519
// signature over the whole sealed line, so excision, reordering or
// mutation anywhere but the torn tail breaks the chain LOUDLY on
// replay. A Store decorator like the shredder, and composable with it
// in exactly one order — shred OUTSIDE, sign INSIDE — so the signature
// covers what actually rests on disk (the envelope): destroying a key
// removes no bytes, and the chain survives every erasure by
// construction.
//
// The keypair lives beside the journal (signing.json — the private
// half); the PUBLIC half is what an operator hands to a third party:
// cmd/verify.ts replays any copy of the archive against it. Blobs need
// no signature — a sha256 ref is its own attestation.
//
// Yielded records are CLEAN (prev/sig stripped): verification is this
// decorator's business, not its readers'.
export class SignedStore {
    #inner;
    #keys;
    #key: any = null; // { private, public } KeyObjects
    #tip: any; // digest of the last sealed line; undefined until claimed

    constructor(inner: any, { keys }: { keys: any }) {
        // The one order, refused at construction instead of trusted to
        // the composition root's line order: an inner that can DESTROY
        // (the erasure verb is the capability's own signature) would
        // mutate bytes under a chain already sealed over them — the
        // first erasure would then break every later replay. A boot
        // error names the law; a comment would merely plead it.
        if (typeof inner?.destroy === 'function') {
            throw new Error('store-sign: sign INSIDE, shred OUTSIDE — the signature must cover what rests on disk');
        }
        this.#inner = inner;
        this.#keys = keys;
    }

    // The hash chain IS order made cryptographic — two un-awaited
    // appends must not race the tip (both would seal against the same
    // prev, and replay would call it tampering). The store-fs chain
    // discipline, exactly: serialize, never poison, drain at
    // release.
    #chain = Promise.resolve();
    append(record: any) {
        const write = this.#chain.then(async () => {
            await this.#claim();
            const sealed = { ...record, prev: this.#tip };
            const sig = sign(null, Buffer.from(canonical(sealed)), this.#key.private).toString('base64');
            const line = { ...sealed, sig };
            await this.#inner.append(line);
            this.#tip = digest(line);
        });
        this.#chain = write.catch(() => {});
        return write;
    }

    async *replay() {
        await this.#claim();
        let tip = 'genesis';
        let n = 0;
        for await (const line of this.#inner.replay()) {
            n++;
            const { prev, sig, ...record } = line;
            if (prev !== tip) {
                throw new Error(`signed archive: the chain breaks at record ${n} — a record was altered, removed or reordered`);
            }
            if (typeof sig !== 'string' || !verify(null, Buffer.from(canonical({ ...record, prev })), this.#key.public, Buffer.from(sig, 'base64'))) {
                throw new Error(`signed archive: record ${n} fails its signature — the journal has been altered`);
            }
            tip = digest(line);
            yield record;
        }
        this.#tip = tip; // a writer opening an existing archive claims the tail by reading it
    }

    put(data: any, mediaType: any) {
        return this.#inner.put(data, mediaType);
    }

    get(ref: any) {
        return this.#inner.get(ref);
    }

    list() {
        return this.#inner.list(); // blobs need no signature — a sha256 ref is its own attestation
    }

    // The checkpoint passes through: the seal queue drains, then the
    // inner medium answers for durability (core/store port flush).
    async flush() {
        await this.#chain;
        return this.#inner.flush?.();
    }

    async release() {
        await this.#chain; // the seal queue drains before the inner store says goodbye
        return this.#inner.release?.();
    }

    // The public half, shareable — what a third party verifies against.
    async publicKey() {
        await this.#claim();
        return this.#key.public.export({ type: 'spki', format: 'pem' }).toString();
    }

    async #claim() {
        if (this.#key === null) {
            await mkdir(this.#keys, { recursive: true });
            const path = join(this.#keys, 'signing.json');
            try {
                const stored = JSON.parse(await readFile(path, 'utf8'));
                this.#key = { private: createPrivateKey(stored.private), public: createPublicKey(stored.public) };
            } catch {
                const pair = generateKeyPairSync('ed25519');
                await writeFile(
                    path,
                    JSON.stringify({
                        private: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
                        public: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
                    }),
                    { mode: 0o600 },
                );
                this.#key = { private: pair.privateKey, public: pair.publicKey };
            }
        }
        if (this.#tip === undefined) {
            // the tail is claimed by reading the whole chain once —
            // verification and recovery are the same walk
            this.#tip = 'genesis';
            for await (const _ of this.replay()); // eslint-disable-line no-empty
        }
    }
}

const digest = (line: any) => createHash('sha256').update(canonical(line)).digest('hex');
