import { randomBytes } from 'node:crypto';
import { readRecords, appendRecord } from './little-log.ts';
import { fold, due, period } from '../core/schedule/index.ts';
import { systemClock } from '../adapters/clock-system/index.ts';

// The scheduler — standing intents over the session door. Its truth is
// its own little append-only log (intents are the OPERATOR's records,
// not the machine's: they never touch the machine's journal — the
// store handle stays behind the door); its state is a fold; its timer
// owns nothing but the asking. A fired intent is session.send(text) —
// to the machine it is a world line like any other.
export function openScheduler({
    session,
    file,
    log,
    fire,
    quota = 8,
    floor = '30m',
    clock = systemClock,
}: { session?: any; file?: any; log?: any; fire?: any; quota?: number; floor?: string; clock?: any }) {
    let standing = new Map();
    let timer: any = null;
    // fire is injectable so a model-authored intent can wake its
    // ADDRESSEE agent (intent.to, defaulting to its author intent.by),
    // not the foreground; the default keeps the operator's form
    const deliver = fire ?? ((intent: any) => session.send(intent.text));

    const append = (record: any) => appendRecord(file, record);

    return {
        async open() {
            standing = fold(await readRecords(file));
            timer = setInterval(() => this.tick(clock.now()), 30_000);
            timer.unref();
            return this;
        },

        // The pure ask, on the timer's behalf — exposed so tests own time.
        async tick(now: any) {
            for (const intent of due(standing, now)) {
                // Deliver first, record after. A fire may DECLINE (return
                // false): the addressee's mailbox still holds the previous
                // wake of this same intent — or a spawn intent's previous
                // run still lives — the cron canon: coalesce, never stack
                // (observed live: a 7-deep backlog of identical ticks,
                // each answered with a spawn). A declined or thrown fire
                // leaves the intent due; the next tick asks again, and the
                // wake lands the moment the way is clear. A spawn fire
                // answers with the BORN agent's number — journaled on the
                // fired record so the no-overlap check survives a restart.
                let sent: any = true;
                try {
                    sent = await deliver(intent, now);
                } catch {
                    sent = false; // a closed session outlives no intent — retried, then refolded at the next open()
                }
                if (sent === false || sent === null) {
                    if (intent.held !== true) log?.emit('info', 'intent-held', { id: intent.id, by: intent.by ?? null });
                    intent.held = true;
                    continue;
                }
                intent.held = false;
                intent.fired = Math.floor(now / 60_000) * 60_000;
                const bore = intent.spawn !== undefined && typeof sent === 'number';
                if (bore) intent.child = sent;
                await append({ kind: 'fired', id: intent.id, at: intent.fired, ...(bore ? { agent: sent } : {}) });
                log?.emit('info', 'intent-fired', { id: intent.id, by: intent.by ?? null });
                // A one-shot burns out on firing: due() would never fire it
                // again, but a dead intent left standing holds quota forever
                // (observed live: one expired `at` clogged a slot for a whole
                // session, and no door could free it).
                if (intent.at !== undefined) {
                    await append({ kind: 'retired', id: intent.id });
                    standing.delete(intent.id);
                }
            }
        },

        async add({ text, every, at, by, to, spawn }: any) {
            if (typeof text !== 'string' || text.length === 0) throw new Error('schedule: text is required');
            if (every !== undefined && period(every) === null) throw new Error("schedule: every must be like '30m', '2h', '1d'");
            if (every === undefined && at === undefined) throw new Error('schedule: give every or at');
            // The quota is a WALL (CANON §11 test 1): model-authored
            // standing intents are capped in code — a runaway
            // self-scheduling loop is a resource attack, and restraint
            // asked for in a prompt is not restraint.
            if (by !== undefined) {
                const held = [...standing.values()].filter(intent => intent.by !== undefined).length;
                if (held >= quota) return null;
                // the floor: self-wakeups no denser than the dial says
                if (every !== undefined && period(every)! < (period(floor) ?? period('30m')!)) return null;
            }
            const intent = {
                kind: 'intent',
                id: randomBytes(6).toString('hex'),
                text,
                ...(every !== undefined ? { every } : {}),
                ...(at !== undefined ? { at: Date.parse(at) } : {}),
                ...(by !== undefined ? { by } : {}),
                // the addressee (§10 growth: absence reads as the old
                // meaning — the wake lands on its author); spawn names
                // the TYPE a fresh agent is born under per fire instead
                ...(to !== undefined ? { to } : {}),
                ...(spawn !== undefined ? { spawn } : {}),
                born: clock.now(),
            };
            await append(intent);
            standing.set(intent.id, { ...intent, fired: intent.born });
            return intent.id;
        },

        async retire(id: any) {
            if (!standing.has(id)) return false;
            await append({ kind: 'retired', id });
            standing.delete(id);
            return true;
        },

        list() {
            return [...standing.values()].map(({ id, text, every, at, by, to, spawn, fired }) => ({ id, text, every, at, by, to, spawn, fired }));
        },

        close() {
            if (timer !== null) clearInterval(timer);
        },
    };
}
