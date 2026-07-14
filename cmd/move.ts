#!/usr/bin/env node
import { FsStore } from '../adapters/store-fs/index.ts';
import { PgStore } from '../adapters/store-pg/index.ts';

// The mover — the archive changes its medium:
// replay the source, append to the target,
// carry the blob plane, VERBATIM. The mover is a wire, not a reader —
// it opens no envelope and re-seals no chain: shred envelopes and
// sign chains are bytes, and bytes travel; a signed copy still answers
// cmd/verify.ts, a shredded copy still opens with its keys. What never
// travels through the port is the key directories — they live beside
// the archive on the world's disk, and the operator carries them.
//
//   node cmd/move.ts <from> <to> [--dry]
//
// Each side is a journal path on disk or a postgres:// URL (STORE's
// own shapes). The target must be a FRESH archive: landing on records
// already there would interleave two histories — and break any chain.
//
// §11 test 4 is why this lives in the world: portability must survive
// the model's absence; §5 is how it reports — whatever cannot travel
// is counted and named, never silent.
const [from, to] = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const dry = process.argv.includes('--dry');
if (!from || !to || from === to) {
    console.error('usage: node cmd/move.ts <from> <to> [--dry] — each side a journal path or a postgres:// URL, never the same');
    process.exit(1);
}

const open = (side: any) =>
    side.startsWith('postgres://') || side.startsWith('postgresql://') ? new PgStore(side) : new FsStore(side);
const source: any = open(from);
const target = open(to);

// The fresh-target wall: one journal, one history.
for await (const _ of target.replay()) {
    console.error('move: the target already holds a journal — a move lands on a fresh archive, never on top of one');
    process.exit(1);
}

// The journal travels first, verbatim and in order. Envelopes and
// signatures are noticed only to say what the copy still needs.
let records = 0;
let shredded = false;
let signed = false;
for await (const record of source.replay()) {
    records++;
    if (record.sig !== undefined) signed = true;
    for (const value of Object.values(record)) {
        if (value !== null && typeof value === 'object' && typeof (value as any).shred === 'string') shredded = true;
    }
    if (!dry) await target.append(record);
}
if (records === 0) {
    console.error(`move: ${from} replays empty — nothing to move (is the path right?)`);
    process.exit(1);
}

// The blob plane: what rests is what travels — under a shredder that
// is ciphertext, and its content identity survives the trip by
// construction (put re-hashes the same bytes). A plane that returns a
// different ref is corrupt, and the move stops loudly rather than
// deliver a copy that lies about identity.
let blobs = 0;
for await (const { ref, mediaType } of source.list()) {
    const bytes = await source.get(ref);
    if (bytes === null) {
        console.error(
            `move: blob ${ref} enumerates but does not read — the source plane is torn; the copy at ${to} is incomplete: remove it, fix the source, move again`,
        );
        process.exit(1);
    }
    if (!dry) {
        const landed = await target.put(bytes, mediaType ?? 'application/octet-stream');
        if (landed !== ref) {
            console.error(`move: blob ${ref} landed as ${landed} — a plane that renames content lies about identity`);
            process.exit(1);
        }
    }
    blobs++;
}

// The copy answers for itself: recount both sides. A source that grew
// mid-move means a live machine was writing — the copy is a torn
// instant, said loudly (§5). Move cold archives.
if (!dry) {
    let sourceNow = 0;
    for await (const _ of source.replay()) sourceNow++;
    let landed = 0;
    for await (const _ of target.replay()) landed++;
    if (sourceNow !== records || landed !== records) {
        console.error(
            `move: the archive moved under us — source ${records} -> ${sourceNow}, target ${landed}; stop the machine and move a cold archive`,
        );
        process.exit(1);
    }
}

await source.release?.();
await target.release?.();

console.log(`move: ${records} record(s), ${blobs} blob(s) ${dry ? 'would travel' : 'traveled'} ${from} -> ${to}`);
if (signed) console.log('move: the archive is signed — the chain traveled verbatim; cmd/verify.ts attests the copy');
if (shredded)
    console.log('move: the archive is shredded — the KEY DIRECTORY does not travel through the port; carry it beside the copy yourself');
