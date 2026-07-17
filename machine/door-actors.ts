import { reply, cure } from './door.ts';
import { saidLifecycle } from './reconcile.ts';
import { knob } from './policy.ts';
import { sealLetter } from './crossing.ts';
import { scopeOf } from './names.ts';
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
        const { name, input, detach } = ask.input ?? {};
        if (typeof name !== 'string' || typeof input !== 'string' || input.length === 0) {
            return answer(
                clipped
                    ? `[spawn failed: the burst was cut before name and input finished${cure(ctx, '; ask again')}]`
                    : `[spawn failed: name and input are both required${cure(ctx, ' — a recorded name and a non-empty first message')}]`,
            );
        }
        if (!ctx.registry.lookup(name)) {
            return answer(`[spawn refused: nothing recorded under "${name}"${cure(ctx, " — record the new agent's prompt first")}]`);
        }
        // The table wall, pre-phrased (the fuse canon: the model adapts
        // to limits it is TOLD) — the wall itself holds in the machine's
        // birth, common to every hand; this door only says it plainly.
        const cap = knob(ctx.policy, 'AGENTS');
        if (cap > 0 && ctx.agents.size >= cap) {
            return answer(
                `[spawn refused: the agent table is full — ${ctx.agents.size} live agents is the machine's AGENTS wall${cure(ctx, '. kill(<id>) an idle sibling first (lookup("/agents") lists who runs), or ask the operator for a bigger table')}]`,
            );
        }
        // Every spawn births into the BACKGROUND (§17 — the cursor
        // half): the foreground is the user's window, focus moves are
        // the world's own acts, and this door offers no focus operand
        // at all — a model stealing the window is unrepresentable.
        // The child is the TOOL shape: the machine returns its first
        // completed turn to its author's mailbox (SIGCHLD, at the
        // wait point) — delivery is the machine's; what the author
        // does with the answer is protocol. detach:true DECLARES a
        // standing life: the declaration is itself a standing reason
        // (machine #standing), so the child parks between wakes and
        // lives until killed — the daemon whose only ears are posts
        // and schedules needs no kit line to survive its first
        // answer. The shape, the author and the declaration are
        // BIRTH facts and journal with the SPAWN (machine #birth) —
        // a child survives power-off as what it is, not as an orphan
        // that forgot whom it owes.
        const detached = detach === true;
        const spawned = ctx.birth(name, input, agent.id, detached);
        ctx.on('spawn', { agent: spawned.id, by: agent.id, system: name, episode: spawned.episode, ...(detached ? { detach: true } : {}) });
        // The demand boundary rides BEFORE the start: the servers the
        // newborn's kit wears stand before its first burst — the spawn
        // analog of power-on (a burst that raced its own resident read
        // an empty wire, and the reaper read an unworn table).
        const moved = await ctx.reconcile(null);
        ctx.start(spawned);
        // THE KIT, said at the birth (§11 test 2: what a child wears is
        // the machine's own measurement — the TOOLS wall reads the same
        // head; the author must not have to take the child's word for
        // its own ears). The tool shape's fate is decided by that head
        // right here: a background child wearing no resident's line
        // holds nothing standing, so once it answers it leaves the
        // table by its own act — said AT THE SPAWN, where the cure is
        // one kit line away, never diagnosed later from a listener
        // that never woke while the world kept speaking.
        const kit = scopeOf(ctx, spawned) ?? [];
        const worn =
            kit.length === 0
                ? 'Its head wears NO kit — the fifteen operations only.'
                : `Its head wears ${kit.length} kit ${kit.length === 1 ? 'entry' : 'entries'}: ${kit.join(', ')}.`;
        const ears = kit.some((entry: any) => typeof entry === 'string' && entry.includes('/'));
        // The media scent (§5, the cure at the act): an input naming
        // what looks like a media file path hands the child BYTES for
        // its tools, never a picture for its EYES — the observed live
        // shape: a photo path posted to an analyst, and four blind
        // estimates before the blob plane was found. Said at the
        // spawn, where the cure is one record away.
        const mediaPath = /\S+\.(jpe?g|png|gif|webp|bmp|heic|mp3|wav|ogg|flac|mp4|mov|webm|avi)\b/i.test(input);
        const sees = mediaPath
            ? ` NOTE: the input names a media file path — a path hands a sibling bytes for its TOOLS, never a picture for its EYES${cure(ctx, '; to make it SEE, record(<name>, file: "/abs/path") first and say that NAME in the input — its lookup(<name>) shows the image')}.`
            : '';
        return answer(
            `[spawned agent ${spawned.id} under "${name}" in the background — the world's focus never moves on a spawn: the foreground is the user's window, theirs alone. ${worn}${saidLifecycle(ctx, moved)}${sees} Its first completed turn will land in your mailbox as its answer, and the OWED answer HOLDS you on the table: END your turn to wait — the answer is your wake${cure(ctx, ' (waiting is parking, never a sleep bought in exec; lookup("fleet-skill") is the whole shape — workers, listeners, media between agents)')}.${
                detached
                    ? ` It is DETACHED: past its answer it parks between wakes and stands until kill(${spawned.id}) ends it — keep the id.`
                    : ears
                      ? ''
                      : " Wearing no resident's line it holds nothing standing, so once it answers — and owes no child of its own — it leaves the table by its own act" +
                        cure(ctx, ' (a child meant to KEEP listening spawns with detach:true, or wears the resident\'s line — a "name/*" kit entry — in its prompt\'s head; a subscription or a schedule of its own would also hold it)') +
                        '.'
            }]`,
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
            return answer(`[kill failed: agent (an integer) is required${cure(ctx, ' — lookup("/agents") lists who runs; your own number exits')}]`);
        }
        if (who === agent.id) {
            if (!ctx.kill(who, agent.id)) {
                return answer('[kill refused: you are the last live agent — a machine keeps one context; only the world closes the machine]');
            }
            // The demand boundary: an exit drops a kit — a resident this
            // kit alone kept standing goes down with it (no note: the
            // answer is the exiting agent's last read).
            await ctx.reconcile(null);
            return answer('[exiting — this life ends at this boundary. The conversation stays in the trajectory and compacted episodes still answer recall; nothing is erased.]');
        }
        if (!ctx.agents.has(who)) {
            return answer(`[kill failed: no agent ${who}${cure(ctx, ' — lookup("/agents") lists who runs')}]`);
        }
        if (who === ctx.fg()) {
            return answer(`[kill refused: agent ${who} holds the world's focus — the foreground is the user's window; only the world closes what it watches.${cure(ctx, ` post(${who}, …) can still reach it.`)}]`);
        }
        ctx.kill(who, agent.id);
        // The demand boundary: the killed agent's kit leaves with it —
        // a resident it alone kept standing goes down here, said in
        // this answer (machine/reconcile.ts).
        const moved = await ctx.reconcile(null);
        return answer(`[killed agent ${who} — it leaves the table and never runs again. Its conversation stays in the trajectory; recall reaches what it lived.${saidLifecycle(ctx, moved)}]`);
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
            return answer(`[post failed: agent (an integer) and text are both required${cure(ctx, ' — lookup("/agents") lists who runs')}]`);
        }
        const target = ctx.agents.get(who);
        if (!target || who === agent.id) {
            return answer(`[post failed: ${who === agent.id ? 'that is your own number' : `no agent ${who}`}${cure(ctx, ' — lookup("/agents") lists who runs')}]`);
        }
        // The depth wall (§11.1): an unbounded mailbox is a sibling
        // compacting its receiver's memory away one letter at a time —
        // past the wall the post is refused in words, never dropped
        // silently after acceptance (§5). 0 disarms.
        const depth = knob(ctx.policy, 'MAILBOX_DEPTH');
        if (depth > 0 && target.mailbox.count >= depth) {
            return answer(`[post refused: agent ${who}'s mailbox holds ${target.mailbox.count} unread letters — the MAILBOX_DEPTH wall${cure(ctx, '; let it catch up')}]`);
        }
        target.mailbox.put(sealLetter({ via: 'post', from: `agent:${agent.id}` }, text));
        ctx.on('post', { from: agent.id, to: who, tokens: ctx.meter.tokens(text) });
        return answer(`[posted to agent ${who} — it reads the line at its next boundary, on its own clock]`);
    },
};
