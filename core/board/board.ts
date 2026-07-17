import { cosine } from '../vector/index.ts';

// The board (pipe 2) — the standing-interests carrier: agent -> the
// subscriptions that agent holds. The machine owns DELIVERY, the model
// owns protocol (CANON §11); this class is the delivery half's
// mechanism — who stands what, and who a publication reaches.
//
// A subscription is { query, vector, embedder }: the query verbatim,
// its address in the embedder's space of ITS day, and that embedder's
// id. Vectors live in one space at a time (A1): a foreign-space
// survivor rides with vector null — readable intent, unmeasurable
// meaning — until the delivery scan re-embeds it in today's space.
//
// Walls that are policy (the quota) or wiring (journaling, mailboxes,
// the embedder itself) stay with the caller: the board holds state and
// matches meaning, nothing else.
export class Board {
    #subs = new Map(); // agent -> [{query, vector, embedder}]

    // The interests an agent holds — the live array, the caller reads it.
    held(agent: any) {
        return this.#subs.get(agent) ?? [];
    }

    // Stand an interest. Duplicates and quotas are the caller's walls.
    stand(agent: any, sub: any) {
        const held = this.#subs.get(agent) ?? [];
        held.push(sub);
        this.#subs.set(agent, held);
    }

    // Retire one interest by its query; false when nothing stood.
    retire(agent: any, query: any) {
        const held = this.#subs.get(agent) ?? [];
        const kept = held.filter((sub: any) => sub.query !== query);
        if (kept.length === held.length) return false;
        this.#subs.set(agent, kept);
        return true;
    }

    // Standing interests die with the life that held them.
    drop(agent: any) {
        this.#subs.delete(agent);
    }

    // The delivery scan — the board's one algorithm: a publisher never
    // hears itself (the cycle's first wall), one delivery per receiver
    // whatever matched, a dead agent is skipped, and a foreign-space
    // survivor (vector null) is re-embedded once in today's space via
    // the injected embed — a capability, never a vendor (CANON §9); an
    // embed that fails skips that interest, never the scan. Returns
    // { agent, query } per reached receiver — query names WHICH interest
    // matched, the provenance the delivery speaks.
    async deliveries(vector: any, { threshold, exclude, alive, embed }: any) {
        const reached = [];
        for (const [agent, subs] of this.#subs) {
            if (agent === exclude) continue;
            if (!alive(agent)) continue;
            for (const sub of subs) {
                if (sub.vector === null) {
                    try {
                        const fresh = await embed(sub.query);
                        sub.vector = fresh.vector;
                        sub.embedder = fresh.embedder;
                    } catch {
                        continue;
                    }
                }
                if (cosine(vector, sub.vector) >= threshold) {
                    reached.push({ agent, query: sub.query });
                    break;
                }
            }
        }
        return reached;
    }
}

// The board — pipe 2 of the agent table (the blackboard
// canon), MECHANISM ONLY (CANON §11): the
// machine owns delivery — standing interests matched by meaning, a
// publication arriving as mail to whoever subscribed — and the
// PROTOCOLS on top (who announces what, how teams divide work) are the
// model's own software. Subscriptions are few (a quota wall) and
// survive resurrection; a publisher never hears its own publication.
// The descriptors live beside their carrier; the doors (machine/)
// hold the walls and the phrasing.
export const subscribeTool = Object.freeze({
    name: 'subscribe',
    description:
        'Stand a semantic interest on the board: lines PUBLISHED by sibling agents that ' +
        'match your query by meaning arrive in your mailbox as mail. Subscriptions are ' +
        'few — retire what no longer serves (retire: "<the exact query>", given alone).',
    input_schema: {
        type: 'object',
        properties: {
            query: { type: 'string', description: 'the standing interest, as a description of what you want to hear' },
            retire: { type: 'string', description: 'instead of query: the exact standing query to retire — give this alone' },
        },
    },
});

export const publishTool = Object.freeze({
    name: 'publish',
    description:
        'Publish a line onto the board: every sibling agent whose standing subscription ' +
        'matches it by meaning receives it as mail, labeled with your agent number. Delivery ' +
        'is to subscriptions standing NOW — nothing is stored, a future subscriber never ' +
        'sees it; record() is how knowledge persists. You never receive your own ' +
        'publications. The answer says how many were reached — zero is an honest answer, ' +
        'not a failure.',
    input_schema: {
        type: 'object',
        properties: {
            text: { type: 'string', description: 'the line to put on the board' },
        },
        required: ['text'],
    },
});
