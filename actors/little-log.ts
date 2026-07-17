import { appendFile, readFile } from 'node:fs/promises';

// The little log — the operator planes' one medium (the scheduler's
// intents, the task manager's records): a JSONL file BESIDE the
// machine's journal, append-only, folded whole on open. State is a
// fold, never stored; the torn tail forgives, as every log does. One
// home for the medium so two planes cannot drift apart in how they
// read a log — each plane keeps its own fold (core/schedule,
// core/task): the lifecycles differ, the medium does not.
export async function readRecords(file: any): Promise<any[]> {
    let text = '';
    try {
        text = await readFile(file, 'utf8');
    } catch {}
    const records = [];
    for (const line of text.split('\n')) {
        if (!line) continue;
        try {
            records.push(JSON.parse(line));
        } catch {} // the torn tail forgives, as every log does
    }
    return records;
}

export function appendRecord(file: any, record: any): Promise<void> {
    return appendFile(file, JSON.stringify(record) + '\n');
}
