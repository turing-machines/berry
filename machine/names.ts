// The name profile — ONE computation of every facet a name can carry in
// this machine's single namespace. A name may be, at once:
//
//   view      a synthetic machine listing ("/registry" — outside the
//             bindable namespace by construction: '/' fails NAME_RULE)
//   bridge    a standing resident's MCP tool ("resident/tool" — ephemeral,
//             live only while its server stands)
//   resident  a standing MCP server (the name, or the server half of a
//             "server/tool" miss — the call door's guard reads this)
//   binding   a registry record (the durable plane, version-pinnable)
//
// Which facet WINS is each door's own, explicit preference — lookup reads
// a standing resident's SOURCE (the binding) while call refuses to run a
// second copy of it (the resident guard): the orderings genuinely differ,
// and flattening them into one global precedence would change a door's
// meaning. What must NOT differ is how a facet is computed — this
// profile is the one place any facet is derived.
import { cure } from './door.ts';
import { frontmatter, declaresTool } from '../core/tools/index.ts';
import { NAME_RULE } from '../core/registry/index.ts';

export function nameProfile(ctx: Pick<import('./ctx.ts').DoorCtx, 'bridge' | 'residents' | 'registry'>, name: any, version: any = null) {
    const named = typeof name === 'string' && name.length > 0;
    const view = named && name.startsWith('/');
    const bridge = named ? ctx.bridge(name) : null;
    const server = named ? (name.includes('/') ? name.slice(0, name.indexOf('/')) : name) : null;
    const resident = server !== null ? (ctx.residents.get(server) ?? null) : null;
    const binding = named && !view ? ctx.registry.lookup(name, version) : null;
    return { named, view, bridge, server, resident, binding };
}

// The dangling sentence — ONE spelling for every door that resolves a
// binding to a lost body (lookup, exec, connect, the promoted
// dispatch; a restated copy drifts, and three had). The label is the
// caller's citation (name@vN, or the exec label — the same form); the
// cure differs by plane: content-plane bytes re-land by re-acquiring
// or a fresh record, a trajectory carrier by re-recording.
export function danglingText(ctx: Pick<import('./ctx.ts').DoorCtx, 'policy'>, label: string, binding: any): string {
    return `dangling record: ${label} points at ${
        binding.blob
            ? `the content plane (${binding.blob}) and the archive does not hold it${cure(ctx, ' — acquire the volume again, or record the name anew')}`
            : `trajectory seq ${binding.seq}, and no carrier holds it — the body was lost with its carrier${cure(ctx, '; record the name again to give it a live carrier')}`
    }`;
}

// The lawful spelling of a mis-shaped name — the cure carried IN the
// refusal (§7: the refusal names the cure, or the model diagnoses the
// wrong half and burns bursts on it). Deterministic and total: any
// string folds to lowercase kebab; null when nothing lawful comes out
// (all-symbol input) or the name already conforms. Every door that
// walls a name shape phrases over this one folder — per-door copies
// would each fold differently.
export function kebabize(name: any): string | null {
    if (typeof name !== 'string') return null;
    const kebab = name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64)
        .replace(/-+$/, '');
    return NAME_RULE.test(kebab) && kebab !== name ? kebab : null;
}

// The version-pin dialect of the DISPLAY form, "name@vN" — the machine's
// own citation reused as an operand (the mount door reads it the way it
// reads sha256:…). One parser, beside the namespace it belongs to.
export function parsePin(name: string): { base: string; version: number | null } {
    const pin = /^(.+)@v(\d+)$/.exec(name);
    return pin ? { base: pin[1]!, version: Number(pin[2]) } : { base: name, version: null };
}

// THE KIT — the prompt's head as the ONE source of truth: an agent's
// TYPE (its system prompt record) declares in its own head the exact
// toolkit its wire wears — `tools:`, a block list of entries (a record
// name, "server/tool", "server/*"). There is NO other path onto a
// wire: recording a tool makes it EXIST, only a kit line makes it
// WORN — by init exactly as by any type (dress your own prompt's head
// to wear a tool). No key means no tools: the bare machine, the
// fifteen operations alone. Read at every boundary exactly as S is —
// who-you-are and what-you-hold ride one record, and there is nothing
// stored to desync.
type KitCtx = Pick<import('./ctx.ts').DoorCtx, 'registry' | 'resolve'>;
type WireCtx = Pick<import('./ctx.ts').DoorCtx, 'registry' | 'resolve' | 'residents'>;
export function scopeOf(ctx: KitCtx, agent: any): string[] | null {
    const head = ctx.registry.lookup(agent.system);
    if (head === null || head.blob) return null;
    const kit = frontmatter(ctx.resolve(head))?.tools;
    return Array.isArray(kit) ? kit : null;
}

