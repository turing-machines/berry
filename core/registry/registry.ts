import { applyEdits } from './edit.ts';

// Floor 4 — the registry: names over the log.
//
// Floor 2 left a second tension behind: the machine can remember, but it
// cannot HAVE. Everything it makes is buried in the trajectory —
// reachable by description (recall), but not identically reusable; work
// does not accumulate into capability. The registry resolves this with the
// smallest possible mechanism: a name.
//
// Why a name is forced and similarity is not enough: data tolerates
// associative addressing (a nearly-right episode is nearly-right knowledge),
// execution does not (a nearly-right skill is the WRONG skill — a
// wrong jump). The moment texts become executable, a second, exact
// addressing mode is forced. This is the same line that separates data
// load from instruction fetch in hardware: no processor fetches
// instructions by similarity. Hence the machine's addressing completes to
// three kinds, each with its own organ:
//
//   physical  = trajectory coordinate (seq) — the log's own order, one
//               number per message of the run, assigned at append,
//               immutable for the message's life
//   semantic  = point in meaning-space — the embedder (adapters/embed-http)
//   symbolic  = name                — this table (exact match, no model)
//
// (Episode numbers are NOT addresses: they are memory's segment names —
// the transport unit of recall. The trajectory is the primary log;
// episodes are a derived re-segmentation of it, decided late, by the
// compaction's cut. Addressing by segment is therefore forbidden:
// the cut re-decides segment membership AFTER a message is written, so
// any address that names an episode is built on a coordinate system
// that mutates behind it. An address must name a position in the log,
// never a position in a segment — the LSN/offset canon of every
// log-structured store.)
//
// One entity: the named text. Skills, system prompts, tool code —
// no types. What a text IS emerges at the reader, from content, not
// from a declaration (see isCode below — the shebang, POSIX's own
// dispatch-by-content). The difference between a "skill" and a "tool"
// is who executes the text: the model (the body lands on M and is
// followed) or the computer (exec runs it — core/computer). Its
// resting place is the same either way: the log.
//
// Iteration under the ratchet: an entity is never its text. Versions are
// immutable messages in M (data plane); identity is a name — a
// pointer (control plane, the one place mutability is allowed, and even
// here the mutation is derived: the binding log below is append-only,
// the current table is a cache over it — git refs over the reflog, the
// LSM manifest, the FTL mapping table). "Editing" does not exist;
// supersession does: bind the same name again, the pointer moves, every
// old version stays in the trajectory.
//
// The registry stores no bodies at all: a binding is a pure pointer —
// one trajectory coordinate, the seq of the message that carried the
// bind call onto M. (A binding is STATE — "the name points here now" —
// derived from BIND records, which are EVENTS in the journal; the two
// words keep the event-sourcing planes apart.) Every body has exactly one copy, and it is on the
// log; resolution is dereference (see bindBody below): find the carrier
// holding that coordinate — a live context or a committed episode —
// and read the call out of the message. The coordinate is assigned the
// moment the message is appended and never changes: compaction re-segments
// the trajectory into episodes, the verbatim tail carries its messages'
// coordinates across the seam, and no cut can ever strand a pointer —
// stability by construction, not by coordination.
// Invariant: ONLY LOGGED TEXT EXECUTES — nothing can run that is not
// on the trajectory at its bind site. (seq null = before the trajectory:
// the machine's own boot texts — the boot system prompt, the compaction
// projection — bound before the first burst: the one named exception,
// not a hidden one.)
//
// The machine's fourth stateful entity, and therefore its fourth class
// (one class per carrier of state).
export class Registry {
    #log: any[] = []; // the append-only binding log — the truth
    #current = new Map(); // derived: name -> latest binding — the cache

