import { reply, cure } from './door.ts';
import { LETTER } from './crossing.ts';
import { promotedTools, dispatchPromoted } from './tools.ts';
import { ghostTools, isGhost, frontmatter, declaresTool } from '../core/tools/index.ts';
import { recallDoor } from './door-recall.ts';
import { recordDoor, editDoor, acquireDoor, retireDoor, lookupDoor } from './door-registry.ts';
import { spawnDoor, killDoor, postDoor } from './door-actors.ts';
import { subscribeDoor, publishDoor } from './door-board.ts';
import { scheduleDoor } from './door-clock.ts';
import { compactDoor } from './door-compact.ts';
import { execDoor, connectDoor } from './door-computer.ts';
import type { DoorCtx } from './ctx.ts';

// The door table — the machine's operation set, and it is frozen:
// fifteen operations — fourteen verbs over seven state carriers
// (recall — memory, its cursors episode/retract/restore riding the
// same door; lookup/record/edit/acquire/retire — the name plane's
// fetch, store, surgical store, store-from-the-world (a volume of
// record files, bound by content with provenance stamped) and
// tombstone; spawn/kill/post — the agent table's
// birth, non-cooperative end and addressed mail; subscribe/publish —
// the board, the associative bus; schedule — the clock's standing
// intents; connect — the residents: a standing process IS state;
// compact — the episode boundary) plus one door per executor beyond
// the model (exec — the computer's call door; executors are not
// carriers, a call holds no state). Each door is ONE value — its wire
// descriptor and its handler (door.ts; the handlers live one file per
// carrier beside this one) — and everything below DERIVES from this
// list: the wire declaration, the dispatch routing, the honest
// "no such operation" listing. A restated copy drifts behind the table
// it describes; a derived one cannot — and restated THEORY drifts the
// same way, so the taxonomy above is kept COMPLETE, one clause per
// verb, and the eight verbs that look like sugar carry their forcing
// fact below — a deletion pass must read what holds a door, not cut
// what it cannot see holding.
//
// NINE of the fifteen look expressible through the rest and are
// not — the forcing fact of each, from the stress pass over the
// mechanics:
//   acquire    record can install a volume file by file; it cannot
//              STAMP: provenance is measurement and may not belong to
//              the measured (§11 test 2) — the volume mark and the
//              content digest are the machine's own acts at the door —
//              and per-file binds leave a half-stood volume whenever a
//              budget cut lands between them; the one synchronous bind
//              pass has no boundary to cut.
//   edit       forced by the burst budget: a body past ~3/4 of a burst
//              can never be re-recorded whole, so for large bodies the
//              surgical store is the ONLY write — and retyping rots
//              bodies. The merge is a pure derivation (bindBody): the
//              journal keeps the change, never a second copy.
//   retire     the tombstone must be STRUCTURE, not prose (CANON §8):
//              a prose tombstone would still DECLARE its tool — the
//              wire assembly reads declaresTool over resolve — so the
//              ghost discipline hangs on a structural unbind.
//   kill       the cooperative stop (post "please exit") does not hold
//              against a wedged or hostile sibling: the scheduling
//              pointer is held outside the target's context (§11 test
//              3); and kill(self) — exit — is expressible by nothing
//              else.
//   post       the delivery a resident could imitate (notifications
//              wake wearers); the PROVENANCE it cannot: `from:
//              agent:N` is machine truth (§11 test 2) — through a
//              broker every "from" is forgeable prose, and the
//              crossing canon itself marks via:"resident" as raw outside
//              bytes, so a broker demotes sibling mail to untrusted
//              and opens mail forgery to any resident. Addressing
//              seconds it: notifications reach ALL wearers, never an
//              addressee.
//   schedule   the reaping gate reads standing intents LIVE (a
//              background tool-shape agent's lifecycle depends on
//              them) — intents in a clock-resident's cwd are
//              unreadable to the machine; spawn-per-fire births
//              agents, which no resident can; and intents are journal
//              facts across power-off. (Honest scope: the ≥30m floor
//              bounds the clock's own table — the machine's
//              wake-density wall is DAEMON_MAIL, default 240/h.)
//   subscribe/publish  not topics — the associative bus: an interest
//              is a point in meaning-space, delivery a threshold
//              match. Forced by ONE doctrine: the embedder is PRIVATE
//              (the virtual-memory law — a physical address never
//              leaves its subsystem, a vector never lands on M), so
//              no recorded software can match by meaning; and a
//              broker-agent in the data plane is the dispatcher
//              pathology — a burst per letter. These doors
//              stand ON that privacy: if an embed-shaped door ever
//              joins T, both must die in the same revision.
//   compact    the HINT-class door, the one of its kind in T (POSIX
//              kin: madvise/msync — a request the machine may honor
//              at a boundary, not an act the model performs): the
//              byte threshold is the machine's knowledge, but WHERE
//              an episode semantically CLOSES is the model's alone —
//              no view can compute "this stretch of work is done and
//              worth committing whole". Deleting it removes no
//              capability (the policy compacts past the threshold
//              regardless); it degrades every segmentation to
//              byte-boundaries, which is a quality forcing fact, not
//              a capability one — named so a deletion pass judges it
//              by the right axis.
//
// FLAG OR DOOR — the encoding rule the table already lives by (the
// connectTool comment names it: standing state is stood and freed
// through one door). An INVERSE rides its door as a flag when it is
// maintenance of standing state that same door stood, in its own
// ownership scope: subscribe(retire) frees YOUR subscription,
// schedule(retire) YOUR intent or your own alarm. An inverse gets its
// OWN door when it is an IRREVERSIBLE shaping verb over a SHARED
// plane — retire unbinds names others recorded, kill ends agents
// others spawned: a shared-plane verb earns panel visibility and its
// own wall set. And there is a THIRD class: recall(retract)
// and connect(stop) act on a shared plane — memory is machine-level,
// a resident serves every wearer — yet ride as flags WITHOUT an
// ownership wall, because their legitimate caller is often not the
// owner at all: retraction is the CURATOR's verb (§12 — curation of
// memory must stay open to a recorded reviewer that never lived the
// episode), and a wedged resident must be stoppable by whoever it
// deafens. Their wall is therefore not ownership but REVERSIBILITY +
// ATTRIBUTION: nothing is erased (restore lifts a retract; a stopped
// resident restarts), and the journal stamps WHO (RETRACT `by`, the
// tombstone's `by` — §8), so a bad act costs one record to see and
// one to undo. A shared-plane inverse that is neither reversible nor
// attributed has no license in this class — it earns a door and
// walls, or it does not ship. And merging doors compresses NAMES,
// never operations: T holds ~21 operations in these 15 names; a
// merged pair keeps every operation, widens a schema into modes, and
// modes breed two diseases — alien keys dropped in silence, and one
// name with two calling paths. The bytes a merge saves
// are the frozen cache prefix's, the cheapest in the machine; the
// correctness it spends is per-burst, the dearest. Behind that
// account sits a DESIGN HEURISTIC, deliberately not a law: for an LLM
// decoder, cost tracks prior alignment x schema unambiguity x cache
// stability rather than operation count — every door name buys a
// trained prior whole (edit buys old_string/new_string from every
// coding harness, kill buys POSIX semantics walls and all), and a
// generic do(verb, carrier) door would forfeit fifteen bought priors
// at once. The weights are the machine's preloaded structure
// (docs/CONCEPT.md §2); door names are ADDRESSES into it, and a panel
// of fifteen is the reduction under that reading. HEURISTIC because
// it is unmeasurable and epoch-bound — the prior pool moves with
// every model generation, and no test can redden when a name drifts
// from it. What the canon holds instead is executable (CANON §15):
// the model is a journaled resolver identity (every burst stamps
// which model spoke, §8), and the archive replays with no model
// mounted at all (§10) — the mass never NEEDS any decoder's priors to
// exist; names only make it cheap to run today.
//
// THE NAMING LAW: wire names are chosen for the DECODER — the truth
// of their priors, and the prior pool of this era is the
// agent-harness and MCP dialect the models are trained on (edit's
// old_string, spawn's subagents, exec's shell, connect's
// connectors), never Unix inheritance for its own sake. (The
// heuristic above, practiced; §15 holds the law side — mechanism
// never leans on a prior, names only price the run.) A name whose
// prior claims more than the door accepts invites the mistake its
// refusal text then has to fight. CANON names tell the mechanism's
// truth and need no priors (resident, birth, carrier, ears). The
// GLASS speaks door names for acts (exec, connect, spawn) and canon
// nouns for organ events (resident-mail, resident-exit). The
// JOURNAL's kinds are dialect and never rename (§10 — a kind
// outlives the door that wrote it; dead wire names live in BUILTINS'
// archaeology). Four vocabularies, one law each — a word that drifts
// between planes is the restated-copy disease in language.
//
// Bound names never enter the table: the registry is a
// symbol table, not part of the operation set — a name is an operand of load,
// spawn and call, and no processor grows its decoder when a routine is defined.
// Frozen T means frozen bytes: the cache prefix survives every burst,
// and the operation set is exactly what a silicon build would freeze
// (frozen = does not grow at runtime; a new floor is a tool-set revision,
// which silicon also has).
//
// Frozen is HALF of T, though — the crystal half. The register has an
// editable half too, and it lives where every editable half lives: on
// the tape, as records — the decoder is never edited, the records it
// reads are. Each agent's TOOLS are its prompt head's KIT and nothing
// else (SSOT: machine/tools.ts assembles it at every burst
// boundary, S's own rhythm, and dispatches it here by a branch of its
// own). The operation set stays these fifteen: a worn name is
// SOFTWARE on the wire, not a new operation — its walls live at the
// record act (door-registry.ts), its bytes on the log like any record,
// and a name that leaves a kit lingers as a GHOST declaration while
// old calls remain in some window (the wire demands every tool_use in
// M name a declared tool).
const DOORS = Object.freeze([
    recallDoor,
    lookupDoor,
    recordDoor,
    editDoor,
    acquireDoor,
    retireDoor,
    spawnDoor,
    killDoor,
    postDoor,
    scheduleDoor,
    subscribeDoor,
    publishDoor,
    compactDoor,
    execDoor,
    connectDoor,
]);

