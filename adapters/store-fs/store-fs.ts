import { open, readFile, writeFile, mkdir, access, readdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { blobRef, blobHash } from '../../core/blob/index.ts';
import { alive } from '../std/index.ts';

// store-fs — the filesystem archive adapter: one JSONL journal on the
// filesystem, plus the blob plane as a content-addressed directory next
// to it (git's own layout: blobs/ab/cdef…). The natural form for this
// machine: fs append IS the ratchet (the past of the file never
// changes), one record per line, replay is a read from the top; a blob
// is immutable by identity, so writing it is idempotent and dedup is
// free. No index, no compaction, no schema — an adapter is a wire
// format; those are later adapters' trades.
export class FsStore {
    #path;
    #chain = Promise.resolve(); // appends land in call order — the contract's one ordering demand
    #fenced = false;
    #handle: any = null; // the journal's open fd — held so every append can reach the platter, not just the page cache
    #pending = 0; // appends accepted but not yet synced — the group-commit counter

    constructor(path: any) {
        this.#path = path;
    }

    // The fence — ONE legitimate writer per archive (two
    // machines interleaving one journal write
    // a lie neither of them told). Claimed lazily at the first append,
    // by O_EXCL: the fence file names the holder's pid. A fence whose
    // holder is dead is stale and taken over (a crash must never need a
    // manual rm); a live holder refuses the second writer loudly.
    // Readers replay freely — the fence guards writes, not reads.
    async #fence() {
        if (this.#fenced) return;
        const fence = `${this.#path}.fence`;
        try {
            await writeFile(fence, String(process.pid), { flag: 'wx' });
        } catch (err: any) {
            if (err.code !== 'EEXIST') throw err;
            const holder = Number(await readFile(fence, 'utf8').catch(() => '0'));
            if (holder > 0 && holder !== process.pid && alive(holder)) {
                throw new Error(
                    `store-fs: the archive at ${this.#path} is fenced by live pid ${holder} — one legitimate writer per archive`,
                );
            }
            await writeFile(fence, String(process.pid)); // stale: the holder is gone — take over
        }
        this.#fenced = true;
    }

    // Journal one record. Order is kept by chaining writes; a faulted
    // write rejects ITS caller's promise but never poisons the chain —
    // the next append still lands, in order, so one disk hiccup costs
    // one record, not the archive.
    // Durability is fdatasync, group-committed: a lone append syncs
    // before it resolves; a burst of appends syncs ONCE, behind the
    // last of the batch (the classic WAL trade — the platter is paid
    // per quiescence, not per record). Without the sync the "append
    // succeeded" answer would mean only the page cache, and an ordinary
    // SIGKILL — not just power loss — could eat the tail.
    append(record: any) {
        const line = JSON.stringify(record) + '\n';
        this.#pending += 1;
        const write = this.#chain.then(async () => {
            try {
                await this.#fence();
                this.#handle ??= await open(this.#path, 'a');
                await this.#handle.write(line, null, 'utf8');
            } finally {
                this.#pending -= 1;
            }
            if (this.#pending === 0) await this.#handle.datasync();
        });
        this.#chain = write.catch(() => {});
        return write;
    }

    // Drain the append queue to the medium — the burst boundary's
    // checkpoint (core/store port). Never rejects: every faulted append
    // already rejected its own caller.
    flush() {
        return this.#chain;
    }

    // The journal from the beginning. A missing file is a fresh archive,
    // not a fault. A torn LAST line (the process died mid-append) is the
    // one expected corruption of a journal and is dropped, the
    // log-structured recovery canon: truncate the torn tail, everything
    // before it is intact by construction. A torn line anywhere else is
    // real corruption and throws.
    // The blob plane: bytes in (base64), ref out. Content identity —
    // the name IS the content — so a second put of the same bytes finds
    // the file already there and writes nothing: dedup by construction.
    async put(data: any, _mediaType: any) {
        const bytes = Buffer.from(data, 'base64');
        const hash = createHash('sha256').update(bytes).digest('hex');
        const dir = join(`${this.#path}.blobs`, hash.slice(0, 2));
        const file = join(dir, hash.slice(2));
        try {
            await access(file); // already owned: identical bytes, one copy
        } catch {
            await mkdir(dir, { recursive: true });
            await writeFile(file, bytes);
        }
        return blobRef(hash);
    }

    // ref -> base64 bytes; null when the blob plane does not hold it (a
    // torn plane is the caller's honest degradation, not a throw).
    async get(ref: any) {
        const hash = blobHash(ref);
        try {
            const bytes = await readFile(join(`${this.#path}.blobs`, hash.slice(0, 2), hash.slice(2)));
            return bytes.toString('base64');
        } catch {
            return null;
        }
    }

    // The plane, enumerated: the directory layout IS the index (git's
    // own trick) — two hex levels walk back into refs. No media types:
    // this adapter never recorded them, and absence is the honest
    // answer, not a guess.
    async *list() {
        let shards;
        try {
            shards = await readdir(`${this.#path}.blobs`);
        } catch (err: any) {
            if (err.code === 'ENOENT') return; // no blob was ever owned — an empty plane, not a fault
            throw err;
        }
        for (const shard of shards) {
            for (const rest of await readdir(join(`${this.#path}.blobs`, shard))) {
                yield { ref: blobRef(`${shard}${rest}`) };
            }
        }
    }

    // Release the fence — the clean-shutdown courtesy (a crash relies on
    // the staleness takeover instead). Idempotent, never throws. The
    // append chain drains FIRST: a close must flush the journal's tail
    // (the machine's #journal never awaits — the flush is the adapter's).
    async release() {
        await this.#chain;
        await this.#handle?.close().catch(() => {});
        this.#handle = null;
        if (!this.#fenced) return;
        this.#fenced = false;
        await rm(`${this.#path}.fence`, { force: true }).catch(() => {});
    }

    async *replay() {
        let text;
        try {
            text = await readFile(this.#path, 'utf8');
        } catch (err: any) {
            if (err.code === 'ENOENT') return;
            throw err;
        }
        const lines = text.split('\n').filter(line => line !== '');
        for (let i = 0; i < lines.length; i++) {
            let record;
            try {
                record = JSON.parse(lines[i]!);
            } catch (err: any) {
                if (i === lines.length - 1) return; // the torn tail
                throw err;
            }
            yield record;
        }
    }
}

// pid liveness reads from adapters/std — the ONE home for host guards
// two islands need identically (this fence and computer-docker's
// reaper read the same predicate; hand-synced copies would drift).
