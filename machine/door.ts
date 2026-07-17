// The door FORM — what one operation of the frozen set IS: its wire
// descriptor (the tool the burst declares) and its handler (the walls,
// the transport, the phrasing). A door is ONE value; the table and the
// dispatch (doors.ts) are DERIVED from the door list, so the set the
// machine describes, the set the wire declares and the set the dispatch
// routes cannot drift apart — this form makes that class
// unrepresentable.
import { knob } from './policy.ts';
import type { DoorCtx } from './ctx.ts';

export interface Door {
    tool: any; // the frozen wire descriptor (core owns these — the contract is data)
    handle: (ctx: DoorCtx, agent: any, ask: any, clipped: boolean) => any; // the dispatch-side act
}

// The one shape of a door's answer — a tool_result addressed to the ask
// that spoke. Handlers alias it locally (`const answer = (text) =>
// reply(ask, text)`) so their prose reads uniformly across doors.
export function reply(ask: any, text: any) {
    return [{ type: 'tool_result', tool_use_id: ask.id, content: text }];
}

// The refusal — one grammar for every walled door: the glass hears the
// event, the asker reads the cause and the cure in one bracket, in one
// act. Handlers alias it per event (`const refuse = refuser(ctx, agent,
// ask, 'bind-refused')`). The event's key keeps each plane's spelling —
// the name doors say `name` (a non-string operand reads as null), the
// executor doors say `label`, verbatim.
export function refuser(ctx: Pick<DoorCtx, 'on'>, agent: any, ask: any, event: string, field: 'name' | 'label' = 'name') {
    return (named: any, text: string) => {
        ctx.on(event, { agent: agent.id, [field]: field === 'name' ? (typeof named === 'string' ? named : null) : named });
        return reply(ask, text);
    };
}

// The cure — the mortal half of a door's word (CANON §16). A door's
// answer splits by source: the CAUSE (the act that happened, the
// machine's own measurement) has no other possible author and rides
// every answer unconditionally; the CURE (a recipe, a redirect, a
// worked spelling — knowledge a stronger model regrows on its own)
// rides while CURES stands. This is the one join for the whole
// machine: every mortal substring in every door answer passes here, so
// `rg 'cure\('` derives the full mortal registry (a restated list
// would drift), CURES=0 is the erosion experiment's dial — and the
// bare machine must stay honest on causes alone (§5). Each call site
// carries the weakness its text compensates; a cure whose weakness no
// deployed model still shows is deleted, never kept dark.
export function cure(ctx: Pick<DoorCtx, 'policy'>, text: string): string {
    return knob(ctx.policy, 'CURES') > 0 ? text : '';
}

// The door probed from INSIDE (§5, the cure at the refusal): an ask
// that names the machine's own public door hostname and could not
// connect did the one thing a door cannot answer — the door publishes
// toward the WORLD, and from the jail its URL reaches nothing.
// Without this note the refused connect reads as "the site is down"
// and the model re-probes or re-stands a healthy service; the
// machine's own knock letter already carries the outside verdict.
// ONE seam for every lane that can probe — exec's command line and a
// resident tool's input (the browser navigating the public URL is the
// observed live shape) — and the gate reads BOTH faces of a failure:
// the nonzero exit, and a connect-failure phrase in the output when a
// compound line or a retry loop swallowed the exit (also observed
// live: three probes of four rode exit 0 and escaped the note).
const PROBE_REFUSED = /Failed to connect to|Could not resolve host|Connection refused|Resolving timed out|timed out after \d+ milliseconds|ERR_CONNECTION_REFUSED|ERR_CONNECTION_TIMED_OUT|ERR_TIMED_OUT|ERR_NAME_NOT_RESOLVED/;
export function doorProbeNote(ctx: Pick<DoorCtx, 'policy' | 'computer'>, spoken: string | null, { exit, out, err, killed }: any): string {
    if (typeof spoken !== 'string' || spoken === '') return '';
    const insides = ((ctx.computer as any)?.ingress ?? [])
        .map((door: any) => {
            try {
                return door.url ? new URL(door.url).host : null;
            } catch {
                return null;
            }
        })
        .filter((host: any): host is string => host !== null);
    if (!insides.some((host: string) => spoken.includes(host))) return '';
    const failed = (exit !== 0 && exit !== undefined) || killed != null || PROBE_REFUSED.test(`${out ?? ''}\n${err ?? ''}`);
    if (!failed) return '';
    return `\n[note: the public door URL answers from the USER'S side only — from inside the jail it reaches nothing, so this probe can never succeed here.${cure(ctx, ' Verify a service at its private bind — http://127.0.0.1:$PORT (the jail port from the stand answer), exec curl and the browser alike — or simply wait: the machine knocks on every bind itself and mails you the verdict with THE LINK')}]`;
}