export const TOOLS = Object.freeze(DOORS.map(door => door.tool));

// letter — NOT an operation and NOT on the wire: it is the world's
// receive channel (crossing.ts LETTER, the receive canon). A letter is
// a user-tagged message, so nothing about it needs declaring; the model
// has nothing to call — arrivals come on their own while an agent parks.
// The name stays RESERVED (machine/tools.ts) so no kit can promote a
// tool that wears the channel's vocabulary.

// THE ASSEMBLY of T — what THIS burst declares: the frozen half
// (TOOLS, byte-stable, the cache's spine), then the declared names
// (machine/tools.ts — every record whose head declares a tool, every
// standing resident's roster; recomputed at every boundary exactly as S
// resolves there: unedited, the same bytes come back; edited, the new
// set speaks from the very next burst), then the ghosts (names this
// window still carries as past tool_use that nothing declares any more
// — stubs that keep the wire's own law: every tool_use in M must name a
// declared tool). No declared tools and a ghost-free window hand back
// the frozen array itself — the base machine, byte for byte.
export function wireTools(ctx: DoorCtx, agent: any) {
    const promoted = promotedTools(ctx, agent);
    const declared = promoted.length === 0 ? TOOLS : [...TOOLS, ...promoted];
    const ghosts = ghostTools(agent.m.read(), new Set(declared.map((tool: any) => tool.name)));
    return ghosts.length === 0 ? declared : [...declared, ...ghosts];
}

