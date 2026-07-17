import { reply, refuser, cure } from './door.ts';
import { saidLifecycle } from './reconcile.ts';
import { knob } from './policy.ts';
import { nameProfile, danglingText, kebabize } from './names.ts';
import { wireName, frontmatter, declaresTool } from '../core/tools/index.ts';
import { toolWall, reservedName, entryStands } from './tools.ts';
import { view } from './views.ts';
import { recordTool, editTool, acquireTool, retireTool, lookupTool, applyEdits, isCode, afterHead, NAME_RULE, BUILTINS, treeManifest, treeOf } from '../core/registry/index.ts';
import { looksSecret, extractSecrets } from '../core/secret/index.ts';
import { ingestType, modality, mediaBlock, mediaLabel, textPlane, blobRef, blobHash, isBlobRef } from '../core/blob/index.ts';
import { shebangHint } from '../core/computer/index.ts';
import type { Door } from './door.ts';
import type { DoorCtx } from './ctx.ts';

// The credential scent's EVIDENCE — what matched, masked to a glance
// (four chars, never more): "looks like a credential" with no span
// sends the reader back through the whole body hunting for it, and a
// false alarm then costs a full re-verification cycle (observed live
// on a server body whose local session token smelled). The named span
// verifies in one look; the mask keeps the note itself from leaking.
function scentEvidence(text: any) {
    const found = extractSecrets(text)[0];
    if (found === undefined) return '';
    return ` (matched ${found.name !== null ? `${found.name}=` : ''}"${String(found.value).slice(0, 4)}…", masked)`;
}

// The Agent Skills lint, said at the act (the standard's own lenient
// stance: warn and load) — a head whose name disagrees with the
// record's, or a description past the 1024-char cap, still lands; the
// note names the drift where the skill is born, so it ports instead of
// stranding at export.
function headScents(name: string, head: any) {
    const named =
        typeof head?.name === 'string' && head.name !== name
            ? ` Note: its head names "${head.name}" while the record stands under "${name}" — the Agent Skills law wants them equal; lookups answer the record name alone.`
            : '';
    const long =
        typeof head?.description === 'string' && head.description.length > 1024
            ? ` Note: the head's description runs ${head.description.length} chars — the Agent Skills law caps it at 1024, and an index line copies it verbatim into every prompt that knows it.`
            : '';
    return `${named}${long}`;
}

// The name verdict — ONE cause per refusal (§5: two causes through one
// "and" read as two suspects, and the observed live miss diagnosed the
// wrong half — a mere underscore name was re-derived as "the registry
// refuses media" and bursts went to hashing bytes by hand). A shape
// miss carries the lawful spelling of the very name presented (the
// cure in one look); a reservation names the set that holds it. null
// means the name is lawful.
function nameRefusal(ctx: DoorCtx, name: any): string | null {
    if (typeof name !== 'string' || name.length === 0) return 'a name is required — lowercase kebab-case';
    if (!NAME_RULE.test(name)) {
        const lawful = kebabize(name);
        return `"${name}" is not kebab-case${lawful !== null ? cure(ctx, ` — "${lawful}" is`) : ' (lowercase a-z and 0-9, single hyphens between)'}`;
    }
    if (BUILTINS.has(name) || reservedName(name)) return `"${name}" names a machine operation and stays reserved${cure(ctx, ` — a suffix escapes it ("${name}-notes")`)}`;
    return null;
}

// The clock note of a NAMED ROLE — one author for record and edit:
// whose next burst reads the new version, said at the act that bound it.
// THE DESK rides here too (§17): when the FOREGROUND agent's own
// prompt just grew ears — new resident lines its prior version did not
// wear — the note names the law at the exact act: the desk is the
// prompt the USER talks to, and a pipeline wiring itself into it (the
// observed live shape, twice: the companion wearing a tracker's
// service and baking dispatch rules into its own head) turns the
// user's window into plumbing. A purpose-born listener is the shape;
// the desk wears a service only on the user's explicit ask.
function roleClock(ctx: DoorCtx, agent: any, name: string, binding: any = null) {
    if (name === agent.system) {
        const base = ' This name is your system prompt: the new version takes effect from your next burst.';
        if (binding === null || agent.id !== ctx.fg()) return base;
        const worn = (body: string | null): Set<string> =>
            new Set(
                (((body !== null ? (frontmatter(body) as any)?.tools : null) ?? []) as any[])
                    .filter((entry: any) => typeof entry === 'string' && entry.indexOf('/') > 0)
                    .map((entry: string) => entry.slice(0, entry.indexOf('/'))),
            );
        const prior = binding.version > 1 ? worn(ctx.resolve(ctx.registry.lookup(name, binding.version - 1))) : new Set<string>();
        const grew = [...worn(ctx.resolve(binding))].filter(server => !prior.has(server));
        return grew.length === 0
            ? base
            : base +
                  ` NOTE: this prompt — the one the USER talks to — just grew ears (${grew.join(', ')}).` +
                  cure(
                      ctx,
                      ' The desk stays the user\'s window, never a pipeline part: a service\'s ears belong on a purpose-born listener (record a type wearing them, spawn ONE life — lookup("fleet-skill")); wear them here only on the user\'s explicit ask.',
                  );
    }
    if (name === 'compact') return " This name is the machine's compaction projection: the next compaction runs the new version.";
    return '';
}

// The notes a bind answer carries — ONE reader for record and edit,
// over the exact body the act bound. The shebang scent is the shift-
// left twin of the credential one: an un-launchable #! first line is
// named at the record, before the first call spends a burst on a raw
// ENOENT. The STRAY-KIT scent: a tools: block in the BODY is prose —
// it dresses nobody, and the author who meant a kit must hear that
// here, not from a silent wire. The KIT note: a head declaring
// `tools:` scopes the wire of every agent that runs under this record
// as its prompt — said at the act, with the entries that answer
// nothing yet. The two doors' wording differences ride as knobs so
// neither restates the block.
function bindNotes(ctx: DoorCtx, body: string, wording: { kitClock?: string; kitSilent?: string } = {}) {
    const head = frontmatter(body);
    const shebang = shebangHint(afterHead(body));
    const silent = Array.isArray(head?.tools) ? head!.tools!.filter((entry: string) => !entryStands(ctx, entry)) : [];
    return {
        head,
        shell: shebang !== null ? ` Note: ${shebang}.` : '',
        stray:
            !Array.isArray(head?.tools) && /^tools:\s*$/m.test(afterHead(body))
                ? ` Note: a "tools:" block sits in the BODY — outside the frontmatter head it is prose and dresses nobody${cure(ctx, '; the kit lives between the --- fences at the top')}.`
                : '',
        kit: Array.isArray(head?.tools)
            ? ` Its head declares a KIT: an agent under this prompt carries exactly ${head!.tools!.length} tool entr${head!.tools!.length === 1 ? 'y' : 'ies'} beside the fifteen operations${wording.kitClock ?? ''}${silent.length > 0 ? ` (${silent.join(', ')} answer${silent.length === 1 ? 's' : ''} nothing yet${wording.kitSilent ?? ''})` : ''}.`
            : '',
    };
}