    // Bind a name to an address. Two coordinate kinds, one per identity
    // plane (core/store.ts): at = {seq, use} — a trajectory coordinate,
    // the message that carried the bind call, PLUS the tool_use id of
    // the very block that spoke it (text bodies; positional identity,
    // sharpened to the block — see bindBody); or at = {blob, media_type}
    // — a content-plane reference: media the model cannot speak into a
    // call, AND text that arrived from the WORLD (an acquired volume's
    // record file) — identity follows authorship: the model's text is an
    // act, the world's text is content, hashed. Omitted for boot
    // bindings (before the trajectory). `by` (§10 growth) names the
    // agent whose act spoke this version — the writer id every
    // log-structured store carries; absent means no owner is claimed: a
    // pre-ownership archive, or the machine's own boot hand. `volume`
    // (§10 growth) is provenance the MACHINE stamped at the acquire
    // door — which volume this version installed from; never claimed by
    // the model (measurement may not belong to the measured, §11), and
    // an ordinary record or edit binds without it, so local work reads
    // off the binding itself. Returns the frozen binding — a pointer,
    // never a body. Rebinding is versioning: the pointer moves forward,
    // like everything else in this machine.
    bind(name: any, at: any = null) {
        // The version line runs over the LOG, not the current table: a
        // name retired and bound again continues where it left off —
        // v3 after a tombstoned v2 — so no pin ever collides with a
        // reborn namesake.
        const version = (this.#latest(name)?.version ?? 0) + 1;
        const binding = Object.freeze({
            name,
            version,
            seq: at?.seq ?? null,
            ...(at?.use ? { use: at.use } : {}),
            ...(at?.by ? { by: at.by } : {}),
            ...(at?.volume ? { volume: at.volume } : {}),
            ...(at?.blob ? { blob: at.blob, media_type: at.media_type ?? 'application/octet-stream' } : {}),
        });
        this.#log.push(binding);
        this.#current.set(name, binding);
        return binding;
    }

    // The tombstone — deletion under the ratchet, control-plane only:
    // the name stops resolving, the binding log GROWS by one entry,
    // and nothing the name ever pointed at is touched — every version
    // stays in the trajectory and answers an explicit pin (the git-ref
    // canon: deleting the branch never rewrites the reflog). Null when
    // the name is not currently bound.
    unbind(name: any) {
        if (!this.#current.has(name)) return null;
        const binding = Object.freeze({ name, version: null, seq: null, tombstone: true });
        this.#log.push(binding);
        this.#current.delete(name);
        return binding;
    }

    // The last VERSIONED binding for a name, tombstones skipped — the
    // point the version line continues from.
    #latest(name: any) {
        for (let i = this.#log.length - 1; i >= 0; i--) {
            const binding = this.#log[i];
            if (binding.name === name && binding.version !== null) return binding;
        }
        return null;
    }

    // Exact resolution — the symbolic fetch: latest by default, or a
    // pinned version (the npm/docker canon: a name is its latest, a
    // version is a pin). Old versions stay callable because their
    // pointers still lead into the log — dereference is version-blind.
    // Null when unbound or the pin does not exist.
    lookup(name: any, version: any = null) {
        if (version === null) return this.#current.get(name) ?? null;
        return this.#log.find(binding => binding.name === name && binding.version === version) ?? null;
    }

    get names() {
        return [...this.#current.keys()];
    }

    get count() {
        return this.#log.length;
    }
}

// Names are lowercase kebab — the Agent Skills name law, whole: 1-64
// chars of a-z, 0-9 and hyphens, never leading, trailing or doubled
// (a skill recorded here ports verbatim; a name the standard refuses
// would strand at export). A name is an operand of lookup and spawn,
// never a tool of its own: the registry is a symbol table, not part of
// the operation set — the descriptor table stays frozen while the
// store grows.
export const NAME_RULE = /^(?=[a-z0-9-]{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;

// The LEGACY reserved names — dead wire names an archive may replay
// (bind/load/unbind, call, daemon); a namesake would confuse the
// archaeology, so they stay unrecordable forever. ONLY the dead names
// live here. The LIVE operation set is read off the door table itself,
// machine-side (machine/tools.ts reservedName — derived from the same
// WIRE_TOOLS the burst declares): a restated copy of a living set
// drifts, so none is kept. Core cannot import the door table (CANON §1
// — the dependency points the other way), which is why that wall lives
// on the plane that owns the table. 'compact' stays recordable ON
// PURPOSE at that wall too: the artifact under that name is the
// machine's compaction projection — its first skill — and re-recording
// is how the skill iterates.
export const BUILTINS = new Set(['bind', 'load', 'unbind', 'call', 'daemon']);

// THE HEAD — the skill-format frontmatter (YAML between two --- lines),
// part of dispatch-by-content: a record may OPEN with a
// head that DECLARES it — description, inputSchema, a prompt's local
// `tools` (the fields are core/tools' business; the SPLIT is the kind
// law's, so it lives here beside isCode). headEnd returns the line
// index where the body below the head begins — 0 when no head opens,
// or when a fence never closes (then the whole record is the body).
// afterHead returns that body; a non-string rides through untouched.
// Every exec point runs afterHead: the head is a declaration, not
// program, and no kernel can launch a "---" first line — splitting it
// off is a deterministic READ of the recorded bytes, never a rewrite
// ("only logged text executes" survives as pure derivation: what runs
// is computable from the logged bytes alone, the same law that lets
// edit re-derive a merged body instead of storing one).
export function headEnd(body: any) {
    if (typeof body !== 'string') return 0;
    const lines = body.split('\n');
    if ((lines[0] ?? '').trim() !== '---') return 0;
    for (let i = 1; i < lines.length; i++) {
        if (lines[i]!.trim() === '---') return i + 1;
    }
    return 0;
}

export function afterHead(body: any) {
    const end = headEnd(body);
    if (end === 0) return body;
    // Below a head the machine owns the framing, so the body begins at
    // the first NON-EMPTY line: an author's blank line under the fence
    // is spacing, not program — read from byte 0, a blank line between
    // the fence and a #! would silently turn a code record into text.
    // A HEADLESS body keeps POSIX's byte-0 law untouched.
    const lines = (body as string).split('\n');
    let at = end;
    while (at < lines.length && lines[at]!.trim() === '') at++;
    return lines.slice(at).join('\n');
}

// Dispatch-by-content, POSIX canon: a body whose first line — below the
// optional declaration head — starts with #! is code — exec runs it
// on the computer. Anything else is model-text — loaded into M for the
// model to follow. The kind is never declared, only read — and read at
// both doors: exec refuses text, lookup shows code as source.
export function isCode(body: any) {
    return afterHead(body).startsWith('#!');
}

// The TREE manifest — the unit of adoption (CANON §14), in text. A
// volume adopted from the world binds ONE name over this manifest:
// a machine-written record whose body lists every member as
// `<content address> <media type> <path>`, paths RELATIVE and
// verbatim — the tree's own shape, never flattened into names.
// Build and parse live together so the dialect cannot drift; like
// isCode, tree-ness is READ off the content, never declared on a
// binding — the manifest survives any journal replay as plain text.
const TREE_LINE = /^sha256:[0-9a-f]{64} [^ ]+ .+$/;
export function treeManifest(volume: string, root: string, members: Array<{ ref: string; media_type: string; path: string }>) {
    const head =
        '---\n' +
        `name: ${volume}\n` +
        `description: a TREE of ${members.length} file(s), adopted whole from ${root} — lookup("${volume}/<path>") reads a member; exec(mount: ["${volume}"]) materializes the tree at mnt/${volume}/, siblings intact.\n` +
        'metadata:\n' +
        `  tree: ${members.length}\n` +
        '---\n';
    return head + members.map(m => `${m.ref} ${m.media_type} ${m.path}`).join('\n') + '\n';
}
export function treeOf(body: any): Array<{ ref: string; media_type: string; path: string }> | null {
    if (typeof body !== 'string' || headEnd(body) === 0) return null;
    const head = body.split('\n').slice(0, headEnd(body)).join('\n');
    if (!/^\s*tree:\s*\d+\s*$/m.test(head)) return null;
    const lines = afterHead(body).split('\n').map((line: string) => line.trim()).filter((line: string) => line !== '');
    if (lines.length === 0 || !lines.every((line: string) => TREE_LINE.test(line))) return null;
    return lines.map((line: string) => {
        const first = line.indexOf(' ');
        const second = line.indexOf(' ', first + 1);
        return { ref: line.slice(0, first), media_type: line.slice(first + 1, second), path: line.slice(second + 1) };
    });
}

// The asks: every typed call the burst ended with, in emission order.
// The API permits parallel calls in one burst and demands an answer to
// each; the harness dispatches them sequentially in M order, so
// "bind X then load X" inside a single burst is coherent: the binding
// lands before the load resolves.
export function asks(message: any) {
    return message.content.filter((block: any) => block.type === 'tool_use');
}

// The registry's store and its fetch, spoken as ordinary tool calls —
// and only these: recorded names never become tools themselves (a
// machine growing its own operation set is what no processor does and
// no silicon could freeze). lookup is ONE operation for instruction
// fetch and data load: for this model the two are one, because the
// model both reads the orders and performs them — what a body IS
// (orders or data) is decided by the reader, never declared. The pair
// splits the moment a second executor exists — one executor never needs
// the distinction — and it has: the computer (core/computer) brings
// exec — run #! code, return its OUTPUT — against lookup's SOURCE (Unix
// keeps exactly this pair: exec() vs read() over the same file).
//
// The names are chosen for the truth of their priors: `record` —
// fixing a fact or skill for the record, direction-unambiguous, and
// its negative is the honest refusal's own idiom ("no record of that");
// `lookup` — exact, by key, side-effect-free, and free of load's
// file-and-disk pull; `retire` — the control-plane truth (the name
// leaves the listing, every version stays reachable), where "forget"
// would promise an erasure the ratchet forbids.
export const recordTool = Object.freeze({
    name: 'record',
    description:
        'Record a text under a name in the registry — standing facts, decisions, ' +
        'reusable skills, tool bodies: what must outlive this episode. Recording an ' +
        'existing name binds the next version; old versions keep answering their pins. ' +
        'For media, pass file (an absolute path you produced on the computer) or ref ' +
        '(a "sha256:…" address you received here) instead of body.',
    input_schema: {
        type: 'object',
        properties: {
            name: {
                type: 'string',
                description: 'lowercase kebab-case name, e.g. "haiku-mode"',
            },
            body: {
                type: 'string',
                description: 'the full text; make its first line say what it is — that line is the header readers see first',
            },
            ref: {
                type: 'string',
                description: 'instead of body: the "sha256:…" address of a media item you RECEIVED in this conversation',
            },
            file: {
                type: 'string',
                description: 'instead of body: the absolute path of a media file you PRODUCED on the computer (image, audio, video, pdf) — recorded onto the blob plane and shown in the chat',
            },
        },
        required: ['name'],
    },
});

// The edit door — record's surgical sibling (the file-editor canon:
// exact-match replace, proven by every coding harness). Re-recording a
// long body to change one line makes the model RETYPE the rest — slow,
// token-hungry, and retyping is where bodies rot. edit
// speaks only the change; the machine merges and the merged body binds
// as the next version — the ratchet unchanged, the retyping gone. The
// parameter names keep the priors every model already has (old_string/
// new_string/replace_all — the harness dialect models are trained on).
export const editTool = Object.freeze({
    name: 'edit',
    description:
        'Change a recorded text precisely instead of retyping it: each old_string in ' +
        '`edits` is replaced by its new_string, in order, all-or-nothing, and the ' +
        'merged body binds as the name\'s next version. Text records only.',
    input_schema: {
        type: 'object',
        properties: {
            name: { type: 'string', description: 'the recorded name to edit' },
            edits: {
                type: 'array',
                description: 'the changes, in order — a single change is a one-element array',
                items: {
                    type: 'object',
                    properties: {
                        old_string: { type: 'string', description: 'the exact text to replace — verbatim from the body, unique unless replace_all' },
                        new_string: { type: 'string', description: 'the replacement text' },
                        replace_all: { type: 'boolean', description: 'replace every match instead of requiring a unique one' },
                    },
                    required: ['old_string', 'new_string'],
                },
            },
        },
        required: ['name', 'edits'],
    },
});

// The acquisition door — the name plane's store FROM THE WORLD, and
// the one place provenance is ever written: a VOLUME (a folder of
// record files — the registry's file form, the boot volume's own
// dialect) binds in ONE act, every member by content address, the
// volume name and digest stamped by the machine. record can install a
// volume file by file; it cannot STAMP — provenance is measurement and
// may not belong to the measured (§11) — and per-file binds leave a
// half-stood volume when a budget cuts between them. The language is
// the library's, the registry's own register continued: a volume is
// ACQUIRED into the collection, never "downloaded" or "unpacked".
export const acquireTool = Object.freeze({
    name: 'acquire',
    description:
        'Adopt a TREE from the world — a cloned repo, a skill folder, a package — WHOLE ' +
        'and VERBATIM, in one act: the machine reads root/file for every listed path, ' +
        'lands each on the content plane, and binds ONE name over the tree\'s manifest. ' +
        'Files keep their names, heads and neighbours — nothing is renamed or rewritten. ' +
        'READ EVERY FILE FIRST: an adopted text is followed and an adopted #! runs. ' +
        'After: lookup("volume/path") reads a member, exec(mount: ["volume"]) materializes ' +
        'the tree with siblings intact, record(name, ref) promotes a member that must ' +
        'stand as a name. Re-acquiring over a fresh pull binds the next version. ' +
        'lookup("volume-skill") teaches the flow.',
    input_schema: {
        type: 'object',
        properties: {
            volume: {
                type: 'string',
                description: 'the tree\'s ONE name on the shelf — lowercase kebab-case',
            },
            root: {
                type: 'string',
                description: 'the tree\'s base: an ABSOLUTE directory on the machine\'s disk (a session workspace checkout)',
            },
            files: {
                type: 'array',
                items: { type: 'string' },
                description: 'every member as a path RELATIVE to root, verbatim — these paths ARE the tree',
            },
        },
        required: ['volume', 'root', 'files'],
    },
});

// The retirement door — record's inverse on the control plane only. The
// data plane has no inverse (the ratchet), and the tool's language
// keeps that honest: "retire", never "delete" or "forget".
export const retireTool = Object.freeze({
    name: 'retire',
    description:
        'Retire a recorded name: it stops resolving and leaves the listing; nothing is ' +
        'erased — every version still answers lookup by an explicit pin, and recording ' +
        'the name again continues the version line. Names on active duty refuse.',
    input_schema: {
        type: 'object',
        properties: {
            name: { type: 'string', description: 'the recorded name to retire' },
        },
        required: ['name'],
    },
});

export const lookupTool = Object.freeze({
    name: 'lookup',
    description:
        'Look up the exact body recorded under a name — latest, or a pinned version. ' +
        'The machine views list what exists: "/registry" (recorded names), "/memory" ' +
        '(completed episodes), "/agents" (who runs), "/machine" (the machine itself).',
    input_schema: {
        type: 'object',
        properties: {
            name: { type: 'string', description: 'the recorded name to look up' },
            version: { type: 'integer', description: 'optional: pin a version; default latest' },
        },
        required: ['name'],
    },
});

// Dereference: extract the body a bind call for `name` carried onto a
// message. The address is EXACT: `use` names the tool_use block that
// spoke this version, so dereference is a lookup, never a scan-and-hope —
// two writes of one name in one burst are simply two versions, each
// pointing at its own block. A use-less binding is an archive dialect
// whose journals admitted at most one write of a name per message, so
// the first matching block IS that write — the aging reader, correct
// for the bytes it reads.
// Null when the message holds no such call (a dangling pointer — possible
// only if the address is wrong, which the bind paths prevent by
// construction). Two carriers, both READ BY FIELD off the model's OWN
// tool_use — no machine prose is ever parsed:
//
//   record  the body rides verbatim in input.body (the current 'record'
//           and the archived 'bind' — episodes replay under the
//           name they were spoken with, forever).
//   edit    the model spoke only the CHANGE (input.edits, structural on
//           this very tool_use); the merged body is a PURE DERIVATION from
//           the prior version and those edits, recomputed here via
//           applyEdits — never stored as prose. resolvePrior() yields the
//           prior version's body (the caller's own resolver, which owns the
//           version arithmetic); a lost base or a change that no longer
//           applies dereferences to null (dangling), exactly as a lost
//           carrier does.
//
// (One aging reader lives below, for the prose-carrier edit dialect:
// those bindings address the RESULT message — the machine's "[edited …]"
// answer — and that prose is the body's ONE home in those bytes. The
// archive is forever (§10) — the SEED_MARK law: old bytes replay
// forever, so their classifier lives forever too — gated to use-less
// bindings, never a fallback for new bytes.)
export function bindBody(message: any, name: any, resolvePrior: (() => any) | null = null, use: any = null) {
    if (!Array.isArray(message?.content)) return null;
    for (const block of message.content) {
        if (block.type !== 'tool_use' || block.input?.name !== name) continue;
        if (use !== null && block.id !== use) continue; // the exact block this version bound at
        if ((block.name === 'record' || block.name === 'bind') && typeof block.input.body === 'string') {
            return block.input.body;
        }
        if (block.name === 'edit' && Array.isArray(block.input.edits) && resolvePrior !== null) {
            const base = resolvePrior();
            if (base === null) return null;
            const merged = applyEdits(base, block.input.edits);
            return merged.ok ? (merged.value as { merged: string }).merged : null;
        }
    }
    // The aging reader for the prose-carrier edit dialect (§10): those
    // bindings address the RESULT message — a tool_result opening with the
    // machine's "[edited name…]" header, the merged body verbatim after
    // it — and that prose is the body's ONE home in those bytes. Use-less
    // bindings only: every bind written today addresses the model's own
    // tool_use above, so this can never shadow a live carrier.
    if (use === null) {
        for (const block of message.content) {
            if (block.type !== 'tool_result' || typeof block.content !== 'string') continue;
            const head = `[edited ${name}`;
            if (!block.content.startsWith(head)) continue;
            const boundary = block.content[head.length]; // the name ends here: "web" never claims "web-fetch"
            if (boundary !== '@' && boundary !== ' ') continue;
            const cut = block.content.indexOf(']\n');
            if (cut !== -1) return block.content.slice(cut + 2);
        }
    }
    return null;
}

