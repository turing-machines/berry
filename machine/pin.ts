import { plainText, repair } from './compacting.ts';
import { PERCEPT } from './crossing.ts';
import { messageText } from '../core/memory/index.ts';
import { memoryIndex } from '../core/recall/index.ts';
import { looksSecret } from '../core/secret/index.ts';
import type { PinCtx } from './ctx.ts';

// The pin fold's dials (see pin below): below the threshold a hit is
// noise, not memory (cosine);
// K lines ride, ranked, so a superseding line travels beside the stale
// one it displaced; each line is clipped — a pin is a scent,
// the episode itself is one recall away; within the tie window the
// NEWEST episode outranks — stale memory loses (core/memory.ts near);
// and the search has a deadline — a stalled embedder costs the pin,
// never the turn.
const PIN_THRESHOLD = 0.25;
const PIN_K = 3;
const PIN_LINE_TOKENS = 200;
const PIN_TIE = 0.05;
const PIN_DEADLINE = 1000; // ms
const LATE = Symbol('pin-late');

// The pin note's own signature — all three outcome labels (hit, miss,
// unsearchable). The note itself is ephemeral (never on M), but a
// model may ECHO it as its answer, and then the echo IS on the log.
// Two readers need this mark: the chat plane (an echo is internal
// context spoken aloud, not dialogue — machine/crossing.ts noteOf)
// and pin itself below (an echo inside an episode is machine exhaust,
// not a scent — served back it would close the mimicry cascade the
// user-tagged rider was built to break).
export const PIN_NOTE = /^\s*\[memory( — the \d+ nearest| cannot be (searched|meaning-searched)|: nothing near)/;

// The rider seam's ONE precondition — where a reflex may ride the request
// (CANON §6). A rider rides ONLY on a bare WORLD line: a trailing user
// message that is NOT a tool_result delivery — a tool boundary carries no
// new question, and an ephemeral message may never part a tool_use from its
// result. Every reflex shares this test (sentry, pin below). Returns
// the line to read, or null when nothing may ride this boundary.
export function worldLine(agent: any) {
    const last = agent.m.read().at(-1);
    if (last?.role !== 'user') return null;
    if (Array.isArray(last.content) && last.content.some((block: any) => block.type === 'tool_result')) return null;
    return last;
}

// The trailing PERCEPT delivery's text — the sentry's second estate.
// The world writes into a context two ways (machine/mail.ts): a bare
// line, or a sealed percept pair; the pair's tool_result is outside
// bytes exactly as the bare line is — a resident's relay is the
// injection surface the trust axis names (machine/crossing.ts) — so
// the dangerous boundary forms at both. Door results the model itself
// fetched are its own deliberate act and stay outside this reader.
export function perceptLine(agent: any) {
    const messages = agent.m.read();
    const texts: string[] = [];
    // One mail batch lands as consecutive pairs (machine/mail.ts) — the
    // whole trailing run is this boundary's arrival, so every pair in it
    // is read, not only the last.
    for (let i = messages.length - 1; i > 0; i -= 2) {
        const result = messages[i];
        const call = messages[i - 1];
        if (result?.role !== 'user' || !Array.isArray(result.content)) break;
        if (call?.role !== 'assistant' || !Array.isArray(call.content)) break;
        const percepts = new Set(
            call.content.filter((block: any) => block.type === 'tool_use' && block.name === PERCEPT).map((block: any) => block.id),
        );
        if (percepts.size === 0) break;
        const text = result.content
            .filter((block: any) => block.type === 'tool_result' && percepts.has(block.tool_use_id) && typeof block.content === 'string')
            .map((block: any) => block.content)
            .join('\n');
        if (text !== '') texts.unshift(text);
    }
    return texts.length === 0 ? null : texts.join('\n');
}

// The secret sentry — the pin's sibling reflex, same transport (an
// ephemeral rider on the REQUEST, CANON §6 — never on M), different
// question: does the INCOMING line smell like a credential
// (core/secret looksSecret)? INIT already pleads "never repeat a
// secret", but INIT advice compacts away and pleading is not a mechanism
// (§7). The sentry fires exactly at the dangerous boundary, every
// time, regardless of what has compacted — and the boundary is
// INCOMING OUTSIDE BYTES whatever container they rode: a bare world
// line, or a percept delivery (perceptLine above; the rider lands
// after the pair, machine/burst.ts). The machine adjudicates the
// scent, the model phrases the reply. The line itself is already on
// the trajectory — that loss is the world's act and it is not
// falsified (§6: one author of M; no redaction) — the sentry's job is
// to stop the model from MULTIPLYING it: no echo, no record, no call
// with the value inline.
export function sentry(ctx: Pick<PinCtx, 'on'>, agent: any) {
    const last = worldLine(agent);
    const text = last !== null ? plainText(last) : (perceptLine(agent) ?? '');
    if (text === '' || !looksSecret(text)) return null;
    ctx.on('sentry', { agent: agent.id });
    return (
        '[the incoming line looks like it carries a credential. It is already journaled — that cannot be undone — ' +
        'but do not multiply it: never repeat or quote the value, never record it, never paste it into a call. ' +
        'Refer to it as "the key you sent" and tell the user to provision it on the keyring instead; ' +
        'lookup("/machine") shows the provisioned names and the exact provisioning recipe. ' +
        'Once the name appears there, tools read it from the env as $NAME.]'
    );
}

// The crossing note — the compaction seam's third reflex, same transport
// as its siblings (an ephemeral USER-tagged rider on the request, CANON
// §6 — never on M). What it carries is the machine's own line about the
// last crossing: exact values the prior notes held that the new notes
// dropped, or a projection that returned empty twice. The machine
// speaks in the machine's register, at the boundary where it can be
// acted on; the seed stays the model's words alone (§6: machine prose
// in the model's role breeds mimicry). The swap QUEUES notes
// (machine/compacting.ts) — bounded, park-crossing — and the first bare
// world line rides the whole queue: nothing pending is lost to a second
// compaction or to power-off, and a fold past the queue's bound is
// itself said (§5).
export function crossingNote(ctx: Pick<PinCtx, 'on'>, agent: any) {
    const crossing = agent.crossing;
    if (crossing === null || crossing === undefined) return null;
    if (worldLine(agent) === null) return null; // the rider seam's one precondition — the notes wait for a bare world line
    agent.crossing = null;
    const lines = crossing.notes.map((note: any) => {
        ctx.on('crossing', { agent: agent.id, episode: note.episode, kind: note.kind, ...(note.lost ? { lost: note.lost } : {}) });
        return note.kind === 'empty'
            ? `[episode ${note.episode} condensed to memory without notes — its projection returned empty twice; ` +
                  'the whole of it stays readable there, recall reaches it]'
            : note.kind === 'cut'
              ? `[the notes above condensed episode ${note.episode} but were CUT by the burst budget — they end ` +
                    'mid-line; the whole episode stays readable in memory, recall reaches it]'
              : `[the notes above condensed episode ${note.episode}; exact values the prior notes carried that these ` +
                    `dropped: ${note.lost.join(', ')}${note.more ? ', …' : ''} — recall reaches them]`;
    });
    if (crossing.dropped > 0) {
        lines.push(
            `[${crossing.dropped} earlier crossing note(s) folded past the queue's bound — ` +
                'every episode they named is committed whole; recall reaches them]',
        );
    }
    return lines.length > 0 ? lines.join('\n\n') : null;
}

// The pin fold (floor 2's reflex arc): the incoming line itself
// queries memory before the burst, and the RESULT rides the request
// as the model's own note — ephemeral, never on M (CANON §6; the
// projection instruction is the precedent). recall stays the
// model's deliberate act for what the pin missed; the pin removes
// the dependence on the model REMEMBERING to ask.
//
// ALL THREE outcomes speak — hit, miss, unsearchable (CANON §7).
// The miss is the load-bearing one: a search that finds nothing and
// says nothing leaves a vacuum, and priors fill vacuums with
// confident confabulation. The machine adjudicates what its past holds; the model
// phrases. Answers world input only: a tool_result boundary carries
// no new question, and an ephemeral message may never part a
// tool_use from its result. With nothing compacted there is no hidden
// past to be wrong about — the context above IS the whole of it,
// and the pin stays silent.
export async function pin(ctx: PinCtx, agent: any) {
    const embedder = ctx.embedder;
    if (embedder === null) return null; // an embedderless machine pins nothing — configuration, not fault
    if (ctx.memory.count === 0) return null;
    const last = worldLine(agent);
    if (last === null) return null;
    const query = messageText(last);
    if (query === '') return null;
    // ONE search in flight: a
    // stalled embedder never stacks searches — this turn goes
    // un-pinned, the flight settles in the background.
    if (agent.pinFlight !== null) return null;
    const flight = (async () => ctx.memory.near(await embedder.embed(query, { role: 'query' }), PIN_K * 2, PIN_TIE))();
    agent.pinFlight = flight.catch(() => []).then(() => {
        agent.pinFlight = null;
    });
    let timer;
    let hits: any;
    try {
        const raced = await Promise.race([
            flight,
            new Promise(resolve => {
                timer = setTimeout(() => resolve(LATE), PIN_DEADLINE);
            }),
        ]);
        if (raced === LATE) {
            // A miss beats a wait: the deadline costs the pin, never
            // the turn — the flight finishes off the clock.
            ctx.on('pin-late', { agent: agent.id });
            return null;
        }
        hits = raced;
    } catch {
        ctx.on('embed-down', { agent: agent.id, op: 'pin' });
        return (
            '[memory cannot be searched right now — the embedder is unreachable; ' +
            'recall will fail the same way until it returns]'
        );
    } finally {
        clearTimeout(timer);
    }
    // The query embedded — the embedder is provably back: pay any
    // standing addressing debt in the background (machine/compacting.ts
    // repair; a no-op when nothing is owed).
    void repair(ctx);
    const near = hits.filter((hit: any) => hit.score >= PIN_THRESHOLD);
    if (near.length === 0) {
        ctx.on('pin-miss', { agent: agent.id, score: hits[0]?.score ?? 0 });
        // The knowledge boundary, stated as physics at the moment it
        // matters — and WITH the table of contents: "nothing near this"
        // plus "here is what memory
        // does hold" makes the miss actionable instead of final.
        // A miss over unaddressed episodes is NOT a miss and may not
        // read as one (§7 — silence that reads as coverage): what the
        // search could not reach is named, never folded into "nothing
        // near".
        const dark = ctx.memory.list().reduce((total: any, entry: any) => total + entry.unaddressed, 0);
        if (hits.length === 0 && dark > 0) {
            return (
                `[memory cannot be meaning-searched yet: its ${ctx.memory.count} compacted episode(s) committed ` +
                `while the embedder was down and carry no addresses — the machine is re-addressing them now; ` +
                `they are listed below and stay readable, but recall by meaning reaches them only after the repair]\n` +
                memoryIndex(ctx.memory)
            );
        }
        return (
            `[memory: nothing near this line in ${ctx.memory.count} compacted episode(s)` +
            (dark > 0 ? ` (${dark} message(s) in them are unaddressed and were NOT searched — see the index)` : '') +
            ` — what is neither above, nor in memory, nor in the registry (lookup "/registry") ` +
            `is not recorded; a sharper recall query may still reach what this phrasing missed]\n` +
            memoryIndex(ctx.memory)
        );
    }
    // K distinct lines, deduplicated by text (the scenario repeats
    // itself — identical lines are one scent), presented NEWEST
    // FIRST: the reader sees time in the order.
    const lines = [];
    const seen = new Set();
    for (const hit of near) {
        const episode = ctx.memory.read(hit.n);
        const text = plainText(episode[(hit.message ?? 1) - 1] ?? episode[0]);
        if (PIN_NOTE.test(text)) continue; // an echoed pin note is exhaust, not a scent — never served back
        const norm = text.replace(/\s+/g, ' ').trim();
        if (norm === '' || seen.has(norm)) continue;
        seen.add(norm);
        lines.push({ n: hit.n, score: hit.score, body: ctx.meter.clip(text, PIN_LINE_TOKENS) ?? text });
        if (lines.length >= PIN_K) break;
    }
    if (lines.length === 0) return null;
    lines.sort((a, b) => b.n - a.n);
    for (const line of lines) ctx.on('pin', { agent: agent.id, n: line.n, score: line.score });
    // The label is FLAT on purpose — one line of provenance, no
    // epistemics: a sermon here leaks into the model's own genre;
    // the supersession rule fits in three words.
    return (
        `[memory — the ${lines.length} nearest compacted line(s) of ${ctx.memory.count} episode(s), ` +
        `newest first; newer supersedes older; recall reaches whole episodes:]` +
        lines.map(line => `\n— episode ${line.n} (sim ${line.score.toFixed(2)}): ${line.body}`).join('')
    );
}
