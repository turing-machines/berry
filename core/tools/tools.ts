import { isCode, headEnd } from '../registry/index.ts';
import { parseYaml } from './yaml.ts';

// The tool DIALECT — the wire's tool vocabulary, as pure values and
// functions. TOOLNESS IS CONTENT — the house doctrine of
// dispatch-by-content completed for T: exactly as a #! first line makes
// a body code, a frontmatter head DECLARING an inputSchema makes a
// record a TOOL — no separate listing, no second act. The record act is
// the journaled consent and the record door is the place of refusal.
// This file names
// the vocabulary: what declares a tool (declaresTool over the head),
// how a name spells on the wire, how a declared {{key}} placeholder
// renders the call's input into the body, which descriptor a body, a
// bridge or a dangling name declares, and the ghost discipline that
// keeps a window wire-valid. Pure ISA (CANON §1): nothing here resolves
// a name, reads a policy dial or touches a carrier — that is the
// machine's organ (machine/tools.ts), which walls at the record act,
// assembles T at the burst boundary and dispatches the declared branch
// OVER this vocabulary.
//
// The shelf is the one core already keeps: core/mcp holds the protocol
// vocabulary a resident speaks, and a TOOL is a smaller primitive than
// a protocol — its dialect sits the same shelf, beside the registry's
// name rules (NAME_RULE, isCode) and the computer's exec contract. The
// machine composes; the core names.

// The wire's own naming law (the provider's tool-name grammar).
export const WIRE_NAME_MAX = 64;
export const WIRE_RULE = /^[a-zA-Z0-9_-]+$/;

// A wire spelling: '/' is illegal in a wire tool name, '__' is
// collision-free by construction (NAME_RULE forbids underscores in
// record names, so no plain record can ever spell server__tool).
export function wireName(entry: string) {
    return entry.replaceAll('/', '__');
}

// TOOLNESS, read off the head: a declared inputSchema is the wire
// marker — even an empty one ({}), deliberately written, says "call
// me". A head with only a description is prose (a skill, a note) and
// never rides the wire. An inputSchema that does not READ (head.error)
// still declares: a broken schema must not un-declare a tool — the
// record scent names the fault, assembly degrades to the permissive
// schema until it is fixed. Total over "no head" in both spellings
// (null — frontmatter's own no; undefined — a body that never went
// looking): a member with no head is never a tool.
export function declaresTool(head: { inputSchema?: any; error?: string } | null | undefined) {
    return head != null && (head.inputSchema !== undefined || head.error !== undefined);
}

