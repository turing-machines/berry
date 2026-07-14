#!/usr/bin/env node
import { access } from 'node:fs/promises';
import { FsStore } from '../adapters/store-fs/index.ts';
import { ShreddedStore } from '../adapters/store-shred/index.ts';

// The expire operation — retention over a SHREDDED archive:
// walk the journal RAW (envelopes need no opening — retention decides
// by metadata, never by content), compute what must live, destroy the
// keys of what may die. The journal itself is never touched (§10);
// what dies reads as its tombstone forever after (§5).
//
// What MUST live, by construction:
//   - every seq a binding points at (a binding dereferences forever);
//   - every LIVE context: the latest compaction/park window per agent plus
//     the stretch lived after it (what restore would wake);
//   - anything too young, and anything with no timestamp (older than
//     the `at` field itself — conservative: unknown age never dies).
// The foreign plane (id 0) has no contexts — age alone governs it.
//
// usage: node cmd/retain.ts <journal> <keysdir> --older-than <days> [--dry]
const [journal, keys] = process.argv.slice(2);
const days = Number(process.argv[process.argv.indexOf('--older-than') + 1]);
const dry = process.argv.includes('--dry');
if (!journal || !keys || !Number.isFinite(days)) {
    console.error('usage: node cmd/retain.ts <journal> <keysdir> --older-than <days> [--dry]');
    process.exit(1);
}
try {
    await access(keys);
} catch {
    console.error('retain: no keys directory — an unshredded archive keeps everything (mount store-shred to make retention possible)');
    process.exit(1);
}

const cutoff = Date.now() - days * 86_400_000;
const raw = new FsStore(journal);
const protectedSeqs = new Set();
const anchors = new Map(); // id -> stream index of the latest cursor
const lines = new Map(); // id -> [{seq, at: stream index}]
const candidates = []; // { seq, at }
let index = 0;
for await (const record of raw.replay()) {
    index++;
    if (record.kind === 'message') {
        if (!lines.has(record.agent)) lines.set(record.agent, []);
        lines.get(record.agent).push({ seq: record.seq, index });
        if (record.agent !== 0 || true) candidates.push({ seq: record.seq, at: record.at, id: record.agent });
    } else if (record.kind === 'episode' && record.window) {
        anchors.set(record.by, { index, window: record.window });
    } else if (record.kind === 'park') {
        anchors.set(record.agent, { index, window: record.window ?? record.seqs ?? [] });
    } else if (record.kind === 'bind' && Number.isInteger(record.seq)) {
        protectedSeqs.add(record.seq); // bindings dereference forever
    }
}
for (const [id, anchor] of anchors) {
    for (const seq of anchor.window) protectedSeqs.add(seq);
    for (const entry of lines.get(id) ?? []) if (entry.index > anchor.index) protectedSeqs.add(entry.seq);
}
for (const [id, entries] of lines) {
    if (id === 0 || anchors.has(id)) continue;
    for (const entry of entries) protectedSeqs.add(entry.seq); // a context with no cursor is ALL live tail
}

const store = new ShreddedStore(raw, { keys });
let destroyed = 0;
let kept = 0;
for (const { seq, at } of candidates) {
    const young = !Number.isFinite(at) || at >= cutoff; // unknown age never dies
    if (young || protectedSeqs.has(seq)) {
        kept++;
        continue;
    }
    if (!dry) await store.destroy({ seq });
    destroyed++;
    if (dry) console.log(`would destroy m${seq}`);
}
console.log(`retain: ${destroyed} key(s) ${dry ? 'would be ' : ''}destroyed, ${kept} kept (protected or young); the journal is untouched`);
