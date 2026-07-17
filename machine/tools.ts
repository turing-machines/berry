import { reply, refuser, cure, doorProbeNote } from './door.ts';
import { knob } from './policy.ts';
import { nameProfile, scopeOf, danglingText } from './names.ts';
import { TOOLS } from './doors.ts';
import { LETTER } from './crossing.ts';
import { execDoor } from './door-computer.ts';
import { isCode, afterHead } from '../core/registry/index.ts';
import { conform, coerce } from '../core/schema/index.ts';
import { callAnswer, CALL_OUTPUT } from '../core/computer/index.ts';
import { WIRE_NAME_MAX, wireName, frontmatter, declaresTool, renderBody, bodyDescriptor, bridgeDescriptor } from '../core/tools/index.ts';
import type { DoorCtx } from './ctx.ts';

// The T register's EDITABLE HALF — the machine's organ over the tool
// dialect (core/tools: the pure vocabulary — the toolness reader, the
// wire spelling, the render, the descriptors, the ghosts). This file is
// the mechanics the dialect cannot be: the assembly the burst boundary
// reads, the width wall at the record act, the dispatch branch. The
// decoder is never edited; the RECORDS it reads are. The machine's own
// register pattern, lived three times:
//
//   register   crystal (unrecordable)            table on the tape (records)
//   M          the append discipline             compact — the condensation policy
//   S          resolve-by-name at every boundary init / any recorded prompt
//   T          the door set (the decoder)        every record whose head declares a tool
//
// TOOLNESS IS CONTENT — dispatch-by-content for T: exactly as "#!"
// makes a body code and no one keeps a list of which records are
// programs, a frontmatter head declaring an inputSchema makes a record
// a TOOL, and no list is kept of which records are tools. The registry
// IS the table (the same truth bin/ lives: every #! record rides the
// PATH with no manifest naming it). The record act IS the journaled
// consent (a model deliberately writes the head), and the record door
// IS the place of refusal (a reserved name, a breached width refuse in
// words at the write). The list is derived, so there is nothing to
// erase; the teaching is the boot skill "tool-skill" (a boot-volume
// record, boot/tool-skill.md), its
// own record, exactly as the resident dialect teaches through
// "mcp-server-skill".
//
// A standing RESIDENT's tools ride the wire whole while it stands —
// connect(name) is their journaled consent and the connect door their
// place of refusal; a resident that is down contributes nothing (its
// past calls ghost as usual). "server/tool" spells "server__tool" on
// the wire ('/' is wire-illegal, and '__' can never collide with a
// record — NAME_RULE forbids underscores).
//
// Schemas live WITH the body, in ONE head: a tool is a frontmatter head
// (--- lines — description, inputSchema in YAML) over a body, and the
// body's kind is read below the head (#! runs, text returns). "Only
// logged text executes" survives as PURE DERIVATION, not byte identity:
// every exec point (a call, a resident's transport, the bin/ mount)
// runs the body BELOW the head — a deterministic read of the recorded
// bytes (core/registry afterHead; no kernel launches a "---" first
// line) — and the wire lane renders the call's CONFORMED input into the
// {{key}} placeholders the schema DECLARES (core/tools renderBody)
// before the body returns or runs. What ran is always computable from
// two logged things: the recorded bytes and the journaled tool_use
// input — the same law that lets edit re-derive a merged body instead
// of storing one.
//
// THE GHOSTS — the discipline without which removal is a machine fault:
// the wire demands every tool_use in M name a declared tool. So a name
// that LEFT the wire (its record retired or re-recorded head-less, its
// resident stopped), while its past calls still live in some window,
// stays declared as a GHOST — calls answer refusals — and falls away
// with those messages at compaction (core/tools ghostTools).

// The reserved wire names — the crystal half, read lazily off the door
// table plus the receive channel's name (letter is not a tool, but a
// kit wearing its name would blur the one vocabulary every window draws
// crossings by), never restated (a restated copy of the operation set
// would drift behind the table it describes).
// Lazy BY NECESSITY too: tools.ts and doors.ts are a module cycle
// (doors assembles the wire from this file), so the binding is touched
// only at call time, never at module evaluation.
let RESERVED: Set<string> | null = null;
function reservedWire() {
    return (RESERVED ??= new Set([...TOOLS.map((tool: any) => tool.name), LETTER]));
}