// The frontmatter head of a recorded body — the skill-format convention
// (YAML between two --- lines; the SPLIT itself is the kind law's,
// core/registry headEnd), read FIELD BY FIELD so one broken field never
// takes the others down: description and tools are folded strings (a
// long description continues over indented lines, as skills already
// write them); inputSchema is real YAML (core/tools/yaml.ts — nested
// keys, block sequences, or inline JSON, which is YAML's own flow
// form). A schema that does not read, or reads as something other than
// a mapping, is reported as `error` — the record scent
// names it; assembly stays permissive (a broken schema must not
// un-declare a tool). Null when the body opens
// with no head. Two consents live here, each explicit:
// description/inputSchema are consulted only when the record's own
// head declares them (writing the head is the consent), and `tools` —
// the KIT: a block list of entries a PROMPT record may carry — is
// consulted only for the prompt a live agent runs under (running under
// it is the consent; a prompt without the key rides the
// global set).
export function frontmatter(body: any) {
    const end = headEnd(body);
    if (end === 0) return null;
    // top-level entries: a "key:" line at the left margin opens one, its
    // indented lines ride with it RAW — each field parses its own way
    const entries = new Map<string, { rest: string; block: string[] }>();
    let held: { rest: string; block: string[] } | null = null;
    for (const line of (body as string).split('\n').slice(1, end - 1)) {
        const hit = /^([A-Za-z][A-Za-z0-9_-]*):\s?(.*)$/.exec(line);
        if (hit !== null) {
            held = { rest: hit[2]!.trim(), block: [] };
            entries.set(hit[1]!, held);
        } else if (held !== null && /^\s+\S/.test(line)) {
            held.block.push(line);
        } else {
            held = null;
        }
    }
    // A block-scalar marker (>, |, >-, |+ …) opening a folded field is
    // YAML style, not content — the ecosystem writes long descriptions
    // under it, and a marker leaking into the string would corrupt every
    // adopted head. The head dialect folds to ONE string either way.
    const fold = (entry: { rest: string; block: string[] } | undefined) =>
        entry === undefined
            ? undefined
            : [/^[|>][+-]?$/.test(entry.rest.trim()) ? '' : entry.rest, ...entry.block.map(line => line.trim())].filter(text => text !== '').join(' ');
    const head: { name?: string; description?: string; inputSchema?: any; tools?: string[]; metadata?: Record<string, any>; error?: string } = {};
    // name — skill-format's identity field: the record's own claim of
    // what it is called; the acquire door holds a record FILE to it
    // (head and file name must agree, or the volume refuses)
    const name = fold(entries.get('name'));
    if (name !== undefined && name !== '') head.name = name;
    const description = fold(entries.get('description'));
    if (description !== undefined && description !== '') head.description = description;
    const schema = entries.get('inputSchema');
    if (schema !== undefined && (schema.rest !== '' || schema.block.length > 0)) {
        try {
            const parsed = parseYaml([schema.rest, ...schema.block].join('\n'));
            if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
                head.error = 'declares an inputSchema that is not a mapping of keys';
            } else {
                head.inputSchema = parsed;
            }
        } catch (err: any) {
            head.error = `declares an inputSchema that does not read as YAML (${String(err?.message ?? err)})`;
        }
    }
    const tools = entries.get('tools');
    if (tools !== undefined && (tools.rest !== '' || tools.block.length > 0)) {
        try {
            const parsed = parseYaml([tools.rest, ...tools.block].join('\n'));
            const kit = Array.isArray(parsed) ? parsed.filter((entry: any) => typeof entry === 'string') : null;
            if (kit === null || kit.length !== (parsed as any[]).length) {
                head.error = (head.error !== undefined ? head.error + '; ' : '') + 'declares tools that do not read as a list of names';
            } else {
                head.tools = kit;
            }
        } catch (err: any) {
            head.error = (head.error !== undefined ? head.error + '; ' : '') + `declares tools that do not read as YAML (${String(err?.message ?? err)})`;
        }
    }
    // metadata — the record's own ledger (CANON §4: identity rides each
    // file's head). Read as a YAML mapping; a block that does not read
    // is ABSENT, never head.error — error means "declares a tool"
    // (declaresTool above), and broken bookkeeping must not stand a
    // skill on the wire. Absence is loud where it matters: the
    // boot-identity suite reddens on a shipped text whose identity
    // cannot be read, and skillId falls back to a content digest.
    const metadata = entries.get('metadata');
    if (metadata !== undefined && (metadata.rest !== '' || metadata.block.length > 0)) {
        try {
            const parsed = parseYaml([metadata.rest, ...metadata.block].join('\n'));
            if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) head.metadata = parsed;
        } catch {
            // unreadable bookkeeping reads as absent — see the note above
        }
    }
    return head;
}

// THE RENDER — the template half of the dialect: a promoted body may
// carry {{key}} placeholders, and the dispatch substitutes the call's
// CONFORMED input into them before the body returns (text) or runs
// (code). The declaration is the consent, here as everywhere: only keys
// named in the schema's properties render — a brace pair the head never
// declared rides through untouched (a Python f-string's {{…}} is not
// this dialect's business). Strings land verbatim, anything else as
// compact JSON; a declared key the call omitted falls to the schema's
// own default, else the empty string (a missing REQUIRED key never gets
// here — conform refused upstream). For a #! body this is the author's
// deliberate carve-out of "input is data, never code": writing {{key}}
// into recorded code is journaled consent that this key's value becomes
// program text — and the render stays a pure function of two logged
// things (the recorded bytes, the tool_use input), so what ran is
// always derivable from the record.
export function renderBody(body: string, schema: any, input: any) {
    const declared = schema?.properties;
    if (declared === null || declared === undefined || typeof declared !== 'object' || Array.isArray(declared)) return body;
    const given = input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {};
    let rendered = body;
    for (const [key, prop] of Object.entries(declared)) {
        const held = given[key] ?? (prop as any)?.default ?? '';
        const value = typeof held === 'string' ? held : JSON.stringify(held);
        const mark = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        rendered = rendered.replace(new RegExp(`\\{\\{\\s*${mark}\\s*\\}\\}`, 'g'), () => value);
    }
    return rendered;
}

// One declared JSON schema, or the permissive default — the wire always
// gets a valid object schema, however little the author declared.
export function inputSchemaOf(declared: any) {
    return declared !== null && typeof declared === 'object' && !Array.isArray(declared) ? declared : { type: 'object' };
}

// The stub a declared-but-unanswerable name wears — an honest wire
// entry for a tool whose bytes are gone (a dangling carrier: the record
// points at a trajectory message no carrier holds). Calls answer
// refusals at the dispatch; re-recording the name gives it a live body.
export function stubDescriptor(entry: string, wire: string) {
    return {
        name: wire,
        description:
            `"${entry}" declares a tool but its bytes are lost (a dangling carrier) — ` +
            'calls answer refusals; record the name again to give it a live body.',
        input_schema: { type: 'object' },
    };
}

