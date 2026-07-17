import { ok, err } from '../std/index.ts';
import type { Result } from '../std/index.ts';

// The merge engine of the edit door (the file-editor canon: exact-match
// replace, unique or replace_all) — pure mechanism, so the shell door
// owns only validation and phrasing. Applied in ORDER, each change
// against the result of the previous (the reference engine's
// semantics), with its two guards: an old_string hiding inside an
// earlier new_string would re-edit the edit, and a change that changes
// nothing is a miss, not a merge. All-or-nothing BY SHAPE: any refusal
// returns before anything merged escapes — a half-applied merge is
// unrepresentable in the return value.
//
// Errors are values (CANON §9): { code, detail } names which edit
// missed and why — 'nested' | 'missing' | 'ambiguous' | 'noop', detail
// carrying the edit's index and the batch size, plus the RECOVERY
// facts: a missing old_string carries the body's nearest verbatim
// region (`near`), an ambiguous one the line numbers of its matches
// (`lines`); the caller phrases.
export function applyEdits(
    body: string,
    edits: any[],
): Result<{ merged: string; replaced: number }, { code: string; detail: any }> {
    let merged = body;
    let replaced = 0;
    const landed: any[] = [];
    for (let i = 0; i < edits.length; i++) {
        const { old_string: old, new_string: fresh, replace_all: everywhere } = edits[i];
        if (landed.some(prior => prior.includes(old))) {
            return err({ code: 'nested', detail: { index: i, of: edits.length } });
        }
        const count = merged.split(old).length - 1;
        if (count === 0) {
            return err({ code: 'missing', detail: { index: i, of: edits.length, near: nearestMiss(merged, old) } });
        }
        if (count > 1 && everywhere !== true) {
            return err({ code: 'ambiguous', detail: { index: i, of: edits.length, count, lines: matchLines(merged, old) } });
        }
        const at = merged.indexOf(old);
        const next = everywhere === true ? merged.split(old).join(fresh) : merged.slice(0, at) + fresh + merged.slice(at + old.length);
        if (next === merged) {
            return err({ code: 'noop', detail: { index: i, of: edits.length } });
        }
        merged = next;
        replaced += everywhere === true ? count : 1;
        landed.push(fresh);
    }
    return ok({ merged, replaced });
}

// ── the recovery facts: pure line arithmetic, no rendering ───────────

// One line, whitespace-blind: ends trimmed, inner runs squashed. The
// commonest failure mode is exactly this — the model quotes its own
// code from the CONVERSATION, where the glass re-renders indentation,
// and the exact-match wall (rightly) refuses. The near-miss finder
// answers with where the body actually says that, verbatim.
const squash = (line: string) => line.trim().replace(/[ \t]+/g, ' ');

// The line numbers (1-based) where an old_string's matches START — the
// ambiguity refusal names them so "quote more context" has coordinates.
export function matchLines(body: string, old: string): number[] {
    const lines: number[] = [];
    // advance by the match's length — overlapping repeats must count
    // exactly as the merge counts them (split semantics)
    for (let at = body.indexOf(old); at >= 0; at = body.indexOf(old, at + old.length)) {
        let line = 1;
        for (let i = 0; i < at; i++) if (body.charCodeAt(i) === 10) line++;
        lines.push(line);
    }
    return lines;
}

// The nearest verbatim region for a missed old_string: match the
// body's lines against the quote's lines with whitespace squashed —
// the first and last quoted lines may be PARTIAL (an old_string starts
// and ends mid-line), the middle must agree whole. No candidate falls
// back to the quote's most distinctive line. Returns the ORIGINAL
// body lines (one context line each side) and where they start; null
// when nothing in the body resembles the quote at all.
export function nearestMiss(body: string, old: string): { start: number; lines: string[] } | null {
    const bodyLines = body.split('\n');
    const held = bodyLines.map(squash);
    const quoted = old.split('\n').map(squash);
    const k = quoted.length;
    let found = -1;
    for (let i = 0; i + k <= bodyLines.length && found < 0; i++) {
        const head = quoted[0]!;
        const tail = quoted[k - 1]!;
        const fits =
            k === 1
                ? head !== '' && held[i]!.includes(head)
                : held[i]!.endsWith(head) &&
                  held[i + k - 1]!.startsWith(tail) &&
                  quoted.slice(1, -1).every((line, off) => held[i + 1 + off] === line);
        if (fits) found = i;
    }
    if (found < 0) {
        // the fallback anchor: the longest squashed quote line that
        // still says something — one distinctive line beats nothing
        const anchor = [...quoted].sort((a, b) => b.length - a.length)[0] ?? '';
        if (anchor.length < 8) return null;
        found = held.findIndex(line => line.includes(anchor));
        if (found < 0) return null;
    }
    const from = Math.max(0, found - 1);
    const upto = Math.min(bodyLines.length, found + k + 1);
    return { start: from + 1, lines: bodyLines.slice(from, upto) };
}