// name -> handler, derived from the same list the wire declares — a door
// cannot be declared without being routable, or routed without being
// declared.
const HANDLERS = new Map(DOORS.map(door => [door.tool.name, door.handle]));

// The FOREIGN priors — tool names other harnesses trained into the
// decoder (read, write, bash, task, …). Called here they are honest
// misses, but the generic "no such operation" names no cure, and a
// model walks its prior list burning a call per spelling (observed
// live: eight `read` asks in a row). The naming law above chooses door
// names FOR the decoder's priors; the refusal owes the same courtesy —
// say which door does the job (§5: the cause AND the cure). Curated
// and small: only names with a strong trained prior; everything else
// falls to the generic listing. Dispatch order keeps the map safe: a
// kit that legitimately promotes one of these names is routed before
// this table is ever consulted.
const CURES = {
    read: 'a computer file is exec\'s to read — exec(command: "cat /abs/path") (a slice: sed -n \'A,Bp\'); an adopted tree member is lookup("<volume>/<path>"); a recorded text is lookup(name)',
    write: 'a computer file is exec\'s to write — a heredoc (exec(command: "cat > /abs/path <<\'EOF\' …")) or sed -i; a RECORDED text is record(name, body), changed surgically by edit(name, edits)',
    shell: 'the computer door is exec — exec(command: "<shell line>") runs it, and a whole #! script rides the same field',
    hunt: 'the computer answers through exec — exec(command: "ls … / rg … / find …"); the machine\'s own state is a view (lookup("/registry"), lookup("/memory"), lookup("/machine")), never a disk hunt',
    sibling: 'a sibling agent is spawn(name, input) — name is a recorded prompt; lookup("fleet-skill") holds whole organizations',
    web: 'the live web rides the RECORDED pair — web-search and fetch-url — worn through a prompt-head kit line (lookup("/machine") shows your wire); exec(command: "curl …") reaches it too',
};
const FOREIGN: ReadonlyMap<string, string> = new Map([
    ...['read', 'read_file', 'cat', 'view', 'open', 'open_file'].map((name): [string, string] => [name, CURES.read]),
    ...['write', 'write_file', 'create_file', 'save_file', 'str_replace', 'str_replace_editor', 'apply_patch', 'edit_file'].map((name): [string, string] => [name, CURES.write]),
    ...['bash', 'shell', 'sh', 'terminal', 'run', 'run_command', 'execute', 'execute_command', 'run_terminal_cmd', 'python', 'code_interpreter'].map((name): [string, string] => [name, CURES.shell]),
    ...['ls', 'list_files', 'list_dir', 'glob', 'grep', 'search', 'find', 'search_files', 'file_search', 'codebase_search'].map((name): [string, string] => [name, CURES.hunt]),
    ...['task', 'subagent', 'dispatch_agent'].map((name): [string, string] => [name, CURES.sibling]),
    ...['fetch', 'web_fetch', 'webfetch', 'web_search', 'websearch', 'browser'].map((name): [string, string] => [name, CURES.web]),
]);

