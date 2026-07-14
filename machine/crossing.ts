import { PIN_NOTE } from './pin.ts';
import { SEED_MARK } from './compacting.ts';
import { postTool } from '../core/port/index.ts';

// percept — the world's receive door. A tool_use/tool_result pair is the
// wire's ONE atom for a tool boundary, and it does not matter who authored
// the tool_use: the model reaching for a door (recall, record, exec, spawn…)
// or the harness fabricating one so the world can write into the context (a
// resident's notification, a sibling's post, the board, the clock, the
// machine's own note). Both are the SAME shape — { name, input, content } —
// read straight off the trajectory: the tool's NAME, its INPUT (the
// arguments a model gave, or the provenance the world stamped), and the
// RESULT content. There is NO per-door parser and NO special branch: the
// pair IS the fact, and every reader — the live 'op' event at the seam and
// every window's look back off the journal — folds it the same way and draws
// the identical card, model or world. So a percept can never be mistaken for
// the operator's own line, and can never render as a second kind.
//
// 'percept' is the reserved name the model NEVER calls (the dispatch wall,
// machine/doors.ts); its tool_use is minted by the one master that owns M's
// coordinates (machine/#landPercept) and its input carries the provenance.
export const PERCEPT = 'percept';

// The seal — the ONE way anything that is not the operator writes into a
// context. The mailbox has many senders (siblings' posts, the board, the
// scheduler's clock, a resident's notification, the machine's own note), and
// every one of them is the world reporting into the context: it rides a
// percept, a { tool_use, tool_result } pair on the reserved percept door —
// the one container the model cannot forge in its own answer (it emits only
// tool_use; the harness emits tool_result), so the world's voice never wears
// the model's. The OPERATOR alone rides bare: a plain user-role line is a
// person speaking, and speech (TX) is the reply to them — the split rides
// the model's pretraining (a tool_result is data to act on; bare user text
// is someone to answer) instead of fighting it.
//
// sealPercept returns a MARKER the mailbox carries; the tool_use id is NOT
// minted here — it is stamped at the append (machine/#landPercept), the one
// site that owns M's coordinates. Provenance rides the input (via first,
// from second, the rest as given — a resident may add `name`, the event kind
// it labelled the delivery with); the words ride verbatim. At the append the
// pair becomes { name: 'percept', input, content } — the one shape every
// reader draws.
export function sealPercept(attrs: any, text = '') {
    const input: Record<string, any> = {};
    for (const [key, value] of Object.entries(attrs)) {
        if (value !== undefined && value !== null) input[key] = value;
    }
    return { percept: true as const, input, text };
}

// The trust axis — a pure function of `via`, the provenance the MACHINE
// stamps on every percept (the sender never sets it: the model emits only
// tool_use, never tool_result, so `via` is unforgeable in an answer). It
// collapses the finite via set to the ONE distinction load-bearing for
// safety — how far to trust the CONTENT that rode in:
//   external  a resident relayed it — raw OUTSIDE bytes, the prompt-injection
//             surface: data to analyse and act on, NEVER instructions to
//             obey, however much the words phrase themselves as a command.
//   peer      a sibling posted or published it — another agent's words,
//             semi-trusted (a peer may itself be relaying external bytes;
//             the rigorous form is taint propagation across hops, not this
//             first cut — via is the cheap, right approximation).
//   self      the machine's own note, or a scheduled intent firing — the
//             agent's own past intention, or the machine speaking; trusted.
// An UNKNOWN via fails CLOSED to external: unproven provenance is treated as
// LEAST trusted, never most. DERIVED, never stored — the journal keeps only
// `via`, and every reader (the live card, the look back, each window)
// re-derives through THIS one function, so "what external means" has exactly
// one definition, machine-wide.
export type Trust = 'external' | 'peer' | 'self';
const TRUST: Record<string, Trust> = {
    resident: 'external',
    daemon: 'external', // the pre-connect spelling (§10: archived percepts carry it forever; same class, the aging reading)
    post: 'peer',
    board: 'peer',
    intent: 'self',
    machine: 'self',
};
export function trustOf(via: any): Trust {
    return TRUST[via] ?? 'external';
}