// A recorded body's wire descriptor — the head above the body declared
// it (toolness is content), the calling convention said in the
// description so the model needs no folklore.
export function bodyDescriptor(entry: string, wire: string, body: string, version: any) {
    const head = frontmatter(body) ?? {};
    const code = isCode(body);
    const said =
        typeof head.description === 'string' && head.description !== ''
            ? head.description
            : code
              ? `Runs the recorded #! tool "${entry}" on the computer.`
              : `Returns the recorded text "${entry}" — instructions to follow or data to study.`;
    // The bracketed provenance speaks to the CALLER — what this name is
    // and where its source lives. How the body RECEIVES the input (the
    // render, stdin) is the AUTHOR's dialect and stays out of the wire:
    // a descriptor that teaches transport scents the caller toward the
    // wrong door.
    return {
        name: wire,
        description: code
            ? `${said} [${entry}@v${version}, a recorded tool declared by its own head; lookup("${entry}") shows the source]`
            : `${said} [${entry}@v${version}, a recorded tool declared by its own head — calling it returns its body, rendered]`,
        input_schema: inputSchemaOf(head.inputSchema),
    };
}

// A standing resident tool's wire descriptor — the schema is LIVE (held
// since tools/list; the machine's organ hands it in), the provenance
// said beside it. The roster rides while its server stands: connect()
// was the journaled consent, the resident down means the tool is gone.
export function bridgeDescriptor(entry: string, wire: string, resident: string, schema: any, worn?: number, total?: number, rest?: string[]) {
    // A PARTIAL kit says so on the wire itself: a model reads its tool
    // list as the world's whole truth, and a subset with no marker
    // reads as "the resident cannot do the rest" — the observed live
    // failure built a surrogate around a verb one kit line away, and a
    // count alone was not a cure (the model will not guess a name on
    // purpose to be told the roster). So the FIRST worn tool of a
    // partially-worn resident NAMES the unworn rest outright — the
    // model reads the whole tool block, once is enough — and the
    // others carry the count.
    const partial =
        worn !== undefined && total !== undefined && worn < total
            ? rest !== undefined && rest.length > 0
                ? ` [${worn} of ${total} "${resident}" tools worn — the resident ALSO serves: ${rest.join(', ')}; one kit line wears one: add "- ${resident}/<tool>" (or "- ${resident}/*" for all) under tools: in your prompt's head]`
                : ` [${worn} of ${total} "${resident}" tools worn — the unworn rest are NAMED on your first worn "${resident}" tool; a kit line "- ${resident}/<tool>" wears one]`
            : ` [a live tool of the standing resident "${resident}" ("${entry}") — it rides your wire while the resident stands]`;
    return {
        name: wire,
        description: `${schema?.description ?? '(no description)'}${partial}`,
        input_schema: inputSchemaOf(schema?.inputSchema),
    };
}

// THE GHOSTS — every tool_use name a window still carries that the
// declared set no longer covers, declared as stubs so the wire stays
// valid (the wire demands every tool_use in M name a declared tool —
// the same law that declares letter). Derived from the messages alone,
// so they fall away exactly when compaction moves their calls out of
// the window — no state, no sweep.
export function ghostTools(messages: any[], declared: Set<string>) {
    const ghosts = new Map<string, any>();
    for (const message of messages) {
        if (message.role !== 'assistant' || !Array.isArray(message.content)) continue;
        for (const block of message.content) {
            if (block.type !== 'tool_use' || typeof block.name !== 'string') continue;
            if (declared.has(block.name) || ghosts.has(block.name) || !WIRE_RULE.test(block.name) || block.name.length > WIRE_NAME_MAX) continue;
            ghosts.set(block.name, {
                name: block.name,
                description:
                    'gone — this name has left the wire (its record retired or re-recorded without a tool head, or its ' +
                    'resident stopped). It stays declared only because this window still holds its past calls; calls ' +
                    'answer refusals, and it falls away at the next compaction.',
                input_schema: { type: 'object' },
            });
        }
    }
    return [...ghosts.values()];
}

// The ghost test the dispatch asks — "was this name called before this
// very burst?": a tool_use in any message but the last one (the last is
// the emission being dispatched; a truly hallucinated name appears only
// there and falls to the honest no-such-operation listing).
export function isGhost(messages: any[], name: string) {
    for (let i = 0; i < messages.length - 1; i++) {
        const message = messages[i];
        if (message.role !== 'assistant' || !Array.isArray(message.content)) continue;
        if (message.content.some((block: any) => block.type === 'tool_use' && block.name === name)) return true;
    }
    return false;
}
