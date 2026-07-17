import { reply, cure } from './door.ts';
import { scheduleTool } from '../core/schedule/index.ts';
import type { Door } from './door.ts';
import type { DoorCtx } from './ctx.ts';

// The schedule door — the model asks the world's clock for an
// interrupt (CANON §11: the quota wall lives in the scheduler's
// code, the refusal is said here).
export const scheduleDoor: Door = {
    tool: scheduleTool,
    async handle(ctx: DoorCtx, agent: any, ask: any) {
        const answer = (text: any) => reply(ask, text);
        const { text, every, at, agent: who, spawn, retire } = ask.input ?? {};
        if (ctx.scheduler === null) {
            return answer(`[schedule failed: no scheduler mounted on this machine${cure(ctx, ' — ask the world instead')}]`);
        }
        // The retire half of the door: an agent frees the intents it
        // AUTHORED and the ones ADDRESSED to it — nothing else (a
        // stranger's wake, or the operator's, is not the model's to
        // silence; the addressee may silence its own alarm — attention
        // belongs to the hearer, the ears precedent). Without this half
        // the quota wall would be a one-way gate: a stale intent would
        // hold its slot for the life of the session with no door to
        // free it.
        if (retire !== undefined) {
            const standing = ctx.scheduler.list().find((intent: any) => intent.id === retire);
            if (standing === undefined) {
                return answer(`[schedule retire failed: no standing intent "${retire}"${cure(ctx, ' — lookup("/machine") lists yours by id')}]`);
            }
            if (standing.by !== agent.id && standing.to !== agent.id) {
                return answer(`[schedule retire refused: intent ${retire} is not yours — an agent retires the intents it authored or the ones addressed to it]`);
            }
            return ctx.scheduler
                .retire(retire)
                .then(() => answer(`[retired intent ${retire} — the clock holds nothing under it now]`))
                .catch((e: any) => answer(`[schedule retire failed: ${String(e.message ?? e)}]`));
        }
        if (typeof text !== 'string' || text.length === 0 || (every === undefined && at === undefined)) {
            return answer(`[schedule failed: text and one of every/at are required${cure(ctx, ' — or retire: id to remove a standing intent')}]`);
        }
        // The addressee — the clock's own routing, never a relay (an
        // addressed intent is a deferred post; a wake that lands on its
        // author to be re-posted burns a burst per fire — the
        // dispatcher pathology). Two operands, one each way: agent:
        // delivers to a STANDING context, spawn: births a FRESH one per
        // fire (the cron-job shape — the classical cron runs a fresh
        // process per tick; here the process is an agent and the command
        // a prompt). Validated here, at the door: a typo'd number or an
        // unrecorded type must not stand a wake nobody will ever hear.
        if (who !== undefined && spawn !== undefined) {
            return answer(`[schedule failed: agent and spawn are two addressees — pick exactly one${cure(ctx, ' (agent: wakes a standing sibling, spawn: births a fresh one per fire)')}]`);
        }
        if (who !== undefined && who !== agent.id) {
            if (!Number.isInteger(who)) {
                return answer(`[schedule failed: agent must be an integer${cure(ctx, ' — lookup("/agents") lists who runs')}]`);
            }
            if (!ctx.agents.has(who)) {
                return answer(`[schedule failed: no agent ${who}${cure(ctx, ' — lookup("/agents") lists who runs')}]`);
            }
        }
        if (spawn !== undefined) {
            if (typeof spawn !== 'string' || spawn.length === 0) {
                return answer(`[schedule failed: spawn must name a recorded prompt${cure(ctx, ' — the type each fire births an agent under')}]`);
            }
            if (spawn !== 'init' && !ctx.registry.lookup(spawn)) {
                return answer(`[schedule refused: nothing recorded under "${spawn}"${cure(ctx, " — record the cron job's prompt first, then schedule it")}]`);
            }
        }
        const to = who !== undefined && who !== agent.id ? { to: who } : {};
        return ctx.scheduler
            .add({ text, every, at, by: agent.id, ...to, ...(spawn !== undefined ? { spawn } : {}) })
            .then((id: any) =>
                // A standing intent keeps a background tool-shape agent from
                // auto-exiting — the ADDRESSEE's hold, not the author's (the
                // wake keeps its hearer; a spawn intent holds its author,
                // who hears the runs' answers) — but that fact is READ from
                // the scheduler live at the reaping gate (machine #standing),
                // never cached here: the clock owns "who holds an intent",
                // and a one-shot it self-retires must not leave a stale mark.
                answer(
                    id === null
                        ? `[schedule refused: the standing quota is full or the period is denser than the floor${cure(ctx, ' — retire an intent first (retire: id; lookup("/machine") lists yours). A beat DENSER than the floor is not a schedule — it is an EVENT: give it a VOICE instead (the program prints ONE line at the moment it happens; a service\'s stdout is mail, and a wearer with an ears: trigger wakes on it instantly, free between events — lookup("service-skill"))')}]`
                        : `[scheduled ${id} — ${every !== undefined ? `every ${every}` : `once at ${at}`}; ${
                              spawn !== undefined
                                  ? `each fire births a background "${spawn}" with this text as its first line — its answer lands in your mailbox, it exits by itself, and runs never overlap`
                                  : `the line will arrive in ${'to' in to ? `agent ${who}'s mailbox as a deferred post from you` : 'your mailbox'}`
                          }]`,
                ),
            )
            .catch((e: any) =>
                answer(
                    `[schedule failed: ${String(e.message ?? e)}${
                        // the seconds ask names the real need (§5): a beat
                        // below any schedule floor is an EVENT, and the
                        // observed live shape is the model settling for a
                        // 30-minute poll where a voice line was one print
                        // away — the cure redirects at the exact moment
                        // the wrong shape was chosen
                        typeof every === 'string' && /^\s*\d+\s*s/i.test(every)
                            ? cure(
                                  ctx,
                                  ' — seconds are below any schedule floor: a sub-minute beat is an EVENT, not a schedule. Give it a VOICE (the program prints ONE line at the moment it happens; a service\'s stdout is mail, and a wearer with an ears: trigger wakes on it instantly, free between events — lookup("service-skill"))',
                              )
                            : ''
                    }]`,
                ),
            );
    },
};
