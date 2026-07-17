import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// THE RESIDENT LAW, grep-enforced (docs/RESIDENT.md §B): types are
// observed, never declared — no resident-kind enum, no `kind ===`
// branch over resident state, anywhere in the machine or its actors.
// What a resident "is" is read off its seams: `wire` (the voice wire's
// dialect — 'lines' | 'framed') and `source` (the standing source —
// 'kit' | 'world'). This test is the law's executable form: a branch
// that sneaks back in fails the build, not a review.
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const walk = (dir: string, out: string[] = []): string[] => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) walk(join(dir, entry.name), out);
        else if (entry.name.endsWith('.ts')) out.push(join(dir, entry.name));
    }
    return out;
};

// The forbidden shapes: a resident-kind literal beside a kind key or
// comparison. Journal record kinds (kind: DAEMON, record.kind) and the
// blob modality's `kind` are different vocabularies and don't match.
const FORBIDDEN = [/\bkind\s*[!=]==?\s*'(service|mcp)'/, /\bkind:\s*'(service|mcp)'\s*,?\s*$/m, /\bkind:\s*held\.kind\b/];

test("no resident-kind branch stands in machine/ or actors/ (RESIDENT §B: types are observed, never declared)", () => {
    const offenders: string[] = [];
    for (const plane of ['machine', 'actors']) {
        for (const file of walk(join(ROOT, plane))) {
            const code = readFileSync(file, 'utf8').replace(/^\s*\/\/.*$/gm, ''); // comments may cite anything
            for (const shape of FORBIDDEN) {
                if (shape.test(code)) offenders.push(`${file.slice(ROOT.length + 1)}: ${String(shape)}`);
            }
        }
    }
    // the ONE lawful survivor: the legacy /residents answer derives its
    // old `kind` spelling FROM the wire (machine.ts residents()) — that
    // line branches on wire, not on kind, so it does not match above
    assert.deepEqual(offenders, [], `resident-kind branches found:\n${offenders.join('\n')}`);
});