// The record-plane reservation — "may this name be RECORDED at all?" —
// derived from the same door table the burst declares, never restated.
// One deliberate exception: 'compact' stays recordable — the artifact
// under that name is the machine's compaction projection, its first
// skill, and re-recording is how the skill iterates (the operation
// outranks the artifact at dispatch; lookup reads the skill, record
// advances it, compact() runs it). The retired names (bind/load/unbind)
// remain core's BUILTINS — old journals still carry them — checked
// beside this at the doors.
export function reservedName(name: string) {
    return name !== 'compact' && reservedWire().has(name);
}

// The slice of ctx the derived table reads — the registry, its
// resolver, the standing residents (views compute the same wire line
// over their own narrower ctx; one structural type keeps both honest).
type WireCtx = Pick<DoorCtx, 'registry' | 'resolve' | 'residents'>;

// THE ASSEMBLY — the declared half of T, computed at every burst
// boundary (doors.ts wireTools; S's own rhythm: unedited, the same
// bytes come back and the cache prefix rides; edited, the new set is
// declared from the very next burst). Record tools first, then every
// standing resident's live roster; deduped by wire spelling; reserved
// wire names and over-long spellings never assemble (the record door
// refuses a reserved NAME outright; a resident tool the server spells
// unpromotably is skipped here — the belt under the suspender).
//
// A JUDGED cache trade, recorded so it is not re-litigated: a bridge's
// schema is LIVE — a resident's tools/list_changed re-list can change
// T's bytes with no record act, and T precedes S and M in the
// provider's cache order, so a re-list buys a one-burst cache miss for
// every agent. The alternative — pinning schema bytes — would serve
// yesterday's contract to today's call, the exact staleness the re-list
// exists to kill. Freshness outranks the miss; the re-list is already
// glassed (resident-relist), never silent.
// One scope entry, resolved live: a record entry stands while its own
// head declares; a resident entry while its server holds the tool; a
// "server/*" line while the server stands at all. The prompt-record
// notes read this too — one predicate, or the note and the wire drift.
export function entryStands(ctx: WireCtx, entry: string) {
    if (/^[a-z][a-z0-9-]{0,63}\/\*$/.test(entry)) return ctx.residents.has(entry.slice(0, -2));
    const cut = entry.indexOf('/');
    if (cut > 0) {
        const held = ctx.residents.get(entry.slice(0, cut));
        return (held?.tools ?? []).some((t: any) => t.name === entry.slice(cut + 1));
    }
    // resolve decides: a content-plane text declares like any body;
    // media resolves to null and frontmatter(null) declares nothing
    const binding = ctx.registry.lookup(entry);
    return binding !== null && declaresTool(frontmatter(ctx.resolve(binding)));
}

export function promotedEntries(ctx: WireCtx, agent: any) {
    const entries: string[] = [];
    const taken = new Set(reservedWire());
    const claim = (entry: string) => {
        const wire = wireName(entry);
        if (taken.has(wire) || wire.length > WIRE_NAME_MAX) return;
        taken.add(wire);
        entries.push(entry);
    };
    // THE KIT is the ONE path: every agent wears exactly what
    // its prompt's head lists — each entry resolved live (an entry that
    // answers nothing stands silent until it does; the prompt's record
    // act noted it). No key, no tools: recording a tool dresses NOBODY.
    const kit = scopeOf(ctx, agent) ?? [];
    for (const entry of kit) {
        if (/^[a-z][a-z0-9-]{0,63}\/\*$/.test(entry)) {
            for (const tool of ctx.residents.get(entry.slice(0, -2))?.tools ?? []) claim(`${entry.slice(0, -2)}/${tool.name}`);
            continue;
        }
        if (entryStands(ctx, entry)) claim(entry);
    }
    return entries;
}

export function promotedTools(ctx: DoorCtx, agent: any) {
    const entries = promotedEntries(ctx, agent);
    if (entries.length === 0) return [];
    // The worn count per resident — a PARTIAL wear is said on each of
    // its bridge descriptors (core/tools bridgeDescriptor): the model
    // reads its tool list as the resident's whole surface, and an
    // unmarked subset reads as "it cannot do the rest".
    const wornOf = new Map<string, Set<string>>();
    for (const entry of entries) {
        const cut = entry.indexOf('/');
        if (cut > 0) {
            const resident = entry.slice(0, cut);
            if (!wornOf.has(resident)) wornOf.set(resident, new Set());
            wornOf.get(resident)!.add(entry.slice(cut + 1));
        }
    }
    const declared: any[] = [];
    const named = new Set<string>(); // residents whose UNWORN roster a first descriptor already names
    for (const entry of entries) {
        const wire = wireName(entry);
        const profile = nameProfile(ctx, entry);
        if (profile.bridge !== null) {
            const resident = profile.bridge.resident;
            const worn = wornOf.get(resident) ?? new Set();
            const roster: string[] = (ctx.residents.get(resident)?.tools ?? []).map((tool: any) => tool.name);
            const rest = named.has(resident) ? undefined : roster.filter(name => !worn.has(name));
            named.add(resident);
            declared.push(bridgeDescriptor(entry, wire, resident, profile.bridge.schema, worn.size, roster.length, rest));
            continue;
        }
        const body = profile.binding !== null ? ctx.resolve(profile.binding) : null;
        if (body !== null) declared.push(bodyDescriptor(entry, wire, body, profile.binding!.version));
    }
    return declared;
}

