// The ledger is a fold over the archive (no counter is stored
// ANYWHERE) — replay the
// journal, sum what it says, print the books. The trajectory is
// primary and every compaction is keyed, so the archive already
// holds everything a ledger needs: MESSAGE rows are the data plane
// (weighed by the local rod), EPISODE rows are the derivations (skill,
// model, the seed's size read off the WAL), BIND/SPAWN/PARK the
// control plane. Token counts are the rod's (tiktoken o200k) — a cost
// proxy for what the context carried, not a provider bill: bursts
// re-read the context, and re-reads live in the provider's meter, not
// on the log.
//
// usage: node cmd/ledger.ts [journal.jsonl]   (default: ./archive.jsonl)
import { FsStore } from '../adapters/store-fs/index.ts';
import { MESSAGE, EPISODE, BIND, SPAWN, FOCUS, PARK } from '../core/store/index.ts';
import { cost as costOf } from '../core/meter/index.ts';
import { tiktokenMeter } from '../adapters/meter-tiktoken/index.ts';
const cost = (content: any) => costOf(tiktokenMeter, content);

const path = process.argv[2] ?? 'archive.jsonl';
const store = new FsStore(path);

const agents = new Map(); // id -> {messages, tokens, system}
const compactions = new Map(); // `skill|model` -> {count, seedTokens}
const table = new Map(); // seq -> content (to weigh seeds off the WAL)
let episodes = 0;
let binds = 0;
let tombstones = 0;
let parks = 0;
let records = 0;

const agent = (id: any) => {
    if (!agents.has(id)) agents.set(id, { messages: 0, tokens: 0, system: '?' });
    return agents.get(id);
};

for await (const record of store.replay()) {
    records++;
    if (record.kind === MESSAGE) {
        const a = agent(record.agent);
        a.messages++;
        a.tokens += cost(record.content);
        if (record.seq !== null) table.set(record.seq, record.content);
    } else if (record.kind === EPISODE) {
        episodes++;
        const key = `${record.skill ?? '(pre-ledger)'} | ${record.model ?? '?'}`;
        if (!compactions.has(key)) compactions.set(key, { count: 0, seedTokens: 0 });
        const row = compactions.get(key);
        row.count++;
        const seed = record.window?.[0] !== undefined ? table.get(record.window[0]) : undefined;
        if (seed !== undefined) row.seedTokens += cost(seed);
        // old-dialect rows carry messages verbatim — weigh them as data
        if (record.episode) {
            const a = agent(record.by ?? 0);
            for (const message of record.episode) a.tokens += cost(message.content);
        }
    } else if (record.kind === BIND) {
        if (record.tombstone) tombstones++;
        else binds++;
    } else if (record.kind === SPAWN) {
        agent(record.agent).system = record.system;
    } else if (record.kind === PARK) {
        parks++;
        agent(record.agent).system = record.system;
    } else if (record.kind === FOCUS) {
        // job control — weightless
    }
}

if (records === 0) {
    console.log(`the archive at ${path} is empty (or absent) — nothing to account`);
    process.exit(0);
}

console.log(`archive: ${path} — ${records} record(s)\n`);
console.log('agents (the data plane, by the rod):');
for (const [id, a] of [...agents.entries()].sort((x, y) => x[0] - y[0])) {
    console.log(`  id ${id} (${a.system}): ${a.messages} message(s), ~${a.tokens} tok on the WAL`);
}
console.log(`\ncompactions (the derivations, ${episodes} episode(s)):`);
if (compactions.size === 0) console.log('  none');
for (const [key, row] of compactions) {
    console.log(`  ${key}: ${row.count} compaction(s), ~${row.seedTokens} tok of seeds`);
}
console.log(`\nregistry: ${binds} record(s), ${tombstones} retirement(s)`);
console.log(`power boundary: ${parks} park(s)`);
