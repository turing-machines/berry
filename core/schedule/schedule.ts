// Schedule — standing intent as
// records: the standing set is a FOLD over an
// append-only log of intents, and due-ness is a PURE function of
// (entries, now) on a deterministic grid — no timer owns any truth,
// the timer only asks. Core knows no clock (CANON §1): `now` is always
// an argument.
//
// The record dialect (the little log's own; fields only GROW — §10):
//   { kind: 'intent', id, text, every?, at?, by?, to?, spawn? }
//                          every: '30m'|'2h'|'1d'; to — the addressee
//                          agent; spawn — the type a fresh agent is
//                          born under per fire (absent: the author)
//   { kind: 'fired', id, at, agent? }            at: epoch ms; agent —
//                          the child a spawn fire bore (the no-overlap
//                          check survives a restart through it)
//   { kind: 'retired', id }
//
// fold(records) -> the standing set with each intent's last firing;
// due(standing, now) -> intents to fire NOW, on a minute grid: an
// `every` intent fires when a full period has passed since its last
// firing (first firing one period after creation is deliberate — a
// standing order is not a burst); an `at` intent fires once, past its
// moment, never again.
const UNITS = { m: 60_000, h: 3_600_000, d: 86_400_000 };

export function period(every: any) {
    const match = /^(\d+)([mhd])$/.exec(every ?? '');
    return match ? Number(match[1]) * (UNITS as any)[match[2]!] : null;
}

export function fold(records: any) {
    const standing = new Map();
    for (const record of records) {
        if (record.kind === 'intent') standing.set(record.id, { ...record, fired: record.born ?? 0 });
        else if (record.kind === 'fired' && standing.has(record.id)) {
            standing.get(record.id).fired = record.at;
            if (record.agent !== undefined) standing.get(record.id).child = record.agent;
        } else if (record.kind === 'retired') standing.delete(record.id);
    }
    return standing;
}

export function due(standing: any, now: any) {
    const minute = Math.floor(now / 60_000) * 60_000; // the grid: a deterministic floor, never a race
    const fire = [];
    for (const intent of standing.values()) {
        if (intent.at !== undefined) {
            if (intent.fired === intent.born && minute >= intent.at) fire.push(intent);
            continue;
        }
        const ms = period(intent.every);
        if (ms !== null && minute - intent.fired >= ms) fire.push(intent);
    }
    return fire;
}

// The schedule door — the model asks the world's clock for an
// interrupt. The clock's whole vocabulary is ONE act: deliver a LINE
// to a CONTEXT, and the operand names which — your own mailbox (the
// default), a SIBLING's (agent: — a deferred post; the wake lands
// where it is meant, never on a relay — the dispatcher
// pathology), or a FRESH context born under
// a recorded type (spawn: — the cron-job shape: a clean life per fire,
// the classical cron running a PROMPT where an OS ran a command; acts
// beyond that — a tool call, a publish — are what the woken or born
// agent DOES, one author of M). Behind a QUOTA WALL in code (CANON
// §11): standing model intents are capped, self-wakeups have a floor
// period, and both refusals are said. The descriptor lives beside its
// carrier; the door (machine/) holds the phrasing.
export const scheduleTool = Object.freeze({
    name: 'schedule',
    description:
        'Schedule a future line, on the world\'s clock. Where it lands is yours to say: ' +
        'omit both operands and it arrives in YOUR mailbox (wearing its intent id and ' +
        'firing time); agent: N delivers it to a SIBLING — a deferred post, waking that ' +
        'agent directly (never schedule yourself as a relay); spawn: "type" births a ' +
        'FRESH background agent under that recorded prompt with the text as its first ' +
        'line — a cron job: clean context per run, its answer arrives as your mail, it ' +
        'exits by itself, and runs never overlap (a fire waits while the previous run ' +
        'lives). Give every ("30m", "2h", "1d") for a standing intent or at (an ISO ' +
        'time) for a one-shot (one-shots may be near-term; they retire themselves on ' +
        'firing). Standing intents are few — give retire (an id, alone) to remove one ' +
        'you authored or one addressed to you; the answer names the id and ' +
        'lookup("/machine") lists yours.',
    input_schema: {
        type: 'object',
        properties: {
            text: { type: 'string', description: 'the line to deliver — a mailbox wake, or the born agent\'s first message' },
            every: { type: 'string', description: "a period: '30m', '2h', '1d' — no denser than 30m" },
            at: { type: 'string', description: 'an ISO datetime for a one-shot' },
            agent: { type: 'integer', description: 'deliver to this sibling\'s mailbox (lookup "/agents") — a deferred post' },
            spawn: { type: 'string', description: 'birth a fresh background agent under this recorded prompt per fire — a cron job; give agent: or spawn:, never both' },
            retire: { type: 'string', description: 'the id of a standing intent to retire (yours, or one addressed to you) — give this alone' },
        },
    },
});
