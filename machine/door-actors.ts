import { reply } from './door.ts';
import { knob } from './policy.ts';
import { sealPercept } from './crossing.ts';
import { spawnTool, killTool } from '../core/agent/index.ts';
import { postTool } from '../core/port/index.ts';
import type { Door } from './door.ts';
import type { DoorCtx } from './ctx.ts';

// The agent-table doors — spawn (a birth), kill (its inverse), post
// (pipe 1: addressed mail). The table itself and the one kill mechanism
// live on the machine; these doors hold the MODEL-side walls (§11: the
// focus pointer is held outside the model) and the phrasing.

// spawn — the actor door: a sibling is born and runs alongside;
// the caller keeps living. Nothing retires and nothing is
// projected — the new agent's seed is the input riding in this
// very call (for the spawned agent the caller IS world, hence
// the 'user' tag on its first message). The machine moves the
// focus to the newborn — the one focus move that is the
// machine's own act; every other move is the window's.
export const spawnDoor: Door = {
    tool: spawnTool,
    async handle(ctx: DoorCtx, agent: any, ask: any, clipped: boolean) {
        const answer = (text: any) => reply(ask, text);
        const { name, input, focus } = ask.input ?? {};
        if (typeof name !== 'string' || typeof input !== 'string' || input.length === 0) {
            return answer(
                clipped
                    ? '[spawn failed: the burst was cut before name and input finished; ask again]'
                    : '[spawn failed: name and input are both required — a recorded name and a non-empty first message]',
            );
        }
        if (!ctx.registry.lookup(name)) {
            return answer(`[spawn refused: nothing recorded under "${name}" — record the new agent's prompt first]`);
        }
        // The table wall, pre-phrased (the fuse canon: the model adapts
        // to limits it is TOLD) — the wall itself holds in the machine's
        // birth, common to every hand; this door only says it plainly.
        const cap = knob(ctx.policy, 'AGENTS');
        if (cap > 0 && ctx.agents.size >= cap) {
            return answer(
                `[spawn refused: the agent table is full — ${ctx.agents.size} live agents is the machine's AGENTS wall. kill(<id>) an idle sibling first (lookup("/agents") lists who runs), or ask the operator for a bigger table]`,
            );
        }
        // The two OS shapes of a sibling (the shell chapter):
        // interactive takes the terminal — focus moves, the newborn
        // answers the world; background (focus: false) is the TOOL
        // shape — the world stays here, and the machine itself
        // returns the child's first answer to its author's mailbox
        // (SIGCHLD, at the wait point). Delivery is the machine's;
        // what the author does with the answer is protocol. The shape
        // and the author are BIRTH facts and journal with the SPAWN
        // (machine #birth) — a tool-shape child survives power-off as
        // what it is, not as an orphan that forgot whom it owes.
        const background = focus === false;
        const spawned = ctx.birth(name, input, agent.id, background);
        ctx.on('spawn', { agent: spawned.id, by: agent.id, system: name, episode: spawned.episode });
        if (!background) ctx.focus(spawned.id); // focus first, then start: the newborn's first burst is foreground
        ctx.start(spawned);
        return answer(
            background
                ? `[spawned agent ${spawned.id} under "${name}" in the background — the world's focus stays here. Its first completed turn will land in your mailbox as its answer.]`
                : `[spawned agent ${spawned.id} under "${name}" — it runs alongside this conversation, and the world's focus moved to it. You keep living: finish your turn; the world returns when it refocuses you.]`,
        );
    },
};

// kill — spawn's inverse at the same table. Self is exit; a
// sibling ends — except the FOCUSED one: the foreground is the
// world's window, and the model may not close what the user is
// watching (§11 test 3 — the focus pointer is held outside the
// model; the world's own kill has no such wall). The last-agent
// wall lives in the machine's kill itself, common to every hand.
export const killDoor: Door = {
    tool: killTool,
    async handle(ctx: DoorCtx, agent: any, ask: any) {
        const answer = (text: any) => reply(ask, text);
        const who = ask.input?.agent;
        if (!Number.isInteger(who)) {
            return answer('[kill failed: agent (an integer) is required — lookup("/agents") lists who runs; your own number exits]');
        }
        if (who === agent.id) {
            if (!ctx.kill(who, agent.id)) {
                return answer('[kill refused: you are the last live agent — a machine keeps one context; only the world closes the machine]');
            }
            return answer('[exiting — this life ends at this boundary. The conversation stays in the trajectory and compacted episodes still answer recall; nothing is erased.]');
        }
        if (!ctx.agents.has(who)) {
            return answer(`[kill failed: no agent ${who} — lookup("/agents") lists who runs]`);
        }
        if (who === ctx.fg()) {
            return answer(`[kill refused: agent ${who} holds the world's focus — the foreground is the user's window; only the world closes what it watches. post(${who}, …) can still reach it.]`);
        }
        ctx.kill(who, agent.id);
        return answer(`[killed agent ${who} — it leaves the table and never runs again. Its conversation stays in the trajectory; recall reaches what it lived.]`);
    },
};

// The post door — pipe 1 of the agent table: an addressed line into a
// SIBLING's mailbox, delivered on the receiver's own clock like
// any world line, provenance carried in the text (machine-
// authored, user-tagged — the transport canon). A letter to
// nobody is a dead letter, said, never an exception.
export const postDoor: Door = {
    tool: postTool,
    async handle(ctx: DoorCtx, agent: any, ask: any) {
        const answer = (text: any) => reply(ask, text);
        const { agent: who, text } = ask.input ?? {};
        if (!Number.isInteger(who) || typeof text !== 'string' || text.length === 0) {
            return answer('[post failed: agent (an integer) and text are both required — lookup("/agents") lists who runs]');
        }
        const target = ctx.agents.get(who);
        if (!target || who === agent.id) {
            return answer(`[post failed: ${who === agent.id ? 'that is your own number' : `no agent ${who}`} — lookup("/agents") lists who runs]`);
        }
        // The depth wall (§11.1): an unbounded mailbox is a sibling
        // compacting its receiver's memory away one letter at a time —
        // past the wall the post is refused in words, never dropped
        // silently after acceptance (§5). 0 disarms.
        const depth = knob(ctx.policy, 'MAILBOX_DEPTH');
        if (depth > 0 && target.mailbox.count >= depth) {
            return answer(`[post refused: agent ${who}'s mailbox holds ${target.mailbox.count} unread letters — the MAILBOX_DEPTH wall; let it catch up]`);
        }
        target.mailbox.put(sealPercept({ via: 'post', from: `agent:${agent.id}` }, text));
        ctx.on('post', { from: agent.id, to: who, tokens: ctx.meter.tokens(text) });
        return answer(`[posted to agent ${who} — it reads the line at its next boundary, on its own clock]`);
    },
};
