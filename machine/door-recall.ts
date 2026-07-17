import { reply, cure } from './door.ts';
import { repair } from './compacting.ts';
import { recallTool, recallQuery, recallRetract, recallEpisode, recallFrom, recallExact, recallResponse, RECALL_BUDGET, RECALL_FLOOR } from '../core/recall/index.ts';
import { compactThreshold, CONTEXT_WINDOW_DEFAULT } from './policy.ts';
import { cost } from '../core/meter/index.ts';
import { RETRACT } from '../core/store/index.ts';
import type { Door } from './door.ts';
import type { DoorCtx } from './ctx.ts';

// The delivery wall's budget, derived from the standing headroom: a
// recall answer must never, by itself, push the context past the
// compaction threshold — the forced compaction would erase the very
// turn that asked (and the protected tail would begin the next episode
// already over the watermark: thrash). The answering burst's own room
// is deducted; the floor keeps a nearly-full context answerable — it
// compacts on schedule, never from the delivery. RECALL_BUDGET is the
// operator's knob (policy), the core figure its default.
function deliveryBudget(ctx: DoorCtx, agent: any) {
    const window = Number(ctx.policy.CONTEXT_WINDOW ?? CONTEXT_WINDOW_DEFAULT);
    const burst = ctx.model?.budget ?? 0;
    const threshold = Number(ctx.policy.COMPACT_THRESHOLD ?? compactThreshold(window, burst));
    const headroom = threshold - agent.m.size - burst;
    return Math.max(Math.min(Number(ctx.policy.RECALL_BUDGET ?? RECALL_BUDGET), headroom), RECALL_FLOOR);
}

// The recall door — memory's operation: the meaning search, and the
// correction verbs over the episode index. The carrier and the search
// live in core (core/memory, core/recall); the wiring — the embedder,
// the journal, the glass — lives here.
export const recallDoor: Door = {
    tool: recallTool,
    async handle(ctx: DoorCtx, agent: any, ask: any, clipped: boolean) {
        const answer = (text: any) => reply(ask, text);
        // The correction verbs — memory's control-plane tombstone and its
        // inverse (recall.ts recallRetract): retract drops an episode from
        // the meaning search and the index (wrong/poisoned/superseded),
        // restore lifts it. Nothing is erased — find(seq) still resolves a
        // retracted episode, so bindings into it hold; the machine APPENDS a
        // RETRACT cursor (§8/§10), it never rewrites the past. Read before
        // the query path (the subscribe(retire) precedent); the operand is
        // an episode number the model saw in the memory index.
        const { retract, restore } = recallRetract(ask);
        if (retract !== null || restore !== null) {
            const n = restore ?? retract;
            const did = restore !== null ? ctx.memory.unretract(n) : ctx.memory.retract(n);
            if (did) {
                // §10: retraction reaches the DERIVATION CACHES too — a
                // poisoned episode leaves search AND the realisation
                // table in one act, or its seed would keep replaying and
                // adopting at cost zero while the episode itself stands
                // retracted. The rows die here; a restore returns them
                // at the next boot (restore.ts re-stages every
                // unretracted EPISODE row from the journal).
                if (restore === null) {
                    for (const [key, row] of ctx.realisations) if (row.n === n) ctx.realisations.delete(key);
                    for (const [key, row] of ctx.adoptions) if (row.n === n) ctx.adoptions.delete(key);
                }
                // `by` — WHO retracted is a journal fact, stamped at the one
                // moment it is known (§8). Retraction is a shared-plane verb
                // by design (the intended retractor is often a curator, not
                // the agent that lived the episode), so its wall is not
                // ownership but accountability + reversibility: the journal
                // names the hand, restore lifts the act.
                ctx.journal({ kind: RETRACT, n, by: agent.id, ...(restore !== null ? { restore: true } : {}) });
                ctx.on('retract', { agent: agent.id, n, restore: restore !== null });
            }
            return answer(
                restore !== null
                    ? did
                        ? `[episode ${n} restored — it surfaces in recall again]`
                        : `[restore failed: episode ${n} was not retracted${cure(ctx, ' — lookup("/memory") lists what recall reaches')}]`
                    : did
                      ? `[retracted episode ${n} — it no longer surfaces in recall or the index. Nothing is erased: its messages stay on the trajectory and any record pointing into it still resolves; recall(restore: ${n}) lifts this.${cure(ctx, " Destroying the bytes is the operator's shred door.")}]`
                      : `[retract failed: no live episode ${n}${cure(ctx, ' — lookup("/memory") lists what recall can reach (an already-retracted or never-committed number retracts nothing)')}]`,
            );
        }
        // The exact read — an episode by its index number, verbatim. Read
        // before the query path like its sibling verbs; it needs no
        // embedder, so it stays open through an embedder outage — the
        // curator's read (§12): the verbatim past must be addressable
        // exactly, not only by a description that happens to land.
        const exact = recallEpisode(ask);
        if (exact !== null) {
            const bounds = { meter: ctx.meter, budget: deliveryBudget(ctx, agent), from: recallFrom(ask) };
            const result = recallExact(ctx.memory, ask, exact, bounds);
            ctx.on('recall', { agent: agent.id, query: null, episode: exact, hit: null, tokens: cost(ctx.meter, result), budget: bounds.budget });
            return result;
        }
        const query = recallQuery(ask);
        let hit = null;
        let scores = null;
        if (query !== null && ctx.memory.count > 0) {
            // The embedder is a second process; its absence is a bus
            // fault of the memory subsystem, not machine death — the
            // model is told memory cannot be searched right now.
            try {
                if (ctx.embedder === null) throw new Error('embedder: none mounted');
                const vector = await ctx.embedder.embed(query, { role: 'query' });
                hit = ctx.memory.nearest(vector);
                // the same translation, opened per-message: what the
                // delivery wall spends its budget on (islands by meaning)
                if (hit !== null) scores = ctx.memory.scores(hit.n, vector);
                // The query embedded — a proven contact: pay any standing
                // addressing debt in the background (compacting.ts repair).
                void repair(ctx);
            } catch {
                ctx.on('embed-down', { agent: agent.id, op: 'recall' });
                return answer(`[recall failed: the embedder is unreachable — memory cannot be searched right now; the episodes are intact${cure(ctx, ', try again later')}]`);
            }
        }
        // The delivery may carry media riders past the tool_result
        // (core/recall.ts), so the event weighs the whole delivery
        // by the rod's block table — what the context will gain;
        // beside the budget it was held to, the trim is observable.
        const bounds = { meter: ctx.meter, budget: deliveryBudget(ctx, agent), scores };
        const result = recallResponse(ctx.memory, ask, query, hit, clipped, bounds);
        ctx.on('recall', { agent: agent.id, query, hit, tokens: cost(ctx.meter, result), budget: bounds.budget });
        return result;
    },
};
