// The report: every run in eval/results/, aggregated. One row per
// (model, condition, threshold, prompt) — survival averaged across
// runs, so a sampled model's noise shows as a mean over repeats, not a
// single draw.
//
// usage: node eval/report.ts [--dry]   (--dry includes DRY runs, hidden by default)
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const resultsDir = join(dirname(fileURLToPath(import.meta.url)), 'results');
const includeDry = process.argv.includes('--dry');

const summaries = [];
let files: any[] = [];
try {
    files = readdirSync(resultsDir).filter(f => f.endsWith('.jsonl'));
} catch {}
for (const file of files) {
    for (const line of readFileSync(join(resultsDir, file), 'utf8').split('\n')) {
        if (!line) continue;
        let record;
        try {
            record = JSON.parse(line);
        } catch {
            continue; // a torn tail — the log recovery canon
        }
        if (record.kind === 'summary' && (includeDry || !record.dry)) summaries.push(record);
    }
}
if (summaries.length === 0) {
    console.log(`no ${includeDry ? '' : 'live '}runs in ${resultsDir} — run \`npm run eval\` first${includeDry ? '' : ' (or --dry to include DRY runs)'}`);
    process.exit(0);
}

const groups = new Map();
for (const s of summaries) {
    // corpus landed with v2, budget with the 1:1-parameters fix, the
    // prompt identities with CANON §4 — older records predate the
    // ledger ('compact/0': unversioned iterations, not comparable rows)
    const key = [s.model, s.corpus ?? '1', s.condition, s.threshold, s.budget ?? 700, s.projection ?? 'compact/0', s.hint ? 'hint' : 'bare'].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
}

console.log('model                          corpus  condition  thresh  budget  proj     prompt  runs  survival  compactions  recalls  ~tok in');
const order = ['none', 'truncate', 'summary', 'full', 'machine'];
const rows = [...groups.entries()].sort(([a], [b]) => {
    const [am, ak, ac] = a.split('|');
    const [bm, bk, bc] = b.split('|');
    if (am !== bm) return am.localeCompare(bm);
    if (ak !== bk) return ak.localeCompare(bk);
    return order.indexOf(ac) - order.indexOf(bc);
});
for (const [key, runs] of rows) {
    const [model, corpus, condition, threshold, budget, projection, prompt] = key.split('|');
    const mean = (field: any) => runs.reduce((t: any, r: any) => t + r[field], 0) / runs.length;
    console.log(
        [
            model.padEnd(30),
            `v${corpus}`.padEnd(7),
            condition.padEnd(10),
            String(threshold).padEnd(7),
            String(budget).padEnd(7),
            projection.padEnd(8),
            prompt.padEnd(7),
            String(runs.length).padEnd(5),
            `${mean('survived').toFixed(1)}/${runs[0].of}`.padEnd(9),
            mean('compactions').toFixed(1).padEnd(6),
            mean('recalls').toFixed(1).padEnd(8),
            String(Math.round(mean('tokensIn'))),
        ].join(' '),
    );
}
