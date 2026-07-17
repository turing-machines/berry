// adapters/std — the HOST correspondence layer: the one shared home for
// host-facing truths every adapter needs identically. Adapters are
// islands (arch-check: no sibling imports) and core is pure (no node:*,
// no process.*), so a truth that touches the host and is needed by two
// adapters has no other legal home — without this island it would be
// duplicated and "kept identical by hand" (store-fs's fence liveness
// and computer-docker's reaper liveness are the same predicate; the
// host and jailed computers project one disk the same way).
// This island is the paid exception the two walls jointly force: it
// vends no vendor, opens no wire — host predicates and the disk
// projection (projection.ts), no more — and it is the ONE adapters
// folder a sibling may import (arch-check names it).

// A pid is alive unless the kernel says ESRCH — EPERM means it exists
// beyond our reach, which is still alive (a fence/reaper stays honest for
// holders owned by another user). A non-integer or non-positive pid is
// not a real holder (a torn or garbage source) — it reads as DEAD, so a
// stale claim is taken over rather than wedging on a NaN.
export function alive(pid: any) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (err: any) {
        return err.code !== 'ESRCH';
    }
}

import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';

// The read() cap — a blob a computer lifts off its disk is bounded (a
// media artifact, not the disk). Generous enough for audio and short
// video; the operator raises it if a use case needs more.
const READ_MAX = 64 * 1024 * 1024;
// Extension -> media type: the adapter's best GUESS for read(); the door
// sniffs the bytes and overrides on disagreement (core/blob sniff), so this
// only has to be right when the magic is silent (an MP3 with no ID3, a bare
// .txt). Not exhaustive — the unknown falls to octet-stream, a citable blob.
const MIME: Record<string, string> = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
    '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.flac': 'audio/flac', '.m4a': 'audio/mp4', '.opus': 'audio/opus',
    '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
    '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown', '.json': 'application/json', '.csv': 'text/csv',
};

// The shared guts of every computer adapter's read() — the second truth
// two islands need identically (the alive precedent): stat, the cap,
// the bytes, the extension's guess. Each adapter owns only its PATH
// SEAM (the host reads any real path; the jail maps /work to its
// disk's host side). A miss answers `{ error }` NAMING the cause — a
// refusal that conflates "nothing there" with "too big" with "not a
// file" breeds a confabulated rule at the door (§5: name the cause,
// not just the fact); the door quotes it and adds the cure.
export async function readBlob(path: string): Promise<{ data: string; media_type: string } | { error: string }> {
    try {
        const info = await stat(path);
        if (!info.isFile()) return { error: 'not a regular file (a directory, or a device)' };
        if (info.size > READ_MAX) {
            return { error: `${Math.ceil(info.size / (1024 * 1024))} MB is past the read cap (${READ_MAX / (1024 * 1024)} MB)` };
        }
        const bytes = await readFile(path);
        return { data: bytes.toString('base64'), media_type: MIME[extname(path).toLowerCase()] ?? 'application/octet-stream' };
    } catch (e: any) {
        return { error: e?.code === 'ENOENT' ? 'nothing exists at this path' : String(e?.message ?? e) };
    }
}