// THE WIDTH WALL — at the PROMPT's record act, the one place refusal
// has an authority (door-registry runs this over the exact body a
// record/edit would bind; a refusal binds nothing). A kit rides every
// burst of every agent under its prompt, so the KIT is what the TOOLS
// dial bounds (0 disarms) — recording a tool widens nobody's wire
// (the kit is the one path), so the tool act carries no width
// wall at all. A wildcard line weighs its LIVE expansion; a dormant one
// weighs nothing. Note: an unreadable schema or list is a NOTE at the
// record scent (door-registry), never a wall.
export function toolWall(ctx: WireCtx & Pick<DoorCtx, 'policy'>, _name: string, body: any) {
    const kit = frontmatter(body)?.tools;
    if (!Array.isArray(kit)) return null;
    const width = knob(ctx.policy, 'TOOLS');
    if (width <= 0) return null;
    const weight = kit.reduce((sum: number, entry: string) => sum + (/\/\*$/.test(entry) ? (ctx.residents.get(entry.slice(0, -2))?.tools?.length ?? 0) : 1), 0);
    if (weight <= width) return null;
    return (
        `this head declares a kit of ${weight} — past the TOOLS wall (${width}); ` +
        'a kit rides every burst of every agent under this prompt. Trim it, or the operator raises TOOLS'
    );
}

// THE RESIDENT LANE — the request/response half of a standing bridge
// tool, IN FULL. call is the computer's alone, so the lane lives with
// the dispatch that owns wire names — its ONE home. The
// reflex pair (coerce, conform — core/schema, fail-open) adjudicates
// against the LIVE schema before the wire is touched; keys outside the
// declared schema ride through and are SAID beside the result; the
// answer is framed exactly as a call's, media riders and all. No
// computer is required — a remote resident rides the network alone.
async function bridgeLane(ctx: DoorCtx, agent: any, ask: any, entry: string, schema: any, clipped = false) {
    const answer = (text: any) => reply(ask, text);
    const input = ask.input !== null && typeof ask.input === 'object' && !Array.isArray(ask.input) ? ask.input : {};
    const sent = coerce(input, schema?.inputSchema);
    const faults = conform(sent, schema?.inputSchema);
    if (faults.length > 0) {
        const refuse = refuser(ctx, agent, ask, 'exec-refused', 'label');
        // the cut, not the schema (dispatchPromoted's twin): a hollow
        // ask from a budget-cut burst is cured by asking again
        if (clipped && Object.keys(input).length === 0) {
            return refuse(entry, `[${ask.name} failed: the burst was cut before the input finished streaming — nothing wrong with your arguments${cure(ctx, '; ask again')}. Nothing was dispatched.]`);
        }
        const said = faults.slice(0, 4).join('; ') + (faults.length > 4 ? `; +${faults.length - 4} more` : '');
        const gave = Object.keys(input);
        return refuse(
            entry,
            `[${ask.name} refused: input does not match ${entry}'s declared schema — ${said}.` +
                `${gave.length > 0 ? ` You gave: ${gave.join(', ')}.` : ''}` +
                ` Nothing was dispatched.]`,
        );
    }
    // The OTHER half of the contract, SAID, never walled: keys the tool
    // never declared ride through (a server may accept extras), but the
    // machine names them beside the result — a call that only works OFF
    // the schema means the schema and the server disagree; the note makes
    // the drift visible at the call that exploits it.
    const declared = schema?.inputSchema?.properties;
    const undeclared = declared && typeof declared === 'object' ? Object.keys(input).filter((key: any) => !(key in declared)) : [];
    const contract =
        undeclared.length > 0
            ? `\n[note: ${undeclared.join(', ')} ${undeclared.length === 1 ? 'is' : 'are'} not in ${entry}'s declared schema${cure(ctx, ' — if the call only works this way, the schema and the server disagree; edit the tool so the contract tells the truth')}]`
            : '';
    const result = await ctx.callBridge(entry, sent);
    // the door probed from INSIDE rides this lane too — the observed
    // live shape is the browser navigating the machine's own public
    // URL and reading the refusal as a dead site (door.ts doorProbeNote;
    // the input is what spoke the hostname here)
    const text = callAnswer(entry, result, ctx.computer?.output ?? CALL_OUTPUT, ctx.meter) + contract + doorProbeNote(ctx, JSON.stringify(sent), result);
    ctx.on('exec', { agent: agent.id, label: entry, binding: null, exit: result.exit, killed: result.killed, ms: result.ms, tokens: ctx.meter.tokens(text) });
    // the tool_result carries the media LABELS in its text (the chat
    // renders them); an IMAGE also rides back as a ref block so the
    // model perceives it at the wire (callBridge minted these).
    return [...answer(text), ...(result.media ?? [])];
}

