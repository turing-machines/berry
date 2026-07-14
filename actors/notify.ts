import { systemClock } from '../adapters/clock-system/index.ts';
import { windowCounter, HOUR } from '../core/std/index.ts';

// The notifier — the background machine reaching its OWNER (the
// reference stack's letters canon, its RFC-0076 — the platform's mail,
// cut from the mailer port to the webhook bone): the machine works at
// night, the operator reads at breakfast. World furniture (§11): it
// observes the EXHAUST and nothing else — every telling event already
// reaches the log (planes emit there directly; the composition root
// forwards machine events there before any plane is born), so one tap
// on one pipe is the whole mechanism. Its wall is CODE — a sliding
// hourly quota; past it, one muted notice and silence until the window
// frees (a notification storm is an attack on the operator's
// attention). The reference pushes rate limits above its mail port;
// this machine raises the wall here, deliberately — stronger than the
// reference, because a webhook channel invites storms a mailer never
// carried.
//
// The wire is one POST of JSON to NOTIFY_URL: { text, event, at, ... }
// (both `text` and `content` carry the line — Slack-shaped and
// Discord-shaped webhooks both read it as-is; anything else gets JSON).
// A dead webhook is the world's problem, never the machine's: the
// failure lands on the exhaust and the burst never waits.
const TELL = new Set(['task-done', 'intent-fired', 'seed-loss', 'store-down']);

export function openNotifier({ url, quota = 30, log, clock = systemClock }: { url?: any; quota?: number; log?: any; clock?: any }) {
    const counter = windowCounter(HOUR); // the sliding-hour quota (core/std — the resident flood wall's twin, DAEMON_MAIL)
    let muted = false;

    const say = (event: any, data = {}) => {
        const now = clock.now();
        // The quota counts DELIVERED notices — attention is spent when a
        // line lands; a muted one records nothing and frees the window.
        if (!counter.admit(now, quota)) {
            if (!muted) {
                muted = true;
                void post({ text: `[ratchet: ${quota} notifications this hour — muted until the window frees]`, event: 'muted', at: now });
            }
            return;
        }
        muted = false;
        void post({ text: line(event, data), event, at: now, ...data });
    };

    const post = async (body: any) => {
        try {
            await fetch(url, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ ...body, content: body.text }),
                signal: AbortSignal.timeout(10_000),
            });
        } catch {
            log?.emit('warn', 'notify-down', { event: body.event }); // the exhaust hears it; the machine never does
        }
    };

    return {
        say,

        // The one tap: a log decorator — the telling kinds are forwarded,
        // everything passes through untouched. Wrap the log at the
        // composition root BEFORE any plane is born, and every plane
        // (and, through the root's own forwarding, the machine itself)
        // speaks to the owner without knowing the notifier exists.
        wrap(inner: any) {
            return {
                emit: (level: any, event: any, data: any) => {
                    inner.emit(level, event, data);
                    if (TELL.has(event)) say(event, data);
                },
            };
        },
    };
}

// One readable line per event — what lands in the owner's channel.
function line(event: any, d: any) {
    if (event === 'task-done') return `task done: ${d.id ?? '?'} (agent ${d.agent ?? '?'})`;
    if (event === 'intent-fired') return `intent fired: ${d.id ?? '?'}${d.by ? ` (agent ${d.by}'s own)` : ''}`;
    if (event === 'seed-loss') return `seed loss detected at episode ${d.episode ?? '?'} — values moved to recall`;
    if (event === 'store-down') return 'the archive did not take a write — look at the deployment';
    return event;
}