// THE EARS FOLLOW THE KIT — the kit's other half. Wearing a
// resident (any "server/tool" line, or "server/*") makes the agent that
// server's CLIENT, and a client both CALLS and HEARS: the tools stand
// on its wire, the server's notifications land in its mailbox and wake
// it. Standing a resident gives NOBODY ears for the resident's OWN
// bytes — who called connect() is journal provenance, never a routing
// input for outside bytes (the tool precedent: recording makes a tool
// EXIST, only a kit line makes it WORN). The MACHINE's own letters
// about a resident route apart: trust self returns to the act's author
// when no kit wears the name (residents.ts #say — the SIGCHLD
// precedent). Read live per delivery, exactly as scopeOf reads the
// wire: the prompt is the one source of truth, and an edit moves the
// ears with the kit.
export function wearsServer(ctx: KitCtx, agent: any, server: string): boolean {
    return (scopeOf(ctx, agent) ?? []).some((entry: any) => typeof entry === 'string' && entry.startsWith(`${server}/`));
}

// THE EAR'S TRIGGER (§17) — the wake law's attention half, declared
// beside the kit: a prompt head may carry `ears:` — a map of resident
// name to a pattern — and a voice line from that resident WAKES this
// wearer only when it matches. The unmatched line is the wearer's
// DECLARED chatter: a wake costs a burst, the model was the only
// filter, and the observed live shape was a listener burning a burst
// per access-log line while its one real marker drowned. The
// declaration lives in the prompt record (§13 — journaled, restore
// keeps it, an edit moves the trigger with the kit), it filters ONLY
// the resident's own bytes (via 'resident' — the machine's own
// letters about a resident always wake), and it is read live per
// delivery exactly as the ears are. A malformed pattern fail-opens
// to a literal substring match — a typo narrows, it never deafens
// with a throw. No declaration: every line wakes, today's contract.
export function voiceTrigger(ctx: KitCtx, agent: any, server: string): RegExp | null {
    const head = ctx.registry.lookup(agent.system);
    if (head === null || head.blob) return null;
    const declared = (frontmatter(ctx.resolve(head)) as any)?.ears;
    const pattern = declared !== null && typeof declared === 'object' ? declared[server] : undefined;
    if (typeof pattern !== 'string' || pattern === '') return null;
    try {
        return new RegExp(pattern);
    } catch {
        return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    }
}

// THE WORN SERVERS — every resident a kit demands: the prefix of each
// "server/tool" or "server/*" entry, deduped, order kept. The boot
// pass reads it off the boot prompt (machine/restore.ts): the kit is
// the machine's START CONFIG, and what the boot agent wears is what
// stands at power-on — one source of truth, no second manifest to
// drift from it.
export function wornServers(kit: string[] | null): string[] {
    return [
        ...new Set(
            (kit ?? [])
                .filter((entry): entry is string => typeof entry === 'string' && entry.indexOf('/') > 0)
                .map(entry => entry.slice(0, entry.indexOf('/'))),
        ),
    ];
}

// "Does THIS agent's wire declare this entry?" — TOOLNESS IS CONTENT:
// a record stands when its own head declares an inputSchema
// (declaresTool — a broken schema still declares), a resident's tool
// while its server does (connect() is the consent) — and a scoped
// agent's kit must LIST the entry (or cover it with "server/*").
// Computed HERE because wire membership is a name facet like the four
// above, and several doors phrase around it: exec redirects a standing
// name to its wire spelling, retire and connect-stop say what leaves
// the wire. One home, or each door re-derives the read (the
// resolver-drift class nameProfile exists to kill).
export function onWire(ctx: WireCtx, agent: any, entry: string) {
    const kit = scopeOf(ctx, agent) ?? [];
    if (!kit.includes(entry)) {
        const cut = entry.indexOf('/');
        if (!(cut > 0 && kit.includes(`${entry.slice(0, cut)}/*`))) return false;
    }
    const cut = entry.indexOf('/');
    if (cut > 0) {
        const held = ctx.residents.get(entry.slice(0, cut));
        const tool = entry.slice(cut + 1);
        return (held?.tools ?? []).some((t: any) => t.name === tool);
    }
    const binding = ctx.registry.lookup(entry);
    if (binding === null || binding.blob) return false;
    return declaresTool(frontmatter(ctx.resolve(binding)));
}