// THE DISPATCH BRANCH — a declared name, routed (doors.ts calls this
// after the frozen table; null falls through to the ghost wall and the
// honest no-such-operation). Two lanes:
//   bridge   the resident lane above — the ONLY way a resident's tool
//            is invoked (the call door redirects in words).
//   body     ONE lane for a recorded body, whatever its kind: the input
//            conformed against the head's declared schema (the same
//            reflex, fail-open — core/schema), the body below the head
//            RENDERED (declared {{key}} placeholders — core/tools
//            renderBody), and the kind decides what the rendered body
//            does. A #! body runs THROUGH the call door as the
//            machine's own wire ask (command: the rendered bytes,
//            stdin: the input as one JSON object) — the exact bytes
//            just conformed are the exact bytes run, so no same-turn
//            edit can slip a different version between the schema and
//            the exec; the guards, the fuse, the volume all ride along.
//            A text body lands rendered as the tool_result.
export async function dispatchPromoted(ctx: DoorCtx, agent: any, ask: any, clipped: boolean) {
    const entry = promotedEntries(ctx, agent).find(name => wireName(name) === ask.name);
    if (entry === undefined) return null;
    const answer = (text: any) => reply(ask, text);
    const profile = nameProfile(ctx, entry);
    if (profile.bridge !== null) {
        return bridgeLane(ctx, agent, ask, entry, profile.bridge.schema, clipped);
    }
    const binding = profile.binding!;
    const body = ctx.resolve(binding);
    if (body === null) {
        ctx.on('dangling', { agent: agent.id, binding });
        return answer(`[${danglingText(ctx, `${entry}@v${binding.version}`, binding)}]`);
    }
    const declared = (frontmatter(body) ?? {}).inputSchema;
    const sent = coerce(ask.input ?? {}, declared);
    const faults = declared !== undefined ? conform(sent, declared) : [];
    if (faults.length > 0) {
        const refuse = refuser(ctx, agent, ask, 'exec-refused', 'label');
        // A CUT burst leaves a hollow ask (a tool_use whose input never
        // finished streaming — a large body hits the budget mid-write):
        // the cure is the CUT, not the schema, and a schema refusal here
        // sends the model re-reading its own arguments instead of just
        // asking again (the doors' clipped teaching, on the wire lane).
        if (clipped && Object.keys(ask.input ?? {}).length === 0) {
            return refuse(`${entry}@v${binding.version}`, `[${ask.name} failed: the burst was cut before the input finished streaming — nothing wrong with your arguments${cure(ctx, '; ask again, or split a large body across smaller writes')}. Nothing was dispatched.]`);
        }
        const said = faults.slice(0, 4).join('; ') + (faults.length > 4 ? `; +${faults.length - 4} more` : '');
        return refuse(`${entry}@v${binding.version}`, `[${ask.name} refused: input does not match its declared schema — ${said}. Nothing was dispatched.]`);
    }
    const rendered = renderBody(afterHead(body), declared, sent);
    if (isCode(body)) {
        // `wire: true` — the machine's own delegation mark: this exec
        // rides THROUGH the call door (its guards, fuse, volume), and the
        // door's redirect and gate must not bounce the machine itself.
        // The ask carries the RENDERED bytes as the command (the bytes
        // conformed are the bytes run), plus the honest glass the command
        // lane cannot derive: the tool's label and binding.
        return execDoor.handle(
            ctx,
            agent,
            { id: ask.id, name: 'exec', wire: true, label: `${binding.name}@v${binding.version}`, binding, input: { command: rendered, stdin: JSON.stringify(sent ?? {}) } },
            clipped,
        );
    }
    ctx.on('load', { agent: agent.id, binding, tokens: ctx.meter.tokens(rendered) });
    return answer(`--- ${binding.name}@v${binding.version} ---\n${rendered}`);
}