// The dispatch — the operation set, routed by name; every call gets
// an answer, including cut ones (cut says whether the burst budget
// fired, so a malformed call is named for what it is — bad
// arguments — and only a genuinely cut one blames the budget).
// Artifacts are never dispatched:
// they are store-level, reached through lookup and exec — the read
// and the exec over the same one entity. For the model, tool
// fetch and data load are the same operation (it both reads the
// orders and performs them), so whether a loaded body is orders to follow or data to
// study is the model's own business, never the machine's; the
// second executor is where the pair splits — exec runs a #! body on
// the computer and returns its OUTPUT against lookup's SOURCE.
export async function dispatch(ctx: DoorCtx, agent: any, ask: any, clipped: boolean) {
    const handle = HANDLERS.get(ask.name);
    if (handle !== undefined) return handle(ctx, agent, ask, clipped);
    // The editable half of T: a name the agent's KIT promoted onto
    // the wire routes through its own branch (machine/tools.ts — a
    // resident's tool rides the exec lane whole, a #! body runs
    // with its input as one JSON object on stdin, a text lands
    // verbatim). Null falls through: the name is not on the kit.
    const promoted = await dispatchPromoted(ctx, agent, ask, clipped);
    if (promoted !== null) return promoted;
    // The receive channel's name, called: letter carries the world INTO
    // the context, never the model out of it — a letter's result is
    // already in hand when it lands, so there is nothing to fetch. A
    // model pattern-matching the letters it reads into a call is told
    // so and sent to park (before the ghost wall: its own stray call
    // ghosts the name, and the ghost's "no longer on the wire" would
    // teach a lie about a name that was never an operation).
    if (ask.name === LETTER) {
        ctx.on('unbound', { agent: agent.id, name: ask.name });
        return reply(
            ask,
            "[letter is the world's receive channel, not an operation — you do not call it." +
                cure(
                    ctx,
                    " Whatever it would tell you arrives on its own while you park: a resident's " +
                        "notification, a sibling's post, the clock, the board. There is nothing to " +
                        'fetch here; end your turn and the letter wakes you when the world speaks.',
                ) +
                ']',
        );
    }
    // The ghost wall — a name that LEFT the wire (its kit line
    // removed, its record retired, its resident stopped) but was called
    // earlier in this very window: it is still declared as a stub (the
    // assembly keeps the wire valid), and this is where the stub answers.
    if (isGhost(agent.m.read(), ask.name)) {
        ctx.on('unbound', { agent: agent.id, name: ask.name });
        return reply(
            ask,
            `["${ask.name}" is no longer on the wire: its kit line was removed, its record retired or ` +
                'de-headed, or its resident stopped' +
                cure(ctx, ' — the name stays declared only while this window holds its past calls') +
                '.]',
        );
    }
    // A name that EXISTS but is not WORN — a recorded tool this agent's
    // kit never listed: "no such operation" would be a lie that breeds
    // a re-record of a standing name; the truth is one kit line away
    // (the two-acts law: record makes a tool EXIST, a kit line makes
    // it WORN).
    const held = ctx.registry.lookup(ask.name);
    if (held !== null && !held.blob && declaresTool(frontmatter(ctx.resolve(held)))) {
        ctx.on('unbound', { agent: agent.id, name: ask.name });
        return reply(
            ask,
            `["${ask.name}" exists but is NOT on your wire — recording makes a tool exist, only a kit line wears it${cure(ctx, `: add "- ${ask.name}" under tools: in the head of your own prompt record (edit it; lookup("/machine") names the record you run under), and it speaks from your next burst`)}.]`,
        );
    }
    // A STANDING resident's tool, called UNWORN — the wire spelling
    // names its server ('__' splits safely: record names forbid
    // underscores), the server stands, and the only thing missing is
    // the kit line. The generic "no such operation" here bred a live
    // detour: the model stood its browser, called browser__browser_navigate,
    // read a refusal with no cure, and routed around its own standing
    // eyes into surrogate ones. The two-acts law gets its bridge half
    // (the recorded-tool branch above is the record half): the refusal
    // carries the exact one edit, and the roster when the tool itself
    // is the miss (§5: the cause AND the cure).
    const seam = ask.name.indexOf('__');
    if (seam > 0) {
        const server = ask.name.slice(0, seam);
        const tool = ask.name.slice(seam + 2);
        const held: any = ctx.residents.get(server);
        if (held !== undefined) {
            ctx.on('unbound', { agent: agent.id, name: ask.name });
            if (ctx.bridge(`${server}/${tool}`) !== null) {
                return reply(
                    ask,
                    `["${ask.name}" is ${server}'s tool and ${server} STANDS${cure(ctx, ` — the call is one kit line away: add "- ${server}/${tool}" (or "- ${server}/*" for the whole roster) under tools: in the head of your own prompt record (edit("${agent.system}", …) — the kit reads live), and from your next burst ${ask.name} answers directly. Wearing also lands ${server}'s letters as your mail`)}.]`,
                );
            }
            const names = (held.tools ?? []).map((t: any) => `${server}/${t.name}`);
            return reply(
                ask,
                names.length > 0
                    ? `[${server} stands but declares no tool "${tool}" — its roster: ${names.join(', ')}${cure(ctx, `; a kit line "- ${server}/*" wears them all, called as ${server}__<tool>`)}]`
                    : `[${server} stands as a SERVICE and offers no tools — its stdout is mail to whoever wears "${server}/*"${cure(ctx, `, and connect("${server}", stdin: <line>) types into it`)}]`,
            );
        }
    }
    // A FOREIGN prior — another harness's tool name: the miss is
    // honest, and the refusal names the door that does the job here,
    // so one wrong ask costs one call, not a walk down the prior list.
    // The redirect is a CURE (the whole table is epoch-bound — see the
    // CURES comment above); the miss and the operation listing (read
    // from T, never restated) are the cause and stay.
    const redirect = FOREIGN.get(ask.name);
    if (redirect !== undefined) {
        ctx.on('unbound', { agent: agent.id, name: ask.name });
        return reply(
            ask,
            `[no such operation: "${ask.name}"${cure(ctx, ` — ${redirect}`)}. The operations are ${TOOLS.map((tool: any) => tool.name).join(', ')}]`,
        );
    }
    // Outside the operation set there is nothing to call: the table
    // is frozen, artifacts never appear in it — a stray name can
    // only be a hallucinated tool. The list is READ from T, never
    // restated: a restated copy drifts.
    ctx.on('unbound', { agent: agent.id, name: ask.name });
    return reply(
        ask,
        `[no such operation: "${ask.name}" — the operations are ${TOOLS.map((tool: any) => tool.name).join(', ')}${cure(ctx, '; lookup("/machine") shows what else stands on your wire')}]`,
    );
}