// The registry doors — the name plane's five operations: record (store),
// edit (the surgical store), acquire (the store from the world — a
// volume whole, provenance stamped), retire (the control-plane
// inverse), lookup (the one fetch). Writes need no per-round wall:
// every bind addresses the model's OWN tool_use block (`use` beside
// `seq`) or the content plane (a hash cannot collide with itself), so
// two writes of one name in one round are two versions in emission
// order, each dereferencing its own address.

export const recordDoor: Door = {
    tool: recordTool,
    async handle(ctx: DoorCtx, agent: any, ask: any, clipped: boolean) {
        const answer = (text: any) => reply(ask, text);
        const refuse = refuser(ctx, agent, ask, 'bind-refused');
        const { name, body, ref } = ask.input ?? {};
        // The running-text wall: a name that IS any OTHER live agent's
        // system prompt is running text — a write would swap who that
        // agent is from its very next burst (S resolves at every
        // boundary), which is exactly the escalation path an injected
        // sibling would ride: one compromised context rewriting every
        // other's self. Sharing the name grants nothing: with siblings
        // of your own type alive, "self-modification" rewrites THEIR
        // selves too — your system name is yours to edit only while you
        // ALONE run under it. The way through is said, not just the
        // wall: ask the agent, end the sharers, or fork the text.
        const running =
            typeof name === 'string'
                ? [...ctx.agents.values()].find((sibling: any) => sibling.system === name && sibling.id !== agent.id)
                : undefined;
        if (running !== undefined) {
            const shared = name === agent.system;
            return refuse(
                name,
                `[record refused: "${name}" is agent ${running.id}'s LIVE system prompt — running text: a write would swap who that agent is from its very next burst.${shared ? ' You run under it too, but a self shared with a live sibling is not yours alone to rewrite.' : ''}${cure(ctx, ` ${shared ? `the whole swap in three acts — kill(${running.id}), record this same name, spawn afresh (a text nobody runs under is yours to write); or record under a NEW name and spawn that.` : `post(${running.id}, …) to ask it to rewrite itself; or the whole swap in three acts — kill(${running.id}), record this same name, spawn afresh; or record under a NEW name and spawn that.`}`)}]`,
            );
        }
        // THE TREE WALL — a name that holds a VOLUME manifest is the
        // tree's one address: a record over it HIDES the manifest
        // (lookup answers the new text; the members go unlisted while
        // still resolving) — the observed failure recorded install
        // notes over a fresh install and paid a retire/re-acquire
        // dance to undo it. Notes ride their own name; acquire
        // continues this line; a deliberate replacement is the two-act
        // retire-then-record — intent explicit, nothing lost either
        // way (the ratchet keeps every version). Only the manifest
        // itself is walled (binding.volume === its own name): a boot
        // volume's MEMBERS bind unstamped and stay writable — init is
        // still yours to edit.
        const tree = typeof name === 'string' ? ctx.registry.lookup(name) : null;
        if (tree !== null && tree.volume === name) {
            return refuse(
                name,
                `[record refused: "${name}" is a VOLUME — this name holds the tree's manifest, and a record over it would hide the tree while its members still stand.${cure(ctx, ` Notes ride their own name (record("${name}-notes", …)); a fresh pull re-acquires under this same name; a deliberate replacement is retire("${name}"), then record.`)}]`,
            );
        }
        // The shelf wall (§11.1): at most ARTIFACTS recorded NAMES — a
        // record loop must hit words, never an unbounded registry. A
        // re-record of a standing name is a new version, not a new name,
        // and rides free; retire() is the way back under. 0 disarms.
        const shelf = knob(ctx.policy, 'ARTIFACTS');
        if (shelf > 0 && typeof name === 'string' && !ctx.registry.lookup(name) && ctx.registry.names.length >= shelf) {
            return refuse(name, `[record refused: ${ctx.registry.names.length} names stand — the ARTIFACTS wall${cure(ctx, '; retire(name) what this machine has outgrown, or re-record an existing name')}]`);
        }
        // record-by-reference: naming media the model cannot speak
        // into a call — the ref is the address it SAW (the label a
        // dehydration leaves next to every media block). The
        // pointer lands on the content plane; the body already
        // lives in the blob plane, once.
        if (typeof ref === 'string' && ref.length > 0) {
            const bad = nameRefusal(ctx, name);
            if (bad !== null) {
                return refuse(name, `[record refused: ${bad}]`);
            }
            // canonical at the naming act: a bare 64-hex (a manifest line
            // re-typed without its prefix) binds as sha256:<hex> — one
            // spelling on the plane, or isBlobRef/mount fracture on it
            const canonical = !isBlobRef(ref) && /^[0-9a-f]{64}$/.test(ref) ? blobRef(ref) : ref;
            const held = await ctx.store?.get(canonical);
            if (held == null) {
                return refuse(name, `[record refused: the blob plane does not hold "${ref}" — a ref must be an address from THIS conversation (a letter you received).${cure(ctx, ' For media YOU produced on the computer, do not hash it yourself: pass record(name, file: "/abs/path") and the machine lifts the bytes onto the plane for you.')}]`);
            }
            // the media_type rides on the ref block already in some
            // context — re-read through the ingest rule with the bytes in
            // hand: a block that compacted away (or landed under
            // octet-stream ignorance) still types honestly at naming
            const seen = agent.m
                .read()
                .flatMap((message: any) => (Array.isArray(message.content) ? message.content : []))
                .find((block: any) => block.ref === canonical);
            const media_type = ingestType(seen?.media_type, held);
            // a text/* ref becomes a TEXT record by content address — its
            // body rides as the bind's carrier so resolve answers from RAM
            const carrier = textPlane(media_type) ? Buffer.from(held, 'base64').toString('utf8') : null;
            const binding = ctx.bind(name, { blob: canonical, media_type, by: agent.id }, carrier);
            ctx.on('bind', { agent: agent.id, binding, code: false, tokens: 0 });
            // A media name has exactly TWO consumptions — SEE it (lookup)
            // and USE it as a file (mount) — and every answer that lands
            // one names both: a success naming only one edge is a dead
            // end no refusal can catch (the model turned RIGHT), and the
            // observed exit from it is a disk hunt for bytes no path
            // holds. Refusals teach the wrong turns; successes must
            // teach the road on.
            return answer(
                carrier !== null
                    ? `[recorded ${name}@v${binding.version} — text by content address${cure(ctx, ': lookup brings it back into the conversation')}]`
                    : `[recorded ${name}@v${binding.version} — media (${binding.media_type})${cure(ctx, `: lookup("${name}") shows it to you; as a FILE: exec(mount: ["${name}"], command: "cp mnt/${name} /abs/destination") — mnt/ lives in the call's own cwd, never cd first`)}]`,
            );
        }
        // record-by-file: naming media the model PRODUCED — a file on the
        // computer (a rendered image, a synthesized audio, a clipped video).
        // The OUTPUT twin of record-by-ref: `ref` names bytes already on the
        // plane (a letter the model SAW), `file` lifts bytes the model MADE
        // onto the plane for the first time. The computer reads them (out of
        // band from a call's output budget), the door types them (the declared
        // extension, confirmed or overridden by the bytes' own magic), and the
        // answer carries the media LABEL so a "show it in chat" lands in one
        // step — the artifact named and kept, not re-perceived by the model
        // (lookup does that, on demand, at the modality row's cost).
        const file = ask.input?.file;
        if (typeof file === 'string' && file.length > 0) {
            // The ref knob's refusal above redirects a produced file to
            // file:; this is its twin: a content ADDRESS in the file slot
            // is the wrong turn an upload's label invites (the label says
            // sha256:…, file: wants a disk path). The bytes already live
            // on the blob plane — the cure is the other knob or the mount
            // door, and computer.read would only teach a disk hunt that
            // finds nothing.
            if (isBlobRef(file) || /^[0-9a-f]{64}$/.test(file)) {
                const address = isBlobRef(file) ? file : blobRef(file);
                return refuse(
                    name,
                    `[record refused: "${file}" is a content ADDRESS, not a file path — those bytes already live on the blob plane.${cure(ctx, ` To name them: record(name, ref: "${address}"). To use them as a FILE on the computer: exec(mount: ["${address}"], command: "cp mnt/${blobHash(address)} /abs/destination") — the blob lands at mnt/${blobHash(address)} in the call's OWN cwd for that call alone${typeof ctx.computer?.cas === 'string' ? `, and stands read-only at ${ctx.computer.cas}/${String(address).replace(':', '-')} from then on` : ''}; keep the source relative, make the destination absolute, and never cd first. Never hunt the disk for unmounted blobs: no other path holds them.`)}]`,
                );
            }
            const bad = nameRefusal(ctx, name);
            if (bad !== null) {
                return refuse(name, `[record refused: ${bad}]`);
            }
            if (typeof ctx.store?.put !== 'function') {
                return answer('[record refused: no archive mounted — a media file needs the blob plane (STORE) to hold its bytes]');
            }
            if (typeof ctx.computer?.read !== 'function') {
                return answer(`[record refused: this computer cannot read files back${cure(ctx, ' — record(name, file) needs a computer that can (the host computer does)')}]`);
            }
            const got = await ctx.computer.read(file);
            if (got === null || 'error' in got) {
                // The cause, quoted (§5): "nothing there", "a directory",
                // "past the cap" and "outside the disk" are different
                // mistakes with different cures — a conflated refusal
                // breeds a confabulated rule ("that directory is banned").
                const why = got !== null && 'error' in got ? got.error : 'the computer could not read it';
                return refuse(
                    name,
                    `[record refused: could not read "${file}" — ${why}.${cure(ctx, ` Exec(command: "ls -la <its directory>") shows what actually stands there; a session workspace under the machine's disk is the right home to write a file first (/machine's computer line says where that disk is).`)}]`,
                );
            }
            // ingest verification (the plane's one rule, core/blob
            // ingestType): the bytes' magic wins over the declared
            // extension, and octet-stream ignorance lifts to text when
            // the bytes read as text — a #! server written to disk
            // records as a RUNNABLE text, not an opaque blob.
            const media_type = ingestType(got.media_type, got.data);
            const ref = await ctx.store.put(got.data, media_type);
            // a text file lands as a TEXT record by content address —
            // the body rides as the bind's carrier (resolve answers RAM)
            const text = textPlane(media_type) ? Buffer.from(got.data, 'base64').toString('utf8') : null;
            const binding = ctx.bind(name, { blob: ref, media_type, by: agent.id }, text);
            ctx.on('bind', { agent: agent.id, binding, code: text !== null && isCode(text), tokens: text !== null ? ctx.meter.tokens(text) : 0 });
            if (text !== null) {
                const dropped = typeof body === 'string' && body.length > 0 ? ' (the text body was ignored — the file IS the body)' : '';
                const moved = await ctx.reconcile(name);
                return answer(`[recorded ${name}@v${binding.version} — text by content address (${media_type}), from ${file}; lookup("${name}") reads it back${dropped}${saidLifecycle(ctx, moved)}]`);
            }
            // the media label rides in the ANSWER TEXT — the chat renders it
            // right here (feed.ts reads the label off the tool_result), so the
            // user sees the picture/audio/video without a follow-up lookup.
            // a media record holds bytes, not text — if a body rode along, it
            // was dropped; say so rather than swallow it silently.
            const dropped = typeof body === 'string' && body.length > 0 ? ' (the text body was ignored — a media record holds bytes; put any caption in the chat instead)' : '';
            return answer(`[recorded ${name}@v${binding.version} — ${media_type}, from ${file}; shown below, and lookup("${name}") brings it into the model's view${dropped}]\n${mediaLabel(modality(media_type).kind, ref, media_type)}`);
        }
        if (typeof name !== 'string' || typeof body !== 'string' || body.length === 0) {
            if (!clipped) {
                // Not the budget's doing: the call arrived whole and
                // still lacks its arguments.
                return refuse(name, `[record failed: name and body are both required${cure(ctx, ' — a lowercase kebab-case name and a non-empty body')}]`);
            }
            ctx.on('bind-cut', { agent: agent.id, name: typeof name === 'string' ? name : null });
            const budget = ctx.model!.budget; // clipped === true proves a model stands: the budget that cut is its
            return answer(
                `[record${typeof name === 'string' ? ` of "${name}"` : ''} failed: the burst budget ` +
                    `(${budget} tokens) cut the call before the body finished. Retrying the same ` +
                    `record will be cut the same way.` +
                    cure(
                        ctx,
                        ` Two ways that fit: write the body to a FILE on the ` +
                            `computer first (exec, appending across calls if long), then record(name, file: "/abs/path") ` +
                            `— a text file lands whole, as text; or emit the call with NO text before it and keep the ` +
                            `body under ~${Math.floor((budget * 3) / 4)} tokens, growing it later by recording again ` +
                            '(each record is a new version; nothing is lost).',
                    ) +
                    ']',
            );
        }
        // The reservation is TWO sets, each honestly scoped: reservedName —
        // the LIVE operation set, derived from the door table itself
        // (machine/tools.ts); BUILTINS — retired operation names
        // (bind/load/unbind) core keeps reserved: old journals still
        // carry them. The verdict names the ONE cause that fired.
        const bad = nameRefusal(ctx, name);
        if (bad !== null) {
            return refuse(name, `[record refused: ${bad}]`);
        }
        // The width wall (machine/tools.ts toolWall). TOOLNESS IS CONTENT:
        // a body whose head declares an inputSchema stands on
        // the wire from the next burst — so THIS act is where the TOOLS
        // width has its authority; a write that would declare one tool
        // past the dial refuses whole, nothing binds.
        const width = toolWall(ctx, name, body);
        if (width !== null) {
            return refuse(name, `[record refused: ${width}]`);
        }
        // The body is already in this agent's M: it rode in this
        // very tool_use block, which burst() appended verbatim. The
        // binding points there — the message's trajectory coordinate
        // (immutable for its life: no compaction, swap or segmentation
        // ever moves it) PLUS this very ask's tool_use id, so the
        // pointer names the block, not merely the message.
        const binding = ctx.bind(name, {
            seq: agent.m.seq(agent.m.read().length - 1),
            use: ask.id,
            by: agent.id,
        }, agent.m.read().at(-1));
        ctx.on('bind', { agent: agent.id, binding, code: isCode(body), tokens: ctx.meter.tokens(body) });
        // Named roles outside the registry, and the model is told exactly
        // when a rebind of them lands: the agent's own system ref
        // (changes who the agent is) and the machine's compaction
        // projection (its first skill) — one clock: the next burst / the
        // next run reads the new version.
        const clock = roleClock(ctx, agent, name, binding);
        // The credential scent (core/secret) — an honest fact at the
        // moment it matters, never a wall: the record LANDED, and the
        // machine says what that means for a secret (the trajectory is
        // forever, §10) and where secrets actually live.
        const scent = looksSecret(body)
            ? ` Note: this body looks like it carries a credential${scentEvidence(body)} — the record and the journal keep it FOREVER.${cure(ctx, ' A REAL secret belongs on the operator keyring (lookup "/machine" lists its names; they ride every call\'s env) — retire this name and ask the user to provision it there; a false alarm (a local session token, an example value) needs nothing.')}`
            : '';
        // The notes ride the answer (bindNotes — the shebang scent, the
        // stray-kit scent, the kit declaration; record's wording names
        // what a dormant entry waits for).
        const { head, shell, stray, kit } = bindNotes(ctx, body, { kitSilent: ' — silent until recorded, or until the resident stands' });
        // The declaration, SAID at the act (TOOLNESS IS CONTENT): a body
        // whose head declares an inputSchema stands on the wire from the
        // next burst; recording IS the promotion. The answer teaches the
        // wire spelling and nothing else — a lane a wall will refuse
        // must never be the first thing read. A schema that does not
        // read is named here too, as a note: the record lands, the tool
        // stands permissive until it is fixed.
        const kind = declaresTool(head)
            ? ` — a TOOL: it exists, and stands on a wire once a prompt's kit lists it${cure(ctx, ` (a "- ${name}" line under tools: in the head of your own prompt dresses YOU, from your next burst)`)}; its ${isCode(body) ? '#! body RUNS on the computer' : 'text body RETURNS, rendered'}`
            : isCode(body)
              ? ` — code${cure(ctx, ': exec(name) runs it, and commands find it on PATH by that bare name (the body lives on the registry, never on the disk)')}`
              : ` — text${cure(ctx, ': lookup(name) brings it back')}`;
        const fault = head?.error !== undefined ? ` Note: its frontmatter head ${head.error}.` : '';
        // The demand boundary: a record can move a kit (a prompt's head
        // rewritten) or repair a worn server's body — the reconciler
        // runs here, and its moves ride this answer (machine/reconcile.ts).
        const moved = await ctx.reconcile(name);
        return answer(`[recorded ${name}@v${binding.version}${kind}.${clock}${scent}${shell}${kit}${fault}${headScents(name, head)}${stray}${saidLifecycle(ctx, moved)}]`);
    },
};

