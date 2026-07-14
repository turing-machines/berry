// The door FORM — what one operation of the frozen set IS: its wire
// descriptor (the tool the burst declares) and its handler (the walls,
// the transport, the phrasing). A door is ONE value; the table and the
// dispatch (doors.ts) are DERIVED from the door list, so the set the
// machine describes, the set the wire declares and the set the dispatch
// routes cannot drift apart — this form makes that class
// unrepresentable.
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
