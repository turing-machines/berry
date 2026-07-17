import { reply, cure } from './door.ts';
import { knob } from './policy.ts';
import { sealLetter } from './crossing.ts';
import { subscribeTool, publishTool } from '../core/board/index.ts';
import { SUBSCRIBE, UNSUBSCRIBE } from '../core/store/index.ts';
import type { Door } from './door.ts';
import type { DoorCtx } from './ctx.ts';

// The board doors (pipe 2) — the machine owns DELIVERY, the
// model owns protocol (§11). subscribe stands an interest;
// publish reaches every matching sibling as mail. The carrier
// and the matching live in core/board; the walls that are
// policy (the quota) and the wiring (journal, embedder,
// mailboxes) live here.

export const subscribeDoor: Door = {
    tool: subscribeTool,
    async handle(ctx: DoorCtx, agent: any, ask: any) {
        const answer = (text: any) => reply(ask, text);
        const { query, retire } = ask.input ?? {};
        // The retire half, read before the stand path (the door-table
        // convention). The flag is id-valued and given ALONE — the same
        // shape as schedule(retire: id); a subscription's id IS its exact
        // query. retire: true is an old spelling — the wall below
        // teaches the current one instead of silently serving two
        // calling paths under one name.
        if (retire !== undefined) {
            if (retire === true) {
                return answer('[subscribe retire takes the query itself now: subscribe(retire: "<the exact standing query>"), given alone]');
            }
            if (typeof retire !== 'string' || retire.length === 0) {
                return answer('[subscribe retire failed: retire is the exact standing query to remove, as a string, given alone]');
            }
            if (!ctx.board.retire(agent.id, retire)) return answer(`[nothing subscribed under "${retire}" — nothing retired${cure(ctx, '; your standing queries are listed at lookup("/machine")')}]`);
            ctx.journal({ kind: UNSUBSCRIBE, agent: agent.id, query: retire });
            return answer(`[retired the subscription "${retire}"]`);
        }
        if (typeof query !== 'string' || query.length === 0) {
            return answer(`[subscribe failed: query is required${cure(ctx, ' — or retire: "<query>" to remove a standing one')}]`);
        }
        if (ctx.embedder === null) {
            return answer('[subscribe failed: no embedder mounted — the board matches by meaning, and this machine cannot measure it]');
        }
        const held = ctx.board.held(agent.id);
        const quota = knob(ctx.policy, 'BOARD_QUOTA');
        if (held.length >= quota) {
            return answer(`[subscribe refused: ${quota} standing subscriptions is the wall${cure(ctx, ' — retire one first (retire: "<its exact query>")')}]`);
        }
        if (held.some((sub: any) => sub.query === query)) return answer(`[already subscribed to "${query}"]`);
        const embedder = ctx.embedder;
        return embedder
            .embed(query, { role: 'query' })
            .then((vector: any) => {
                ctx.board.stand(agent.id, { query, vector, embedder: embedder.id });
                ctx.journal({ kind: SUBSCRIBE, agent: agent.id, query, address: vector, embedder: embedder.id });
                ctx.on('subscribe', { agent: agent.id, query });
                return answer(`[subscribed — sibling publications matching "${query}" will arrive as mail]`);
            })
            .catch(() => answer(`[subscribe failed: the embedder did not answer${cure(ctx, ' — try again')}]`));
    },
};

export const publishDoor: Door = {
    tool: publishTool,
    async handle(ctx: DoorCtx, agent: any, ask: any) {
        const answer = (text: any) => reply(ask, text);
        const { text } = ask.input ?? {};
        if (typeof text !== 'string' || text.length === 0) {
            return answer('[publish failed: text is required]');
        }
        if (ctx.embedder === null) {
            return answer('[publish failed: no embedder mounted — the board matches by meaning, and this machine cannot measure it]');
        }
        const embedder = ctx.embedder;
        return embedder
            .embed(text)
            .then(async (vector: any) => {
                const matched = await ctx.board.deliveries(vector, {
                    threshold: knob(ctx.policy, 'BOARD_THRESHOLD'),
                    exclude: agent.id,
                    alive: (id: any) => ctx.agents.has(id),
                    // a foreign-space survivor (A1): re-embed once, in today's space
                    embed: async (query: any) => ({ vector: await embedder.embed(query, { role: 'query' }), embedder: embedder.id }),
                });
                for (const { agent: reached, query } of matched) {
                    ctx.agents.get(reached)?.mailbox.put(sealLetter({ via: 'board', from: `agent:${agent.id}`, matched: query }, text));
                }
                ctx.on('publish', { agent: agent.id, reached: matched.length, tokens: ctx.meter.tokens(text) });
                return answer(
                    matched.length === 0
                        ? '[published — no standing subscription matched; nobody was reached]'
                        : `[published — reached ${matched.length} agent(s) as mail]`,
                );
            })
            .catch(() => answer(`[publish failed: the embedder did not answer${cure(ctx, ' — try again')}]`));
    },
};
