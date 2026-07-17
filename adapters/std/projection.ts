// The disk projection engine — one truth, projected. The archive is
// the home of every machine byte; a computer's disk sees those bytes
// in exactly two shapes, and neither can lie:
//
//   THE PLANE — a blob materializes under its CONTENT ADDRESS
//   (cas/sha256-<hex>, mode 0444, temp-then-rename): an addressed path
//   cannot go stale by construction — staleness is a name-plane
//   disease, and no name ever lands on this surface. The plane is a
//   cache: losing it loses nothing (the store re-materializes it), so
//   eviction is always safe and never required.
//
//   THE FARM — what a call mounts by name lands as per-call COPIES in
//   the call's own cwd (bin/, mnt/ — the volume dialect), entry modes
//   preserved: the taught flow "materialize, then edit the copy on
//   disk" needs writable files, which is why the farm copies instead
//   of hard-linking the read-only plane. Farms are REFCOUNTED per
//   absolute path (concurrent calls of one session share one farm) and
//   torn down at the call's end — a mount answers ONLY inside the exec
//   call that asked for it, held by mechanism now, not by teaching
//   alone. The ghost this kills was observed live: a stale tree served
//   an old version after a re-acquire, and the model recorded a false
//   law it learned from the ghost.
import { mkdir, rename, rm, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { escapes } from '../../core/computer/index.ts';

// the farm's roots inside a call's world — the volume dialect's two
// mount points, and the ONLY subtrees the teardown may touch
const FARM_ROOTS = ['mnt', 'bin'];

const casFile = (ref: string) => ref.replace(':', '-');

export class DiskProjection {
    #dir: string; // the plane's host-side home (<disk>/cas)
    #counts = new Map<string, number>(); // absolute farm path -> live calls holding it
    #planted = false;

    constructor(dir: string) {
        this.#dir = dir;
    }

    get dir() {
        return this.#dir;
    }

    // A blob onto the plane, by its own address: write-once, atomic,
    // read-only. An entry already standing is the dedup — content
    // identity makes the second write a no-op, never a conflict.
    async ensure(ref: string, base64: string): Promise<string> {
        const file = join(this.#dir, casFile(ref));
        if (existsSync(file)) return file;
        await mkdir(this.#dir, { recursive: true });
        const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
        await writeFile(tmp, Buffer.from(base64, 'base64'), { mode: 0o444 });
        await rename(tmp, file);
        return file;
    }

    // The farm: materialize a call's volume into its cwd and hand back
    // the teardown. Every entry with a content ref also lands on the
    // plane (the standing read-only spelling). The teardown removes
    // exactly what this call holds once no concurrent call shares it,
    // then prunes emptied farm roots — and never touches anything the
    // call's WORK created outside bin/ and mnt/.
    async plant(dir: string, volume: Array<any>): Promise<() => Promise<void>> {
        const held: string[] = [];
        for (const entry of volume) {
            if (escapes(entry?.path)) continue;
            const file = join(dir, entry.path);
            this.#counts.set(file, (this.#counts.get(file) ?? 0) + 1);
            held.push(file);
            await mkdir(dirname(file), { recursive: true });
            await writeFile(file, entry.encoding === 'base64' ? Buffer.from(entry.data, 'base64') : entry.data, {
                mode: entry.mode ?? 0o600,
            });
            if (typeof entry.ref === 'string' && entry.encoding === 'base64') await this.ensure(entry.ref, entry.data);
        }
        this.#planted = this.#planted || held.length > 0;
        return async () => {
            for (const file of held) {
                const count = (this.#counts.get(file) ?? 1) - 1;
                if (count > 0) {
                    this.#counts.set(file, count);
                    continue;
                }
                this.#counts.delete(file);
                await rm(file, { force: true }).catch(() => {});
            }
            await this.#prune(dir);
        };
    }

    // Prune emptied farm roots bottom-up, so a torn-down farm leaves no
    // skeleton of directories behind; a root holding survivors (another
    // call's farm, a file the work itself put there) stays whole.
    async #prune(dir: string) {
        for (const root of FARM_ROOTS) {
            const base = join(dir, root);
            for (let pass = 0; pass < 8; pass++) {
                const empties = await emptyDirs(base);
                if (empties.length === 0) break;
                for (const empty of empties) await rm(empty, { recursive: true, force: true }).catch(() => {});
            }
        }
    }

    // The boot sweep — the backstop for a life that ended without its
    // teardowns (a crash, a power cut): farm roots under a persistent
    // workspace are the machine's surface, swept whole; the work's own
    // files stay untouched.
    static async sweep(workspace: string) {
        for (const root of FARM_ROOTS) {
            await rm(join(workspace, root), { recursive: true, force: true }).catch(() => {});
        }
    }
}

async function emptyDirs(base: string): Promise<string[]> {
    const found: string[] = [];
    const walk = async (at: string): Promise<boolean> => {
        const entries = await readdir(at, { withFileTypes: true }).catch(() => null);
        if (entries === null) return false; // not a directory, or gone
        let empty = true;
        for (const entry of entries) {
            if (entry.isDirectory()) {
                if (await walk(join(at, entry.name))) found.push(join(at, entry.name));
                else empty = false;
            } else {
                empty = false;
            }
        }
        return empty;
    };
    if (await walk(base)) found.push(base);
    return found;
}