// The edit door — record's surgical sibling (the file-editor
// canon: exact-match replace, unique or replace_all), and its
// TWIN at the bind: the binding points at the model's OWN edit
// tool_use (this burst's message, already on M — the coordinate
// record binds at too), and the merged body is a PURE DERIVATION
// from the prior version and input.edits, recomputed at resolve
// (core/registry bindBody + applyEdits). So the invariant holds by
// construction, not by prose: only logged text executes, and what
// executes is the change the model logged, replayed over the base
// it names — nothing merged is stored, so nothing merged can drift.
// The merge still runs HERE — the door validates the change and
// shows the model the result — but the door's answer is pure
// display, free to change.
export const editDoor: Door = {
    tool: editTool,
    async handle(ctx: DoorCtx, agent: any, ask: any, clipped: boolean) {
        const answer = (text: any) => reply(ask, text);
        const refuse = refuser(ctx, agent, ask, 'bind-refused');
        const { name, edits } = ask.input ?? {};
        // ONE form, the reference's own (its multi-edit dialect):
        // an ordered array of changes — a single change is a batch
        // of one. One call binds ONE new version however many
        // edits ride it — all-or-nothing, so a half-applied merge
        // can never bind.
        const whole =
            typeof name === 'string' &&
            Array.isArray(edits) &&
            edits.length > 0 &&
            edits.every(
                (change: any) =>
                    change !== null &&
                    typeof change === 'object' &&
                    typeof change.old_string === 'string' &&
                    change.old_string.length > 0 &&
                    typeof change.new_string === 'string',
            );
        if (!whole) {
            if (clipped) {
                ctx.on('bind-cut', { agent: agent.id, name: typeof name === 'string' ? name : null });
                return answer(
                    '[edit failed: the burst budget cut the call before its arguments finished.' +
                        cure(
                            ctx,
                            ' Emit the call with NO text before it, and quote only enough of the body to be unique — edit is for small exact changes, not for retyping.',
                        ) +
                        ']',
                );
            }
            return refuse(
                name,
                `[edit failed: the shape is edit(name, edits: [{old_string, new_string, replace_all?}, …])${
                    ask.input?.file !== undefined
                        ? cure(ctx, ' — and a `file` operand marks the likely slip: edit rewrites REGISTRY records by name; a DISK file is file-edit\'s business')
                        : cure(ctx, ' — a single change is a one-element array; every old_string non-empty')
                }]`,
            );
        }
        const current = ctx.registry.lookup(name);
        if (!current) {
            // A TREE MEMBER asked by its "volume/path" spelling is the
            // likeliest miss with a '/' in it — and "nothing recorded"
            // sends the model re-recording upstream bytes. Name the two
            // real paths instead (§14: adopted bytes stay upstream's; a
            // local change is a promotion or a materialized copy).
            const cut = name.indexOf('/');
            const volume = cut > 0 ? ctx.registry.lookup(name.slice(0, cut)) : null;
            if (volume !== null && volume.volume) {
                const tree = name.slice(0, cut);
                return refuse(
                    name,
                    `[edit failed: "${name}" is a tree MEMBER, not a record — adopted bytes stay upstream's, and lookup reads them but never rewrites them.${cure(ctx, ` To change what RUNS: materialize the tree into a workspace (exec(mount: ["${tree}"], command: "cp -r mnt/${tree} <dest>")) and edit the file on disk. To stand a member as an editable NAME: record(<new-name>, ref: <its sha256 from lookup("${tree}")>) — a promotion; then edit that name.`)}]`,
                );
            }
            // A STANDING RESIDENT's name with no record behind it — the
            // likeliest edit target after a model authored a site as
            // FILES: the cure is the disk, and "record(name, body)
            // creates" would only shadow the standing name (§7: the
            // refusal names the real cure, or it breeds the wrong act).
            const standing = ctx.residents.get(name);
            if (standing !== undefined) {
                return refuse(
                    name,
                    standing.wire === 'lines'
                        ? `[edit failed: "${name}" is a standing SERVICE, not a record — its files live on the disk${standing.cwd ? ` (cwd ${standing.cwd})` : ''}${cure(ctx, `: rewrite them with exec (a file server serves the new bytes; a live-reloading server also refreshes the user's open page — lookup("service-skill")). Its command is not editable either: connect("${name}", stop: true), then connect anew`)}.]`
                        : `[edit failed: "${name}" is a standing resident, not a record${cure(ctx, ` — ${standing.version != null ? `edit the record it was stood from and restart it (connect("${name}", stop: true), then connect again)` : 'a remote server has no local text to edit'}`)}.]`,
                );
            }
            // A PATH-shaped name is a plane confusion, not a typo — the
            // ecosystem prior reads "edit" as the file editor, and the
            // observed miss is a disk path fed here whole. The refusal
            // names the plane and the real hands (file-edit is worn from
            // init's own head), or the model burns a burst per miss.
            if (name.startsWith('/') || name.includes('/')) {
                return refuse(
                    name,
                    `[edit failed: "${name}" is a PATH, not a recorded name — edit(name) speaks the registry's name plane alone.${cure(ctx, ` A file on the computer's disk is file-edit's to change (exact old_string/new_string, replace_all for every match) and exec's to read; a tree member is read by lookup("volume/path") once its volume stands`)}]`,
                );
            }
            return refuse(name, `[edit failed: nothing recorded under "${name}"${cure(ctx, ' — lookup("/registry") lists what exists; record(name, body) creates')}]`);
        }
        // THE TREE WALL — record's twin at this door: the manifest is
        // machine-authored MEASUREMENT (paths and content addresses),
        // and an edit over it would corrupt the measurement and hide
        // the tree at once. Adopted bytes stay upstream's (§14): what
        // RUNS changes in a materialized workspace, a member that must
        // stand alone is promoted to its own editable name.
        if (current.volume === name) {
            return refuse(
                name,
                `[edit refused: "${name}" is a VOLUME — this name holds the tree's machine-authored manifest (paths and content addresses), not a text to edit.${cure(ctx, ` To change what RUNS: materialize the tree (exec(mount: ["${name}"], command: "cp -r mnt/${name} <dest>")) and edit on disk; to stand a member as an editable NAME: record(<new-name>, ref: <its sha256 from lookup("${name}")>); a fresh pull re-acquires under this same name.`)}]`,
            );
        }
        // A reserved operation name can only pre-exist here as an old
        // archive's record (record refuses them at the write); an edit
        // would grow that line — refuse, and name the way out.
        if (reservedName(name)) {
            return refuse(name, `[edit refused: "${name}" is an operation name — its record is a drift-era artifact${cure(ctx, '; retire(name) lets it wither (versions keep answering pins)')}]`);
        }
        // The running-text wall — record's exact twin: any OTHER live
        // agent's system prompt is not writable; your own is, while you
        // ALONE run under it (a shared self is not yours to rewrite).
        const running = [...ctx.agents.values()].find((sibling: any) => sibling.system === name && sibling.id !== agent.id);
        if (running !== undefined) {
            const shared = name === agent.system;
            return refuse(
                name,
                `[edit refused: "${name}" is agent ${running.id}'s LIVE system prompt — running text: a write would swap who that agent is from its very next burst.${shared ? ' You run under it too, but a self shared with a live sibling is not yours alone to rewrite.' : ''}${cure(ctx, ` ${shared ? `the whole swap in three acts — kill(${running.id}), record this same name, spawn afresh (a text nobody runs under is yours to write); or record under a NEW name and spawn that.` : `post(${running.id}, …) to ask it to rewrite itself; or the whole swap in three acts — kill(${running.id}), record this same name, spawn afresh; or record under a NEW name and spawn that.`}`)}]`,
            );
        }
        // media only — a content-plane TEXT (an acquired record) edits
        // like any body: the merged version binds positionally and the
        // volume claim drops, which is exactly the local-work signal.
        if (current.blob && !textPlane(current.media_type)) {
            return refuse(name, `[edit refused: "${name}" is a media record (${current.media_type}) — text edits do not apply${cure(ctx, '; record(name, ref) records a new version by address')}]`);
        }
        const body = ctx.read(name);
        if (body === null) {
            return refuse(
                name,
                `[edit failed: ${name}@v${current.version} is dangling — the trajectory no longer carries its body.${cure(ctx, ' record(name, body) starts the next version whole.')}]`,
            );
        }
        // The merge itself is core mechanism (applyEdits): applied in
        // ORDER, each against the result of the previous, with its two
        // guards. Any wall refuses the WHOLE call: nothing binds, and
        // this door phrases which edit missed and why.
        const merge = applyEdits(body, edits);
        if (!merge.ok) {
            ctx.on('bind-refused', { agent: agent.id, name });
            const { code, detail } = (merge as { ok: false; error: { code: string; detail: any } }).error;
            const where = detail.of === 1 ? 'old_string' : `edits[${detail.index + 1} of ${detail.of}]: old_string`;
            if (code === 'nested') {
                return answer(
                    `[edit refused: ${where} lies inside an earlier edit's new_string — it would re-edit the edit, not the body.${cure(ctx, ' Reorder the edits or quote from the recorded text.')}]`,
                );
            }
            if (code === 'missing') {
                // The recovery overlay: the body's nearest verbatim
                // region, line-numbered FOR DISPLAY only — the model's
                // usual miss is quoting its own code from the
                // conversation, where the glass re-rendered the
                // whitespace. Copying the anchor from HERE
                // lands the retry in one shot.
                const near = detail.near;
                const shown = near === null ? [] : near.lines.slice(0, 12);
                const overlay =
                    near === null
                        ? ''
                        : ` The nearest region reads VERBATIM below — the "N│" line numbers are a display overlay, NOT part of the body; copy the anchor from this text, not from the conversation:\n` +
                          shown.map((line: string, at: number) => `${String(near.start + at).padStart(4)}│${line}`).join('\n') +
                          (near.lines.length > shown.length ? `\n   …│(${near.lines.length - shown.length} more line(s) — lookup("${name}") for the rest)` : '') +
                          '\n';
                return answer(
                    `[edit failed: ${where} not found in ${name}@v${current.version}${detail.index > 0 ? ' (after the earlier edits applied)' : ''} — it must match EXACTLY, whitespace included.${cure(ctx, `${overlay}lookup("${name}") re-reads the whole body verbatim.`)} Nothing was changed.]`,
                );
            }
            if (code === 'ambiguous') {
                const lines = Array.isArray(detail.lines) ? detail.lines : [];
                const at = lines.length > 0 ? ` (at line${lines.length === 1 ? '' : 's'} ${lines.slice(0, 8).join(', ')}${lines.length > 8 ? ', …' : ''})` : '';
                return answer(
                    `[edit refused: ${where} matches ${detail.count} places in ${name}@v${current.version}${at}${cure(ctx, ` — quote more surrounding context to pin exactly one, or pass replace_all: true to change all ${detail.count}.`)} Nothing was changed.]`,
                );
            }
            return answer(`[edit refused: ${where} equals its new_string — the change changes nothing. Nothing was changed.]`);
        }
        const { merged, replaced } = merge.value;
        // The width wall runs over the MERGED body — the exact text the
        // bind would make current (record's twin above, content-read the
        // same way): an edit whose head would declare one tool past the
        // TOOLS dial refuses whole, nothing binds.
        const width = toolWall(ctx, name, merged);
        if (width !== null) {
            return refuse(name, `[edit refused: ${width}. Nothing was changed.]`);
        }
        // The bind — synchronous, record's exact twin: the pointer is this
        // burst's message (the model's edit tool_use, holding input.edits),
        // so resolution recomputes the merged body from the prior version and
        // the change (bindBody). No deferred rider, no coordinate arithmetic:
        // the carrier already exists. The shebang scent rides here as at
        // record — a merge can PRODUCE an un-launchable #! (an edit to the #!
        // first line).
        const binding = ctx.bind(name, { seq: agent.m.seq(agent.m.read().length - 1), use: ask.id, by: agent.id }, agent.m.read().at(-1));
        ctx.on('bind', { agent: agent.id, binding, code: isCode(merged), tokens: ctx.meter.tokens(merged) });
        const clock = roleClock(ctx, agent, name, binding);
        // The notes ride the answer (bindNotes — record's twin over the
        // MERGED body: a merge can produce an un-launchable #!, and an
        // edited kit speaks from the next burst).
        const { head: mergedHead, shell, stray, kit } = bindNotes(ctx, merged, { kitClock: ', from its next burst' });
        // A STANDING resident keeps the body it was born with — an edit
        // never restarts it. Said where the edit lands, or the model
        // calls the old process and reads its unchanged answers as "the
        // edit did not take".
        const stands = ctx.residents.get(name);
        const resident =
            stands !== undefined
                ? stands.wire === 'lines'
                    ? ` This name also STANDS as a service — the standing process runs its own command, untouched by this record${cure(ctx, `; connect("${name}", stop: true) ends it`)}.`
                    : ` This name STANDS as a resident${stands.version != null ? ` on v${stands.version}` : ''} — the running process keeps its old body${cure(ctx, `; connect("${name}", stop: true) then connect("${name}") relaunches it onto v${binding.version}`)}.`
                : '';
        // The tool clock — an edit moves the wire exactly as a record
        // does (toolness is content): a head that now declares speaks
        // from the next burst, a head that stopped declaring leaves it.
        const tool = declaresTool(mergedHead) ? ` Its head declares a tool: every wire whose kit wears ${wireName(name)}(…) speaks the NEW version from its next burst; its ${isCode(merged) ? '#! body RUNS on the computer' : 'text body RETURNS, rendered'}.` : '';
        // The answer is pure DISPLAY — the model sees what it made (so it
        // can cite name@vN and read the new body), but nothing dereferences
        // this text: the body's one home is the change on the log.
        // The demand boundary: an edit is how a kit line lands or leaves
        // — the reconciler stands what just got worn and stops what just
        // lost its last wearer, and the answer names both moves.
        const moved = await ctx.reconcile(name);
        return answer(
            `[edited ${binding.name}@v${binding.version} — replaced ${replaced === 1 ? '1 occurrence' : `${replaced} occurrences`}${edits.length > 1 ? ` across ${edits.length} edits` : ''}; the body below is the new version.${clock}${shell}${resident}${tool}${kit}${headScents(name, mergedHead)}${stray}${saidLifecycle(ctx, moved)}]\n${merged}`,
        );
    },
};

// The acquisition — the name plane's store FROM THE WORLD, all-or-
// nothing, and the one writer of provenance. A volume (a folder of
// record files — the registry's file form, the boot volume's own
// dialect run at runtime) binds in ONE act: the machine reads each
// file off the computer, lands its bytes on the content plane (the
// digest IS the identity — the world's text is content, the model's
// text is an act), and binds every member with the volume name
// stamped on the binding. The stamp is the mechanism's whole reason
// (§11: provenance is measurement and may not belong to the measured
// — record can install, only the machine can STAMP), and the single
// synchronous bind pass is the atomicity (no boundary a budget cut
// can split into a half-stood volume). Every wall runs over the WHOLE
// volume BEFORE the first bind: one refused member refuses everything,
// in words, and nothing lands.
export const acquireDoor: Door = {
    tool: acquireTool,
    async handle(ctx: DoorCtx, agent: any, ask: any, clipped: boolean) {
        const answer = (text: any) => reply(ask, text);
        const refused = refuser(ctx, agent, ask, 'bind-refused');
        const { volume, root, files } = ask.input ?? {};
        const whole =
            typeof volume === 'string' &&
            typeof root === 'string' &&
            root.startsWith('/') &&
            Array.isArray(files) &&
            files.length > 0 &&
            files.every((file: any) => typeof file === 'string' && file.length > 0);
        if (!whole) {
            if (clipped) {
                return refused(volume, `[acquire failed: the burst budget cut the call before its arguments finished.${cure(ctx, ' Emit the call with NO text before it — the operands are a name, a root and relative paths, they fit.')}]`);
            }
            return refused(volume, `[acquire failed: the shape is acquire(volume, root: "/abs/dir", files: ["relative/path", …])${cure(ctx, ' — ONE name over the whole tree; files are paths RELATIVE to root, verbatim')}]`);
        }
        if (!NAME_RULE.test(volume)) {
            const lawful = kebabize(volume);
            return refused(volume, `[acquire refused: "${volume}" is not kebab-case${lawful !== null ? cure(ctx, ` — "${lawful}" is`) : ''} — a volume name is lowercase kebab-case, like any name]`);
        }
        if (typeof ctx.store?.put !== 'function') {
            return answer('[acquire refused: no archive mounted — a tree binds by content and needs the blob plane (STORE) to hold its bytes]');
        }
        if (typeof ctx.computer?.read !== 'function') {
            return answer('[acquire refused: this computer cannot read files back — acquire needs a computer that can]');
        }
        const refuse = (why: string) => refused(volume, `[acquire refused: ${why} — nothing was bound; the tree lands whole or not at all]`);
        // The ONE name's walls, before any read: reservations, the
        // running-text wall, ownership (a tree never eats local work or
        // another volume's name — the supply-chain wall, now over a
        // single name), the shelf.
        if (BUILTINS.has(volume) || reservedName(volume)) return refuse(`"${volume}" is a reserved name`);
        // The running-text wall, acquire's form: any OTHER live agent's
        // system (a shared own name included) is never overwritten.
        const running = [...ctx.agents.values()].find((sibling: any) => sibling.system === volume && sibling.id !== agent.id);
        if (running !== undefined) return refuse(`"${volume}" is agent ${running.id}'s LIVE system prompt — running text is never overwritten from outside${volume === agent.system ? ' (you run under it too — a shared self is not yours alone to rewrite)' : ''}`);
        const current = ctx.registry.lookup(volume);
        if (current && current.volume !== volume) {
            return refuse(`"${volume}" already stands as ${current.volume ? `volume "${current.volume}"'s member` : 'local work'}${cure(ctx, ` — retire(${volume}) first if replacing it is deliberate, or pick another name`)}`);
        }
        const shelf = knob(ctx.policy, 'ARTIFACTS');
        if (shelf > 0 && !current && ctx.registry.names.length >= shelf) {
            return refuse(`${ctx.registry.names.length} names stand — the ARTIFACTS wall (${shelf})${cure(ctx, '; retire what this machine has outgrown')}`);
        }
        // The paths' walls: RELATIVE, inside the tree, no duplicates —
        // what lands here is what mount later writes under mnt/, so an
        // escape refused now is an escape that can never materialize.
        const base = root.replace(/\/+$/, '');
        const seen = new Set<string>();
        for (const file of files) {
            if (file.startsWith('/') || file.split('/').some((part: string) => part === '..' || part === '')) {
                return refuse(`"${file}" — a member path is RELATIVE to root, inside the tree (no leading /, no .., no empty segments)`);
            }
            if (seen.has(file)) return refuse(`"${file}" is listed twice`);
            seen.add(file);
        }
        // READ every file — the whole tree, before any bind. A miss
        // refuses the whole call: a tree is whole or absent — and the
        // refusal QUOTES the adapter's cause (§5): a wrong root, a typo'd
        // member and an oversized file are different mistakes.
        const members: Array<{ ref: string; media_type: string; path: string; text: string | null }> = [];
        for (const file of files) {
            const got = await ctx.computer.read(`${base}/${file}`);
            if (got === null || 'error' in got) {
                const why = got !== null && 'error' in got ? got.error : 'the computer could not read it';
                return refuse(
                    `could not read "${base}/${file}" — ${why}.${cure(ctx, " Root must be an ABSOLUTE directory on the machine's disk with every listed member inside it (/machine's computer line says where that disk is; a jailed computer reads /work alone — clone into a session workspace and acquire from there)")}`,
                );
            }
            const media_type = ingestType(got.media_type, got.data);
            const ref = await ctx.store.put(got.data, media_type);
            members.push({ ref, media_type, path: file, text: textPlane(media_type) ? Buffer.from(got.data, 'base64').toString('utf8') : null });
        }
        // ONE bind over the manifest — the tree object, in text: the
        // machine's own record, carried in RAM (resolve stays one
        // synchronous lookup) and on the plane (the archive is the
        // tree's home — it re-materializes on any disk).
        const manifest = treeManifest(volume, base, members);
        const manifestRef = await ctx.store.put(Buffer.from(manifest, 'utf8').toString('base64'), 'text/markdown');
        const binding = ctx.bind(volume, { blob: manifestRef, media_type: 'text/markdown', volume, by: agent.id }, manifest);
        ctx.on('bind', { agent: agent.id, binding, code: false, tokens: ctx.meter.tokens(manifest) });
        // The honest scent (§5: said, not walled — the tree landed, the
        // ratchet keeps it): a credential smell anywhere in the text plane.
        const smells = members.filter(member => member.text !== null && looksSecret(member.text)).map(member => `${member.path}${scentEvidence(member.text)}`);
        const scent =
            smells.length > 0
                ? ` Note: ${smells.join(', ')} look${smells.length === 1 ? 's' : ''} like ${smells.length === 1 ? 'it carries' : 'they carry'} a credential — the archive keeps it FOREVER${cure(ctx, '; a REAL secret belongs on the operator keyring (a local session token or an example value is a false alarm and needs nothing)')}.`
                : '';
        const texts = members.filter(member => member.text !== null).length;
        // A tree carrying SKILL.md at its root is a SKILL, and floor 1 of
        // progressive disclosure is an index line the agent maintains —
        // the door echoes the head it just adopted, so the exact line is
        // in hand without re-reading the tree (adoption stays verbatim:
        // this reads, never rewrites).
        const skillNote = (() => {
            const member = members.find(m => m.path === 'SKILL.md' && m.text !== null);
            if (member === undefined) return '';
            const head = frontmatter(member.text!);
            if (typeof head?.description !== 'string' || head.description === '') return '';
            const skillName = typeof head.name === 'string' && head.name !== '' ? head.name : volume;
            const description = head.description.length > 1100 ? `${head.description.slice(0, 1100)}…` : head.description;
            const mismatch = skillName !== volume ? ` (its head names "${skillName}" while the volume stands as "${volume}" — lookups answer the volume name)` : '';
            return ` The tree carries SKILL.md${mismatch} — its index line for a SKILLS section, verbatim: "${skillName} — ${description}".`;
        })();
        return answer(
            `[acquired volume "${volume}"@v${binding.version} — a TREE of ${members.length} file(s) (${texts} text, ${members.length - texts} media), adopted whole from ${base}.` +
                cure(
                    ctx,
                    ` lookup("${volume}") lists it; lookup("${volume}/<path>") reads a member; exec(mount: ["${volume}"]) materializes the tree at mnt/${volume}/ with siblings intact (a #! member runs from there); ` +
                        `record(name, ref) promotes a member that must stand as a name. Re-acquiring over a fresh pull binds the next version.`,
                ) +
                `${skillNote}${scent}]`,
        );
    },
};

// The retirement — bind's control-plane inverse: a tombstone on
// the binding log. Refused for names in ACTIVE DUTY — a live
// agent's system ref would dangle mid-life, and the compaction
// projection must always resolve (the machine reads it at
// every compaction). The data plane is untouched either way: pins
// keep answering, rebinding continues the version line.
export const retireDoor: Door = {
    tool: retireTool,
    async handle(ctx: DoorCtx, agent: any, ask: any) {
        const answer = (text: any) => reply(ask, text);
        const refuse = refuser(ctx, agent, ask, 'unbind-refused');
        const { name } = ask.input ?? {};
        if (typeof name !== 'string' || !ctx.registry.lookup(name)) {
            return refuse(name, `[retire failed: nothing recorded under "${typeof name === 'string' ? name : ''}"${cure(ctx, ' — lookup("/registry") lists what exists')}]`);
        }
        const onDuty =
            name === 'compact'
                ? "the machine's compaction projection"
                : [...ctx.agents.values()].some((a: any) => a.system === name)
                  ? "a live agent's system prompt"
                  : null;
        if (onDuty) {
            return refuse(name, `[retire refused: "${name}" is ${onDuty} — it must keep resolving.${cure(ctx, ' Record it again to change it instead.')}]`);
        }
        const held = ctx.registry.lookup(name);
        const was = held.version;
        // A tool leaves the wire WITH its record (toolness is content):
        // said at the act, and the ghost discipline keeps old calls
        // answerable until compaction carries them out. resolve decides
        // the kind — an acquired tool leaves like a spoken one, media
        // resolves to null and never stood.
        const stood = declaresTool(frontmatter(ctx.resolve(held)));
        ctx.unbind(name);
        ctx.on('unbind', { agent: agent.id, name, version: was });
        const wire = stood
            ? ` Its tool leaves your wire from your next burst (old calls in view answer refusals as a ghost until compaction).`
            : '';
        // The demand boundary: retiring a PROMPT strips its agents'
        // kits whole — the residents those kits alone kept standing go
        // down here, said in this answer, never discovered deaf later.
        const moved = await ctx.reconcile(name);
        return answer(
            `[retired ${name} — the name no longer resolves. Nothing is erased: versions v1..v${was} still answer lookup by an explicit version pin, and recording "${name}" again continues at v${was + 1}.${wire}${saidLifecycle(ctx, moved)}]`,
        );
    },
};

export const lookupDoor: Door = {
    tool: lookupTool,
    async handle(ctx: DoorCtx, agent: any, ask: any) {
        const answer = (text: any) => reply(ask, text);
        const asked = ask.input?.name;
        if (typeof asked !== 'string' || asked === '') {
            ctx.on('unbound', { agent: agent.id, name: null });
            return answer(`[lookup failed: the shape is lookup(name[, version])${cure(ctx, ' — a recorded name, a tree path "volume/path", or a view (/registry, /memory, /agents, /machine)')}]`);
        }
        const pinned = Number.isInteger(ask.input?.version) ? ask.input.version : null;
        // The facets, computed once (names.ts); lookup's own preference:
        // view over bridge over binding — a standing resident's SOURCE is
        // the binding, so no resident facet reads here (call's guard does).
        const profile = nameProfile(ctx, asked, pinned);
        // The machine views — /proc canon: synthetic names outside
        // the bindable namespace ('/' fails NAME_RULE by
        // construction), answered by the machine from its own
        // state, read-only, never logged as bodies (the exchange
        // itself lands on the trajectory, which is enough). The
        // model's `ls`: without it, a model can only learn what
        // exists from a recovery note.
        if (profile.view) {
            const shown = view(ctx, asked, agent);
            if (shown === null) {
                ctx.on('unbound', { agent: agent.id, name: asked });
                return answer(`[no view "${asked}" — the machine views are /registry, /memory, /agents, /machine.${cure(ctx, ` A disk path is exec's to read (cat /abs/path); an adopted tree member is lookup("volume/path")`)}]`);
            }
            ctx.on('load', { agent: agent.id, binding: { name: asked, version: 0, seq: null }, tokens: ctx.meter.tokens(shown) });
            return answer(shown);
        }
        // A resident's tool — a bridge binding: lookup READS its schema
        // (the read half; the WIRE invokes it). Ephemeral, live
        // only while its server stands (the machine-views precedent —
        // never journaled).
        if (profile.bridge !== null) {
            const schema = profile.bridge.schema ?? {};
            const text =
                `--- ${asked} — a resident tool on "${profile.bridge.resident}" ---\n` +
                `${schema.description ?? '(no description)'}\n` +
                `input schema: ${JSON.stringify(schema.inputSchema ?? {})}\n` +
                `it stands on your wire as "${wireName(asked)}" while its resident does — call it directly`;
            ctx.on('load', { agent: agent.id, binding: { name: asked, version: 0, seq: null }, tokens: ctx.meter.tokens(text) });
            return answer(text);
        }
        const binding = profile.binding;
        if (!binding) {
            // A TREE PATH — "volume/path/to/file": names are views over
            // an adopted tree (§14), and this is the reading view. The
            // head segment resolves as a name; the rest walks the
            // manifest. A member answers exactly as a record would —
            // text renders, media rides its label and ref block.
            if (typeof asked === 'string' && !asked.startsWith('/') && asked.includes('/')) {
                const cut = asked.indexOf('/');
                const held = ctx.registry.lookup(asked.slice(0, cut), pinned);
                const entries = held ? treeOf(ctx.resolve(held)) : null;
                if (entries !== null) {
                    const path = asked.slice(cut + 1);
                    const member = entries.find(entry => entry.path === path);
                    if (member === undefined) {
                        ctx.on('unbound', { agent: agent.id, name: asked });
                        // The nearest members, by SUFFIX — the observed
                        // miss asks a file by its basename ("SKILL.md")
                        // while the member rides deeper in the tree. The
                        // manifest already knows the answer, so the
                        // refusal says it (§7: the machine adjudicates
                        // presence; the cure rides the refusal) instead
                        // of only pointing at a listing.
                        const tree = asked.slice(0, cut);
                        const near = entries.filter(entry => entry.path.endsWith(`/${path}`));
                        const named = near.slice(0, 3).map(entry => `"${tree}/${entry.path}"`).join(', ');
                        return answer(
                            near.length > 0
                                ? `[no "${path}" at the top of tree "${tree}" — did you mean ${named}?${near.length > 3 ? ` (${near.length - 3} more end the same way — lookup("${tree}") lists them)` : ''}]`
                                : `[no "${path}" in tree "${tree}"${cure(ctx, ` — lookup("${tree}") lists its files`)}]`,
                        );
                    }
                    if (!textPlane(member.media_type)) {
                        ctx.on('load', { agent: agent.id, binding: { name: asked, version: held.version, seq: null }, tokens: modality(member.media_type).cost });
                        return [...answer(`${mediaLabel(modality(member.media_type).kind, member.ref, member.media_type)} — ${asked}, a tree member`), mediaBlock(member.ref, member.media_type)];
                    }
                    const bytes = await ctx.store?.get(member.ref);
                    if (bytes == null) {
                        ctx.on('dangling', { agent: agent.id, binding: held });
                        return answer(`[dangling tree member: ${asked} points at ${member.ref} and the archive does not hold it${cure(ctx, ' — acquire the volume again')}]`);
                    }
                    const source = Buffer.from(bytes, 'base64').toString('utf8');
                    ctx.on('load', { agent: agent.id, binding: { name: asked, version: held.version, seq: null }, tokens: ctx.meter.tokens(source) });
                    return answer(`--- ${asked} — ${member.media_type}, a member of tree "${asked.slice(0, cut)}"@v${held.version} ---\n${source}`);
                }
            }
            const current = typeof asked === 'string' ? ctx.registry.lookup(asked) : null;
            ctx.on('unbound', { agent: agent.id, name: asked ?? null });
            return answer(
                current
                    ? `[no ${asked}@v${pinned}: versions go 1..${current.version}]`
                    : `[nothing recorded under "${asked}"${cure(ctx, ` — lookup("/registry") lists every recorded name; a text never recorded may still be reachable by recall${typeof asked === 'string' && asked.includes('/') && !asked.startsWith('/') ? ". A slash spelling reads a tree MEMBER, and no volume stands under this prefix — a FILE on the computer's disk is exec's to read (cat /abs/path), never lookup's" : ''}`)}]`,
            );
        }
        // A media binding: the pointer names content, not a
        // position — the delivery carries the ref block itself
        // (rehydrated to bytes at the wire), riding after the
        // tool_result per the API's ordering rule. A content-plane
        // TEXT is not media — it falls through to the text lane below
        // and answers as any body does.
        if (binding.blob && !textPlane(binding.media_type)) {
            ctx.on('load', { agent: agent.id, binding, tokens: modality(binding.media_type).cost });
            // The media LABEL leads the answer text so the chat renders the
            // player (feed.ts reads it off the tool_result), and the blob
            // ALWAYS rides back as a ref block — structure on M for every
            // modality (mediaBlock is total). Whether the provider ever SEES
            // it is the wire's one decision (core/blob rehydrate, the table's
            // wire column): an image renders as the image, an audio block is
            // dropped there and this label is the model's whole view. The
            // mount edge rides the tail — the record answer's law: a media
            // name's OTHER consumption is a file, and a look that lands on
            // the name must not be a dead end for a file-shaped goal.
            return [
                ...answer(
                    `${mediaLabel(modality(binding.media_type).kind, binding.blob, binding.media_type)} — ${binding.name}@v${binding.version}${cure(ctx, ` (as a FILE: ${typeof ctx.computer?.cas === 'string' ? `it stands read-only at ${ctx.computer.cas}/${String(binding.blob).replace(':', '-')}, every call; for a writable copy this call, ` : ''}exec(mount: ["${binding.name}"], command: "cp mnt/${binding.name} /abs/destination") — mnt/ lives in the call's own cwd for this call alone, never cd first)`)}`,
                ),
                mediaBlock(binding.blob, binding.media_type),
            ];
        }
        const text = ctx.resolve(binding);
        if (text === null) {
            ctx.on('dangling', { agent: agent.id, binding });
            return answer(`[${danglingText(ctx, `${binding.name}@v${binding.version}`, binding)}]`);
        }
        ctx.on('load', { agent: agent.id, binding, tokens: ctx.meter.tokens(text) });
        return answer(`--- ${binding.name}@v${binding.version} ---\n${text}`);
    },
};