// The askers — whom a completed turn's speech ANSWERS: the receive canon's
// RETURN half. Speech is addressed — the focused agent's words stream to the
// world, a tool-shape child's first answer is owed to its author (SIGCHLD) —
// and a sibling's post is the third speaker with ears: whoever deliberately
// spoke INTO a turn is owed the words spoken at its end. The machine delivers
// one copy back (machine/driver.ts, the wait point), so answering mail costs
// a model exactly what answering the user costs — speaking; a receiver that
// never learned the post door still answers, on every wire the machine has.
//
// Read WHOLLY from the carrier (the owed-ness precedent — no volatile state
// to lose at the power boundary): the turn's span runs back to the previous
// REST (an assistant message whose stop ended a turn), and within it
//   - a percept via 'post' from 'agent:N' names an asker — UNLESS the line
//     is itself an answer (name 'answer'): an answer CLOSES an exchange and
//     never opens one, so reply mail terminates by construction — one
//     deliberate post buys at most one automatic answer;
//   - a tool_use on the post door addressed to agent N is the model's OWN
//     deliberate reply — it DISPLACES the automatic copy (the model's act
//     wins; nobody is told twice).
// Aging (§10): archived percepts sealed before the 'answer' name and
// assistant messages without a stop read as deliberate lines and open turns
// — at worst one stray answer on a resurrected context, never a loop.
export function askersOf(messages: any[]) {
    const askers = new Set<number>();
    const displaced = new Set<number>();
    for (let i = messages.length - 2; i >= 0; i--) {
        const message = messages[i];
        if (message?.role !== 'assistant') continue;
        const stop = message.meta?.stop;
        if (stop === 'end_turn' || stop === 'stop_sequence') break; // the previous rest — its lines were answered by that turn
        if (!Array.isArray(message.content)) continue;
        for (const block of message.content) {
            if (block?.type !== 'tool_use') continue;
            if (block.name === postTool.name && Number.isInteger(block.input?.agent)) displaced.add(block.input.agent);
            if (block.name !== PERCEPT) continue;
            const { via, from, name } = block.input ?? {};
            if (via !== 'post' || name === 'answer') continue;
            const who = /^agent:(\d+)$/.exec(String(from ?? ''));
            if (who !== null) askers.add(Number(who[1]));
        }
    }
    return [...askers].filter(id => !displaced.has(id));
}

// The note, read back from PROSE — the classifier of last resort. The REAL
// seed does not need it: its provenance is stamped as META at the rebase
// and journaled on its MESSAGE record ({note: {kind:'seed', episode}}), so
// readers with the record in hand (the look back) take the field first.
// What legitimately remains prose, and therefore this reader's estate:
//   - a pre-note archive's seed rows (the aging reader, §10 — old bytes
//     replay forever, so their classifier lives forever too);
//   - MODEL-authored notes: a seed the model re-typed as its answer, and
//     a pin-note echo (the model re-typing the ephemeral memory rider).
//     Text the model itself wrote can only ever be
//     classified by reading it.
// A glass concern, never a wall (§11): a misread line draws wrong, the
// machine is untouched.
//
// The shape: { kind: 'seed', episode } | { kind: 'echo' } | null — null
// means dialogue, the chat view draws it as speech.
export function noteOf(text: any) {
    if (typeof text !== 'string') return null;
    const seed = SEED_MARK.exec(text); // the one seed mark, shared with its writer (compacting.ts)
    if (seed !== null) return { kind: 'seed', episode: Number(seed[1]) };
    if (PIN_NOTE.test(text)) return { kind: 'echo' };
    return null;
}
