import { reply, refuser, cure, doorProbeNote } from './door.ts';
import { knob } from './policy.ts';
import { nameProfile, parsePin, onWire, danglingText, kebabize } from './names.ts';
import { wireName } from '../core/tools/index.ts';
import { isCode, afterHead, treeOf, NAME_RULE } from '../core/registry/index.ts';
import { isBlobRef, textPlane } from '../core/blob/index.ts';
import { execTool, connectTool, asScript, shebangHint, volumeEntry, CALL_TIMEOUT, CALL_TIMEOUT_MAX, CALL_OUTPUT, callAnswer, echoLine } from '../core/computer/index.ts';
import type { Door } from './door.ts';
import type { DoorCtx } from './ctx.ts';

// call — the door to the computer, and to the computer ALONE.
// Two ways through it, one per
// ask: a direct command (the tool_use block IS its log entry —
// only logged text executes, kept by construction) or a bound
// tool, whose name resolves through the SAME registry path as
// load (the source is a message on the trajectory, byte-for-
// byte; the kind is read at this door too — #! or refused,
// never declared). Either way the computer runs it under its
// physics (adapters/computer.ts: time fuse, output budget, the
// ground as cwd). The output rides back as the tool_result — one author
// of M; the computer never writes the context. An executor
// fault is a bus error of this subsystem, never machine death:
// an unmounted computer, a missing interpreter, a fired fuse
// all answer honestly.
//
// No resident lane rides this door — one tool with two calling paths
// confuses the model. One door per executor: a resident is
// its own executor, its tools ride the WIRE while it stands
// (connect() is the consent) and the model calls server__tool directly
// (machine/tools.ts bridgeLane, the lane's one home). A name that
// reaches for a bridge here is told the way.
export const execDoor: Door = {
    tool: execTool,
    async handle(ctx: DoorCtx, agent: any, ask: any, clipped: boolean) {
        const answer = (text: any) => reply(ask, text);
        const refuse = refuser(ctx, agent, ask, 'exec-refused', 'label');
        const { command, name, args, stdin, mount } = ask.input ?? {};
        const direct = typeof command === 'string' && command.length > 0;
        const named = typeof name === 'string' && name.length > 0;
        // The facets, computed once (names.ts); call's own preference:
        // bridge-redirect over resident-guard over binding — deliberately
        // NOT lookup's order (lookup reads a standing resident's SOURCE;
        // call must refuse to run a second copy of its server).
        const profile = named && !direct ? nameProfile(ctx, name) : null;
        // The bridge REDIRECT: a resident's tool is called
        // through the wire, never through this door — and it STANDS
        // there whenever its server does (toolness is content; connect()
        // is the consent). The wall says the way.
        const brdg = profile?.bridge ?? null;
        if (brdg !== null) {
            const wire = wireName(name!);
            return refuse(
                name,
                `[exec refused: "${name}" is a resident tool${cure(ctx, ` — worn through a kit line in a prompt's head and called as "${wire}", never run here`)}]`,
            );
        }
        // The gate (§11 test 1):
        // GATE=record pins the tool surface to the REGISTRY —
        // only recorded (named, versioned, auditable) bodies run;
        // ad-hoc code is refused and told the honest way in. A `wire`
        // ask passes: it IS a recorded body — the promoted dispatch
        // rendering a record's own bytes (machine/tools.ts), the
        // machine's delegation, never model-spoken code (a tool_use
        // block cannot carry the mark).
        if (direct && ask.wire !== true && ctx.policy.GATE === 'record') {
            return answer(`[exec refused: this machine runs recorded bodies only (the gate)${cure(ctx, ' — record(name, body) first, then exec(name) runs it')}]`);
        }
        if (direct === named) {
            return answer(
                clipped
                    ? '[exec failed: the burst budget cut the call before the ask finished — retrying the ' +
                      'same call will be cut the same way' +
                      cure(ctx, '; make it smaller (write long content in PIECES, appending across calls with >>), then run it') +
                      ']'
                    : named
                      ? '[exec failed: command and name are two ways in — pick exactly one]'
                      : '[exec failed: give command (runs directly) or name (a recorded #! body runs)]',
            );
        }
        let body;
        let binding = null;
        let label;
        if (direct) {
            body = asScript(command);
            // a WIRE ask carries the honest glass the command lane cannot
            // derive by itself: the promoted tool's label and binding —
            // the command is that record's rendered body, not ad-hoc code.
            binding = ask.wire === true ? (ask.binding ?? null) : null;
            label = ask.wire === true && typeof ask.label === 'string' ? ask.label : echoLine(command);
        } else {
            // The resident guard — a body that STANDS as a resident is a
            // server, not a plain tool. exec(name: "pdf2text") on it would run
            // a SECOND one-shot copy of the server body, which blocks reading
            // the JSON-RPC handshake off an empty stdin and returns nothing
            // (the live foot-gun: a server tool spawned as a CLI, empty
            // stdout). The machine already KNOWS the name stands
            // (profile.resident), so it points at the real surface instead:
            // the tools the standing server exposes, called as name/tool.
            // This also catches a typo'd name/tool whose tool the server
            // never declared (the request/response lane above resolves only
            // a REAL tool, so a miss falls here). The direct `command` door
            // stays open for anyone who truly means to run the body itself.
            if (profile!.resident !== null) {
                const server = profile!.server!;
                ctx.on('exec-refused', { agent: agent.id, label: name });
                // (three answers below share this one event — the emit
                // stays apart from the phrasing here, unlike the pair
                // sites refuse() folds)
                // A raw-line wire holds the name too (the voice shape):
                // there is no tool roster to point at — the standing
                // process IS the capability, and a second copy would
                // fight it for its port and its cwd.
                if (profile!.resident.wire === 'lines') {
                    return answer(
                        `[exec refused: "${server}" stands as a SERVICE — a standing process whose stdout already arrives as mail to its wearers; running its line here would start a second copy.${cure(ctx, ` connect("${server}", stop: true) ends it; a deliberate one-shot run is exec(command: …) under a different working line.`)}]`,
                    );
                }
                const names = (profile!.resident.tools ?? []).map((t: any) => `${server}/${t.name}`);
                const roster =
                    names.length > 0
                        ? `its tools are ${names.join(', ')}${cure(ctx, ` — a kit line in a prompt's head wears one, called as "${server}__<tool>"`)}`
                        : `it declares no tools (a notify-only bridge) — it acts through the mail it sends, not a call`;
                return answer(
                    name!.includes('/')
                        ? `[exec refused: ${server} stands as a resident but declares no tool "${name!.slice(server.length + 1)}" — ${roster}.]`
                        : `[exec refused: "${server}" stands as a resident (an MCP server), not a plain tool — running it here would spawn a second one-shot copy of its body that hangs on the handshake and returns nothing. ${roster}.]`,
                );
            }
            // A tool runs at its latest — an old version is load's
            // business (load pins, shows the body; command re-runs it).
            binding = profile!.binding;
            if (!binding) {
                ctx.on('unbound', { agent: agent.id, name });
                return answer(`[nothing recorded under "${name}"${cure(ctx, ' — lookup("/registry") lists recorded tools; command runs unrecorded code directly')}]`);
            }
            label = `${binding.name}@v${binding.version}`;
            // media refuses; a content-plane TEXT (an acquired record)
            // resolves and runs like any body — resolve decides the kind
            if (binding.blob && !textPlane(binding.media_type)) {
                return refuse(label, `[exec refused: ${label} is media (${binding.media_type}) — only text executes${cure(ctx, '; lookup(name) brings it back')}]`);
            }
            body = ctx.resolve(binding);
            if (body === null) {
                ctx.on('dangling', { agent: agent.id, binding });
                return answer(`[${danglingText(ctx, label, binding)}]`);
            }
            if (!isCode(body)) {
                return refuse(label, `[exec refused: ${label} is not code — no #! opening its body${cure(ctx, '; lookup(name) reads it')}]`);
            }
            // the head is a declaration, not program: what runs is the
            // body below it (core/registry afterHead — no kernel can
            // launch a "---" first line)
            body = afterHead(body);
            // The promoted REDIRECT — the bridge redirect's twin for
            // recorded tools: a raw run here drops the typed input and
            // the script runs on defaults, and a note does not beat a
            // habit — a wall does.
            // A name standing on THIS agent's wire has ONE calling path —
            // the wire; the raw lane stays for unpromoted records (the
            // base machine, the GATE), and a deliberate raw run of a
            // promoted tool is an explicit shell line (bin/ rides the
            // PATH). `ask.wire` marks the machine's OWN delegation (the
            // promoted dispatch runs the exec THROUGH this door) — a
            // model cannot speak it: tool_use blocks carry no such field.
            if (ask.wire !== true && onWire(ctx, agent, name!)) {
                return refuse(
                    label,
                    `[exec refused: "${name}" STANDS on your wire${cure(ctx, ` — call ${wireName(name!)}(…) directly, typed input and all. A deliberate raw run is a shell line: exec(command: "${name} …").`)}]`,
                );
            }
        }
        // The refusal names the cause and the cure, not just the
        // fact — the model adapts to limits it is TOLD (the fuse
        // canon); a bare "cannot execute" breeds confabulated
        // sandboxes instead of telling the user.
        if (!ctx.computer) {
            return refuse(
                label,
                `[no computer mounted: the operator detached it (COMPUTER=off)${cure(ctx, ' — tell the user to restart without that flag to execute; lookup reads recorded sources')}]`,
            );
        }
        if (args !== undefined && !(Array.isArray(args) && args.every((a: any) => typeof a === 'string'))) {
            return refuse(label, '[exec refused: args must be an array of strings — input is data, never code]');
        }
        // The volume — machine artifacts materialized into the
        // call's world. ONE standing mount, like any OS mounts
        // /usr/bin: every recorded code tool lands in bin/ and
        // rides the PATH, so a command or a script runs web-search
        // by name exactly as it runs ls — the registry IS the
        // installed software, and the view dies with the cwd (the
        // registry stays the one source of truth). Composed at ONE
        // site for every executor shape (ctx.installed — a resident
        // mounts the same view). Explicit mounts land under mnt/,
        // named at the door like every crossing: a record's text or
        // media bytes, a ref's blob.
        const volume = ctx.installed();
        if (mount !== undefined) {
            if (!(Array.isArray(mount) && mount.every((entry: any) => typeof entry === 'string'))) {
                return answer('[exec refused: mount must be an array of recorded names or sha256:… refs]');
            }
            for (const wanted of mount) {
                if (isBlobRef(wanted)) {
                    const held = await ctx.store?.get(wanted);
                    if (held == null) {
                        return answer(
                            ctx.store
                                ? `[mount refused: the blob plane does not hold ${wanted}]`
                                : '[mount refused: no archive mounted — blobs need STORE]',
                        );
                    }
                    volume.push(volumeEntry.blob(wanted, held));
                    continue;
                }
                // A version PIN rides the display form name@vN in the mount
                // string (the machine's own @vN, reused as a mount ref the way
                // sha256: is — names.ts parsePin, the one parser of the
                // dialect): materialize a SPECIFIC version's artifact, not
                // only the latest. The registry keeps every version (the
                // ratchet) and lookup already pins one — so mount does too,
                // for reproducibility and diffing an old body. Unlike call
                // (which EXECUTES, so wants the current tool), mount only
                // MATERIALIZES bytes — a stale pin is the deliberate ask, not
                // a hazard. A bare name is the latest, exactly like call. The
                // artifact lands at the LITERAL name asked (mnt/name@vN), so
                // two versions can sit side by side and the path is what you
                // named.
                const { base, version } = parsePin(wanted);
                const mounted = ctx.registry.lookup(base, version);
                if (!mounted) {
                    if (version !== null && ctx.registry.lookup(base)) {
                        return answer(`[mount refused: ${base} has no version ${version} — it is recorded at other versions${cure(ctx, `; mount "${base}" for the latest, or lookup("${base}") to see the version line`)}]`);
                    }
                    return answer(`[mount refused: nothing recorded under "${base}"${cure(ctx, ' — lookup("/registry") lists what exists')}]`);
                }
                // A TREE mounts WHOLE (§14): the manifest expands to its
                // members, each at mnt/<name>/<path> — siblings intact,
                // relative links alive, a #! member executable by its own
                // first bytes. The paths were walled at acquire, so
                // nothing here can escape the mount.
                const entries = treeOf(ctx.resolve(mounted));
                if (entries !== null) {
                    for (const member of entries) {
                        const bytes = await ctx.store?.get(member.ref);
                        if (bytes == null) {
                            return answer(`[mount refused: tree "${wanted}" member ${member.path} is not on the blob plane${cure(ctx, ' — acquire the volume again')}]`);
                        }
                        volume.push(volumeEntry.tree(wanted, member.path, bytes, member.ref));
                    }
                    continue;
                }
                if (mounted.blob) {
                    const held = await ctx.store?.get(mounted.blob);
                    if (held == null) return answer(`[mount refused: ${wanted}'s bytes are not on the blob plane]`);
                    volume.push(volumeEntry.bytes(wanted, held, mounted.blob));
                } else {
                    const source = ctx.resolve(mounted);
                    if (source === null) return answer(`[mount refused: ${wanted} points at a lost carrier${cure(ctx, ' — record it again')}]`);
                    volume.push(volumeEntry.text(wanted, source));
                }
            }
        }
        // The call's own fuse ask (the schema's `timeout`): a fetch or a
        // build legitimately outlives the default wall, and the model
        // must not have to guess-park around a fuse it can see. Honored
        // up to the operator ceiling (timeoutMax on the mounted
        // hardware), clamped past it — the ceiling never drops below the
        // operator's own default; a malformed ask falls to the default.
        const wall = ctx.computer?.timeout ?? CALL_TIMEOUT;
        const ceiling = Math.max(ctx.computer?.timeoutMax ?? CALL_TIMEOUT_MAX, wall);
        const asked = Number(ask.input?.timeout);
        const result = await ctx.computer.exec(body, {
            args: args ?? [],
            stdin: typeof stdin === 'string' ? stdin : '',
            timeout: Number.isFinite(asked) && asked > 0 ? Math.min(Math.ceil(asked), ceiling) : wall,
            volume,
        });
        // Unknown keys are SAID, never silently dropped — the bridge
        // lane's undeclared-keys note, turned on the machine's OWN
        // contract (§7: the machine answers for what it can prove, and
        // this door's schema is the proof): a silent drop mints
        // folklore onto the eternal record.
        const declaredKeys = (execTool.input_schema as any).properties;
        const alien = Object.keys(ask.input ?? {}).filter((key: string) => !(key in declaredKeys));
        const aliens =
            alien.length > 0
                ? `\n[note: ${alien.join(', ')} ${alien.length === 1 ? 'is' : 'are'} not among exec's parameters (command|name, args, stdin, mount, timeout) — dropped${cure(ctx, '; files persist on the ground already — no workspace parameter exists; a #! body run here reads its raw input from `stdin`')}]`
                : '';
        // The DOOR-SYNTAX scent: a command that opens like one of the
        // machine's own operations ("exec(mount: […]) command=…") is
        // door-grammar spoken into the shell — /bin/sh answers a bare
        // "Syntax error: word unexpected", which reads as a broken
        // door, not a mis-slotted ask. Name the real seam beside the
        // shell's own words: parameters are FIELDS of the ask, the
        // command field carries the shell line alone.
        // Both scents below read the MODEL'S OWN typed line and nothing
        // else: a WIRE ask's `command` is a recorded tool's rendered
        // BODY (tools.ts) — source code, where braces and door-words are
        // the program's own business (observed live: every file-write
        // answer wore the sh-brace note for braces in the tool's source,
        // and the reader dismissed the machine's voice three times over).
        const scented = direct && ask.wire !== true;
        const doorish =
            scented && /^\s*(exec|connect|lookup|record|edit|acquire|retire|spawn|kill|post|schedule|subscribe|publish|recall|compact)\s*\(/.test(command!)
                ? "\n[note: the command ran under /bin/sh VERBATIM, and it opens like one of the machine's own operations — the shell cannot parse that grammar." +
                  cure(ctx, ' Door parameters (mount, stdin, args, timeout) are FIELDS of this ask beside `command`; the command field carries only the shell line') +
                  ']'
                : '';
        // The brace scent (§16, the cure at the seam): the call's shell
        // is /bin/sh, and sh does NOT expand {a,b} groups or {1..5}
        // ranges — they ride VERBATIM into the program (mkdir makes a
        // directory literally named "{app,data}" — the observed live
        // shape, twice). The scent reads the UNQUOTED text only (an awk
        // body or a JSON payload lives in quotes and is the program's
        // business), skips ${VAR} (expansion, not a group) and `{ cmd; }`
        // blocks (the space after the brace), and wants a comma or a
        // range inside — `find … {}` passes.
        const unquoted = scented ? command!.replace(/'[^']*'/g, "'…'").replace(/"(?:[^"\\]|\\.)*"/g, '"…"') : '';
        const braceNote =
            scented && /(^|[^$])\{[^{}\s"']*(?:,|\.\.)[^{}"']*\}/.test(unquoted)
                ? `\n[note: the line ran under /bin/sh, and sh does NOT expand {a,b} braces or {1..N} ranges — the group rode into the program VERBATIM (a literal "{…}" file or argument is the trace)${cure(ctx, '; spell the paths out, or run the line as bash -c \'…\' when the image carries bash')}]`
                : '';
        // A failed WIRE run proves the machine's half of the input
        // contract (§7): the typed input rode stdin as JSON, said with
        // its size — so the vacuum a nonzero first run leaves can never
        // be filled with "the machine passed no input" folklore; the
        // note points at the reader instead. Model-authored bugs stay
        // the model's, but the seam states what the machine can prove.
        const fed =
            ask.wire === true && result.exit !== 0 && typeof stdin === 'string' && stdin.length > 0
                ? `\n[note: your typed input DID ride stdin as JSON (${stdin.length} bytes)${cure(ctx, ' — read it whole, parse it once (lookup("tool-skill") shows the one-line reader); declared {{key}} placeholders render without reading stdin at all')}]`
                : '';
        // The mount's ADDRESS and its LIFETIME, said where the mount
        // rode: the farm lives at mnt/<name> in this call's own cwd and
        // is torn down when the call ends — the one law, held by
        // mechanism (a stale farm once served an old version and taught
        // a false rule; nothing stale can stand now). A blob rode by
        // ref ALSO stands on the content plane — the addressed spelling
        // that survives every call because an address cannot go stale.
        const plane = ctx.computer?.cas;
        const casNote =
            typeof plane === 'string' && Array.isArray(mount)
                ? mount
                      .filter((entry: any) => isBlobRef(entry))
                      .map((ref: string) => ` ${ref} also stands at ${plane}/${String(ref).replace(':', '-')} — read-only, every call, forever.`)
                      .join('')
                : '';
        const landed =
            Array.isArray(mount) && mount.length > 0
                ? `\n[note: mount landed at mnt/<name> under this call's OWN cwd, for THIS call alone — the farm is torn down when the call ends${cure(ctx, ' (cp -r mnt/<name> <dest> keeps a copy on the ground)')}.${casNote}]`
                : '';
        // The reap, SAID (§5): a call's world dies with it — processes
        // included — and the adapter counted what it killed. Without this
        // note a backgrounded server reads as "up" (the call answered
        // exit 0) while it is already gone, and the model debugs a ghost;
        // with it, the wall teaches its own cure at the moment it holds.
        const reaped =
            typeof result.leaked === 'number' && result.leaked > 0
                ? `\n[note: ${result.leaked} process(es) the call left running were KILLED at its end — a call's world dies with it, processes included${cure(ctx, '; a program that must outlive calls stands through connect (a SERVICE: connect(name, command) — lookup("service-skill") is the shape)')}]`
                : '';
        // The door probed from INSIDE — the shared seam (door.ts
        // doorProbeNote): the command line is what spoke the door's
        // hostname here; the resident lane (tools.ts bridgeLane) feeds
        // the same seam its input.
        const doorProbe = doorProbeNote(ctx, typeof command === 'string' ? command : null, result);
        // The unit scent (§5): a fuse that FIRED under a one-second
        // ask is almost always SECONDS spoken into a milliseconds
        // field — the observed live shape: timeout: 35 meaning
        // thirty-five seconds, the fuse at once, and the model reading
        // a broken door. The ask is honored as ms (the schema's word
        // is the contract); the note names the unit at the one moment
        // the mistake is visible.
        const unitNote =
            result.killed === 'timeout' && Number.isFinite(asked) && asked > 0 && asked < 1000
                ? `\n[note: timeout rides in MILLISECONDS — you asked for ${asked} ms, under a second${cure(ctx, '; seconds ride ×1000 (timeout: 35000 is thirty-five seconds)')}]`
                : '';
        const text = callAnswer(label, result, ctx.computer?.output ?? CALL_OUTPUT, ctx.meter) + aliens + doorish + braceNote + fed + landed + reaped + doorProbe + unitNote;
        ctx.on('exec', {
            agent: agent.id,
            label,
            binding,
            exit: result.exit,
            killed: result.killed,
            ms: result.ms,
            tokens: ctx.meter.tokens(text),
        });
        return answer(text);
    },
};

// connect — the computer's resident half (the fifteenth operation;
// core/computer, docs/TRANSPORT.md). A resident is a STANDING PROCESS,
// three media in: connect(name) runs a recorded #! MCP server over
// stdio, connect(name, url) attaches a remote one over HTTP,
// connect(name, command) stands a SERVICE — a shell line whose stdout
// is its voice. For the MCP media the machine speaks the handshake,
// lists the server's TOOLS as callable "name/tool" bindings, and
// routes its NOTIFICATIONS to the WEARERS' mail; a service's voice
// lands as the same mail — the ears follow the kit (machine/names.ts),
// never the author — the machine's ears and hands, what a bounded call
// and a ≥30m clock could never express (an agent must park; a parked
// agent is deaf). The MODEL never speaks JSON-RPC — it calls a named
// tool, the machine frames the wire. Only RECORDED code stands as an
// MCP server over stdio (a resident outlives its burst; its source
// must carry a name and version the journal can relaunch); a service's
// source IS its logged command — the tool_use block at this door, and
// the DAEMON record restore re-runs. The walls are said here: one
// resident per name, the DAEMONS quota (the knob keeps its operator
// spelling), the mounted hardware, the gate.
export const connectDoor: Door = {
    tool: connectTool,
    async handle(ctx: DoorCtx, agent: any, ask: any, clipped: boolean) {
        const answer = (text: any) => reply(ask, text);
        const refuse = refuser(ctx, agent, ask, 'connect-refused', 'label');
        const { name, args, stop, url, command, stdin, port } = ask.input ?? {};
        if (typeof name !== 'string' || name.length === 0) {
            return answer(
                clipped
                    ? `[connect failed: the burst was cut before the ask finished${cure(ctx, '; ask again')}]`
                    : `[connect failed: name is required${cure(ctx, ' — connect(name) stands a recorded #! MCP server as a resident, connect(name, url) a remote one, connect(name, command) a service, connect(name, stdin: text) types a line into a standing service, connect(name, stop: true) ends one')}]`,
            );
        }
        // THE STDIN LANE — the duplex's inbound half: reading a standing
        // process is MAIL (its stdout lines), writing it is this — one
        // raw line typed onto its stdin. Its own act, walled apart from
        // the stand and the stop (a line typed into a not-yet-standing
        // service has nowhere to land; one riding a stop would be
        // silently half-obeyed); the line is DATA into a pipe, never
        // code, and the tool_use block is its whole log. The organ
        // adjudicates (machine/residents.ts write) and each verdict is
        // phrased apart (§5) — an MCP refusal that read as "not
        // standing" would send the model re-standing a healthy resident.
        if (stdin !== undefined) {
            if (typeof stdin !== 'string' || stdin.length === 0) {
                return answer('[connect refused: stdin must be a non-empty string — one line typed into the service standing under `name`]');
            }
            if (url !== undefined || command !== undefined || stop === true) {
                return answer(`[connect refused: stdin is its own act — it types into a service that ALREADY stands${cure(ctx, '; stand it first (connect(name, command)), then connect(name, stdin: …) in a call of its own')}]`);
            }
            const verdict = ctx.writeResident(name, stdin);
            if (verdict === 'missing') {
                return answer(`[connect stdin failed: nothing stands under "${name}"${cure(ctx, ' — lookup("/machine") lists who stands; a service stands first: connect(name, command)')}]`);
            }
            if (verdict === 'framed') {
                return answer(`[connect refused: "${name}" is an MCP resident — its stdin carries the protocol wire the machine itself frames, and a raw line would corrupt a frame mid-message${cure(ctx, `; speak to it through its TOOLS (a kit line "${name}/…" wears one, called as "${name}__<tool>")`)}]`);
            }
            if (verdict === 'mute') {
                return answer(`[connect refused: the mounted computer's pipe is one-way — it hears this service's stdout but cannot reach its stdin${cure(ctx, '; tell the user (the host and docker computers both can)')}]`);
            }
            ctx.on('resident-stdin', { agent: agent.id, name, bytes: stdin.length });
            return answer(`[typed into ${name}'s stdin: ${stdin.length} bytes (newline supplied when missing) — delivery to the pipe is what the machine promises; what it prints in reply arrives as its stdout mail to the wearers]`);
        }
        if (stop === true) {
            if (!ctx.residents.has(name)) {
                return answer(`[connect stop failed: nothing stands under "${name}"${cure(ctx, ' — lookup("/machine") lists the residents')}]`);
            }
            // The stop only REQUESTS: the close rides with its cause, and
            // the death — tombstone, event, letter, and the bridges
            // dropped — is reported once, by the close wire
            // (machine/residents.ts), never here. What IS said here (§5):
            // the roster leaves the wire with the resident (toolness is
            // content) — old calls in view ghost until compaction.
            const stopped = ctx.residents.get(name);
            const held = (stopped?.tools ?? []).length;
            // A stop is a RUNTIME act, the kit is the CONFIG: a worn
            // MCP goes down now but rises again at the next boot — the
            // note says so at the act, with the lasting cure (§5).
            const worn = stopped?.source === 'kit' && ctx.ears(name).length > 0;
            ctx.stopResident(name, agent.id);
            const wire = held > 0 ? ` Its ${held} tool(s) leave your wire from your next burst (old calls in view answer refusals as ghosts).` : '';
            const standing = worn
                ? ` It is still WORN — kit lines still name it, so it rises again at the next boot (the kit is the start config)${cure(ctx, `: strip the "${name}/…" lines from the wearers' prompt heads to keep it down for good`)}.`
                : '';
            // the stop's tail is MECHANISM, not warning: the machine
            // recalls its own unread letters about the ended life from
            // the stopper's mailbox (residents.ts stop — a verdict read
            // after the stop would speak for a dead life as if it
            // stood), and the plain death letter skips the hand that
            // acted (this answer IS that verdict) — other wearers hear
            // the death as mail, and a letter quoting the resident's
            // last bytes still arrives even here.
            return answer(`[resident ${name} stopped — the name is freed, its workspace stays for the next start. This answer is the stop's whole verdict for you: the death letter goes to the OTHER wearers, and the ended life's unread verdicts were recalled from your mailbox.${wire}${standing}]`);
        }
        if (ctx.residents.has(name)) {
            return answer(`[connect refused: "${name}" already stands — one resident per name${cure(ctx, '; connect(name, stop: true) ends it first (a restart is stop, then start)')}]`);
        }
        const quota = knob(ctx.policy, 'DAEMONS');
        if (ctx.residents.size >= quota) {
            return answer(`[connect refused: ${quota} residents is the wall${cure(ctx, ' — stop one first; lookup("/machine") lists who stands')}]`);
        }
        const remote = typeof url === 'string' && url.length > 0;
        const service = typeof command === 'string' && command.length > 0;
        if (remote && service) {
            return answer(
                `[connect refused: url and command are two different media — pick exactly one${cure(ctx, ': connect(name, url) attaches a remote MCP server, connect(name, command) stands a service')}]`,
            );
        }
        // THE PORT DECLARATION — the resident's ONE word about the world
        // (§11 test 3: the doors are the machine's physics; the resident
        // only declares its need). port: true rides the SERVICE medium
        // alone: an MCP resident speaks over its pipe and spends no
        // door, a remote server holds its own address. Everything
        // downstream — the lease, $PORT in the env, the journaled door,
        // the same-address restore — is the machine's deterministic
        // work, never the model's.
        if (port !== undefined && typeof port !== 'boolean') {
            return answer(`[connect refused: port must be a boolean${cure(ctx, ' — port: true declares this SERVICE serves the world; the machine leases the door, injects $PORT, and keeps it stable across restarts')}]`);
        }
        if (port === true && !service) {
            return answer(
                `[connect refused: a public door rides the SERVICE shape only${cure(ctx, ' — connect(name, command, port: true); an MCP resident speaks over its pipe and spends no door, and a remote server holds its own address')}]`,
            );
        }
        if (port === true) {
            // The exposure walls, pre-phrased (the DAEMONS precedent —
            // the model adapts to limits it is TOLD; the adapter's
            // synchronous lease-take stays the mechanism underneath):
            // a computer without doors, the DOORS quota, an exhausted
            // door table — each named with its cure.
            const ingress = ctx.computer?.ingress ?? [];
            if (ingress.length === 0) {
                return answer(
                    `[connect refused: this computer has no public doors — INGRESS is the operator's dial${cure(ctx, '; the service can still stand portless (drop port: true) and serve inside the jail')}]`,
                );
            }
            const leased = ctx.computer?.leases?.() ?? [];
            const holders = leased.map((lease: any) => `jail port ${lease.port} is leased to "${lease.holder}"`).join('; ');
            const wall = knob(ctx.policy, 'DOORS');
            if (wall > 0 && leased.length >= wall) {
                return answer(`[connect refused: ${wall} exposed resident(s) is the DOORS wall — ${holders}${cure(ctx, '; connect(<holder>, stop: true) frees a door, or the operator raises DOORS')}]`);
            }
            if (leased.length >= ingress.length) {
                return answer(`[connect refused: every public door is leased — ${holders}${cure(ctx, '; connect(<holder>, stop: true) frees one, or the operator widens INGRESS')}]`);
            }
            // THE KNOB WALL: the offered env names are the MACHINE's
            // to fill — the lease injects them at the spawn, and a
            // hand-written literal in the line SHADOWS the injection:
            // the server binds off the leased door and every letter
            // chases a socket nobody leased (the observed live tangle
            // this wall ends: PORT=<number> in the command, the
            // machine leasing another door, the author probing both
            // and trusting neither). Symbolic spellings pass — they
            // resolve to the machine's own value.
            const assigns = ctx.computer?.assigns;
            const offered = [assigns?.port, assigns?.url].filter((knobName: any): knobName is string => typeof knobName === 'string' && knobName !== '');
            const shadowed = service ? offered.find(knobName => new RegExp(`(^|[\\s;&|(])${knobName}=(?!["']?\\$)`).test(command!)) : undefined;
            if (shadowed !== undefined) {
                return answer(
                    `[connect refused: the command assigns ${shadowed} itself — that knob is the machine's: the lease injects it into the service's env, and a hand-written value shadows the lease (the server binds off the leased door; the public URL opens on nobody)${cure(ctx, `. Drop the assignment — the server just reads $${shadowed} through its own knob`)}.]`,
                );
            }
        }
        if (service) {
            // THE SERVICE lane — a standing process with a voice, no MCP
            // asked of it (docs/TRANSPORT.md THE SERVICE). Its walls:
            // the execution surface (the same transport a stdio resident
            // rides), a record-shaped name (the name composes the
            // service's persistent workspace on the disk), the gate
            // (a service line is ad-hoc code — GATE=record pins this
            // machine to recorded bodies), and args as data.
            if (!ctx.computer) {
                return refuse(
                    name,
                    `[no computer mounted: a SERVICE runs on the execution surface the operator detached (COMPUTER=off)${cure(ctx, ' — tell the user to restart without that flag; a REMOTE MCP server (connect(name, url)) still stands without one')}]`,
                );
            }
            if (typeof ctx.computer.transport !== 'function') {
                return refuse(name, `[connect refused: the mounted computer cannot hold standing processes — it answers calls only${cure(ctx, '; ask the user to mount one that can (the host and docker computers do)')}]`);
            }
            if (!NAME_RULE.test(name)) {
                const lawful = kebabize(name);
                return answer(`[connect refused: "${name}" is not a record-shaped name${lawful !== null ? cure(ctx, ` — "${lawful}" is`) : ''} — a service name is lowercase kebab (it names the service's persistent workspace and its kit line)]`);
            }
            if (ctx.policy.GATE === 'record') {
                return answer(`[connect refused: this machine runs recorded bodies only (the gate)${cure(ctx, ' — record a #! MCP server and connect(name); an ad-hoc service line does not pass')}]`);
            }
            if (args !== undefined && !(Array.isArray(args) && args.every((a: any) => typeof a === 'string'))) {
                return answer('[connect refused: args must be an array of strings — input is data, never code]');
            }
            // A DEAF STAND is allowed and SAID, never refused: the
            // unheard spool (residents.ts) already holds every line a
            // service speaks into deaf air — the startup URL, the bind
            // letter, a death's evidence — and delivers it whole the
            // moment a kit dresses, so nothing is lost by standing
            // first. A refusal here bred a live deadlock instead: it
            // taught "spawn the listener first", but a listener with
            // no standing service to wear exits at its first parked
            // turn (only a wearer of a STANDING service is never
            // reaped) — the spawned ears were always dead by the next
            // connect. Stand first, dress second is the one order that
            // works from both ends; the answer teaches it below.
        }
        if (!remote && !service) {
            // stdio: the resident runs a RECORDED #! body — the same
            // checks a call by name makes, plus the mounted hardware.
            if (!ctx.computer) {
                return refuse(name, `[no computer mounted: a STDIO resident runs recorded code and needs the execution surface the operator detached (COMPUTER=off)${cure(ctx, ' — restart without that flag, or attach a REMOTE MCP server instead with connect(name, url), which needs no computer')}]`);
            }
            if (typeof ctx.computer.transport !== 'function') {
                return refuse(name, `[connect refused: the mounted computer cannot hold residents — it answers calls only${cure(ctx, '; ask the user to mount one that can (the host and docker computers do)')}]`);
            }
            if (args !== undefined && !(Array.isArray(args) && args.every((a: any) => typeof a === 'string'))) {
                return answer('[connect refused: args must be an array of strings — input is data, never code]');
            }
            const binding = ctx.registry.lookup(name);
            if (!binding) {
                ctx.on('unbound', { agent: agent.id, name });
                return answer(`[nothing recorded under "${name}" — a stdio resident runs recorded code only${cure(ctx, ': record(name, body) an MCP server first (a published npm/pypi one is a two-line sh shim: #!/bin/sh + exec npx|uvx …), then connect(name); lookup("mcp-server-skill") is the recipe')}]`);
            }
            if (binding.blob && !textPlane(binding.media_type)) {
                return answer(`[connect refused: ${name}@v${binding.version} is media (${binding.media_type}) — only a #! body stands resident]`);
            }
            const body = ctx.resolve(binding);
            if (body === null) {
                ctx.on('dangling', { agent: agent.id, binding });
                return answer(`[${danglingText(ctx, `${name}@v${binding.version}`, binding)}]`);
            }
            if (!isCode(body)) {
                return answer(`[connect refused: ${name}@v${binding.version} is not code — no #! first line; a resident is a program${cure(ctx, ', lookup reads texts')}]`);
            }
        }
        // A recorded stdio MCP stands UNJOURNALED: its existence is the
        // kit's to govern (machine/reconcile.ts — worn names rise at
        // every boot; an unworn discovery stand lives one life). The
        // journal keeps the stands whose spec has no record home — a
        // remote's url, a service's command, door and ground.
        const verdict = await ctx.attach(name, remote ? { url } : service ? { command, args: args ?? [], ...(port === true ? { port: true } : {}) } : { args: args ?? [] }, agent.id, {
            journal: remote || service,
        });
        if (!verdict.stood) {
            // Every cause is phrased apart (§5: the refusal names the
            // cause and the cure) — a missing connector said as "the
            // server did not start" sends the model debugging a healthy
            // server for the machine's own missing hardware.
            if (verdict.why === 'wire') {
                return refuse(name, `[connect refused: this machine has no MCP connector mounted — the operator composes the machine without the mcp dependency, so no MCP resident (stdio or remote) can stand${cure(ctx, '; a SERVICE (connect(name, command)) still does; tell the user')}]`);
            }
            if (verdict.why === 'start') {
                // The service died as it started — its stderr tail is the
                // evidence that turns "did not start" into a fix.
                const evidence = verdict.tail ? `\nIts last words (stderr tail):\n${verdict.tail}` : '';
                return answer(
                    `[connect failed: the service died as it started${verdict.exit != null ? ` (exit ${verdict.exit})` : ''} — the command runs detached under /bin/sh on the ground, the same cwd your exec calls work in${cure(ctx, '; test the line with exec first (lookup("service-skill") is the shape)')}.${evidence}]`,
                );
            }
            if (verdict.why === 'doors') {
                // The declared need lost the race to a parallel stand —
                // the adapter's synchronous lease-take is the wall the
                // pre-phrasing above cannot be (§11 test 1); same cause,
                // same cure, said with the holders as they stand NOW.
                const leased = ctx.computer?.leases?.() ?? [];
                const holders = leased.length > 0 ? ` — ${leased.map((lease: any) => `jail port ${lease.port} is leased to "${lease.holder}"`).join('; ')}` : '';
                return answer(
                    `[connect refused: the service declared a public door (port: true) and none could be granted${holders}${cure(ctx, '; connect(<holder>, stop: true) frees one, or stand it portless (drop port: true) to serve inside the jail only')}]`,
                );
            }
            if (remote) {
                return answer(`[connect failed: could not reach the remote MCP server${verdict.tail ? ` — ${verdict.tail}` : ''}${cure(ctx, ' — is the URL right, the server up, and its handshake sound?')}]`);
            }
            // The handshake death carries the server's own LAST WORDS —
            // the one evidence that turns "did not start" into a fix.
            // A start that died before logging anything falls to the
            // shebang doctor: the likeliest STRUCTURAL cause is a #!
            // first line the kernel cannot launch. The source is
            // recomputed here (body is block-scoped to the guards
            // above); the same doctor the executor uses on a real ENOENT.
            const bound = ctx.registry.lookup(name);
            const shebang = shebangHint(bound ? afterHead(ctx.resolve(bound)) : null);
            const shell = shebang !== null ? ` The #! first line is the likely cause: ${shebang}.` : '';
            const evidence = verdict.tail ? `\nIts last words (stderr tail):\n${verdict.tail}` : '';
            return answer(
                `[connect failed: the resident ${verdict.exit != null ? `died during the MCP handshake (exit ${verdict.exit})` : 'did not start or never spoke MCP over stdio'}${cure(ctx, ' — a resident IS an MCP server, never a plain loop: lookup("mcp-server-skill") is the recipe (the ecosystem shim first, the handshake, a whole example)')}.${shell}${evidence}]`,
            );
        }
        const held: any = ctx.residents.get(name);
        // WHO HEARS IT — said at the stand, because standing gives nobody
        // ears: the letters land on the WEARERS (the kit, live), and an
        // unheard resident's letters wait in the spool. The answer names the ears as
        // they are NOW, so the author places them deliberately instead of
        // assuming its own mailbox.
        const heard = ctx.ears(name).map((listener: any) => listener.id);
        if (service) {
            const mailWall = knob(ctx.policy, 'DAEMON_MAIL');
            const listeners =
                heard.length === 0
                    ? `The MACHINE's own letters about it — the bind verdict with the public URL, a death's evidence — arrive to YOU as mail and wake you: park and they come. The SERVER's own stdout lines wait in a bounded spool until a kit wears it${cure(ctx, ` — to hear its voice too, add a "- ${name}/*" line under tools: in your OWN prompt's head (edit("${agent.system}", …) — the kit reads live), or spawn a listener whose prompt wears it (now that the service stands, its wearer is never reaped)`)}`
                    : `its lines arrive as mail to its wearer(s) — agent(s) ${heard.join(', ')} — and WAKE them`;
            const watched =
                typeof ctx.computer?.listening === 'function'
                    ? ' The machine watches the bind: a letter will say the exact public URL when the service takes its door, or warn when it squats a private port.'
                    : '';
            // The door sermon rides ONLY a public stand, and speaks ONLY
            // the door this service HOLDS: a listing of every ingress
            // door reads as alternatives, and a model relays a "backup"
            // URL that opens for nobody beside the machine's real one
            // (the observed live failure — a hand-composed second door
            // handed to the user, dead on click). One service, one
            // door, one spelling — the SSOT the user and the window
            // share. A portless resident owes the model no
            // bind/graft/relay teaching at all — sparing it that page
            // is the declaration's whole point.
            const doors = held?.door
                ? ` Its PUBLIC door: jail port ${held.door.port}${held.door.url ? ` at ${held.door.url}` : ''}${cure(ctx, " — the server binds 0.0.0.0 on $PORT ITSELF (every server has a port knob — a flag or an env — point it at $PORT; never bridge a private port with a relay of your own: the door forwards verbatim, a relay breaks the server's Host/Origin checks); hand the user the DOOR's URL with the path?query the server prints grafted on — a printed localhost:NNNN is the same socket's private spelling, and NO OTHER door belongs to this service: hand no second URL")}.${watched}`
                : '';
            // THE GRANT, said at the stand — which door this service's
            // env actually carries (the lease the adapter took): the
            // env must never be a guess. The lease is journaled with
            // the standing, so the machine's own reboots re-stand the
            // service on the SAME door; a deliberate stop→start is a
            // new standing and draws fresh. A command that spells the
            // door's NUMBER instead of $PORT works this life and goes
            // stale at the next — the answer says the symbolic form at
            // the one moment the literal is written.
            const literal =
                held?.door && command!.includes(String(held.door.port)) && !/\$\{?PORT\b/.test(command!)
                    ? ` The command names ${held.door.port} LITERALLY — a stop→start may lease a DIFFERENT door and the literal goes stale${cure(ctx, "; spell it $PORT (symbolic, resolved from the service's env each life)")}.`
                    : '';
            const granted = held?.door
                ? ` Its env carries PORT=${held.door.port}${held.door.url ? ` (public at ${held.door.url})` : ''} — a server that binds $PORT answers the world, and the lease holds for this service's whole life: the machine's reboots re-stand it on the SAME door.${literal}`
                : ` It wears NO public door — nothing outside reaches it, by declaration${cure(ctx, ' (a service meant for the world stands with port: true)')}.`;
            // A MOUNT lives only inside the exec call that asked for it —
            // a service command that names mnt/ starts against a path
            // that exists for nobody (the observed flail: a tree-served
            // server pointed at mnt/<volume> and died on ENOENT two
            // moves later). Said at the one moment the path is written,
            // beside the literal-port note it mirrors; a note, never a
            // refusal — a service's own cwd may legitimately hold a
            // directory named mnt.
            const mounted = /(^|[\s='"/;])mnt\//.test(command!)
                ? ` The command references mnt/ — a mount answers ONLY inside the exec call that asked for it, and a service sees no mnt/${cure(ctx, ': start from the checkout on the disk, or materialize the tree once (exec(mount: ["<volume>"], command: "cp -r mnt/<volume> <dest>")) and point the command at the copy')}.`
                : '';
            // THE MUTED VOICE — the channel law read off the command at
            // the stand (the literal-port note's twin): a top-level
            // stdout redirect (> or >>; stderr's own 2>> and a >&2 dup
            // excluded) sends every line into a file, and the machine
            // hears NOTHING — the stand answer would otherwise promise
            // mail no letter can ever honor (the observed live failure:
            // an event bridge stood with ">> log 2>&1", its wearer deaf
            // while every event sat in the file). A scent, never a wall:
            // a server heard through its port alone mutes deliberately
            // and legally.
            const gagged = /(?<![2>&])>>?(?!&)/.test(command!)
                ? ` WARNING: the command REDIRECTS STDOUT — the machine will hear NOTHING from this service: stdout IS its voice, and every line now lands in a file nobody is woken by (letters are journaled anyway; a voice log buys nothing).${cure(ctx, ' To be heard, drop the redirect: keep stderr as the on-disk log (2>>name.log) and thin chatter with a filter (| grep --line-buffered <real events>). A deliberate mute — a server heard through its port alone — is fine.')}`
                : '';
            return answer(
                `[service ${name} up — "${echoLine(command)}" runs detached from your bursts, ON YOUR GROUND${held?.cwd ? ` (cwd ${held.cwd} — the files your exec calls wrote are what it sees, at the same relative paths)` : ''}.${mounted}${gagged} Its stdout is its VOICE: one line = one letter${cure(ctx, ` (route chatter to stderr — 2>>name.log — or thin it with a filter, NEVER by redirecting stdout itself; DAEMON_MAIL, ${mailWall}/hour, is the wall)`)}; a service offers no TOOLS — this voice and connect("${name}", stdin: <line>) are its whole surface. ${listeners}.${granted}${doors} It survives restarts (the machine re-stands the same command at boot); connect("${name}", stop: true) ends it and its whole process tree — death arrives as mail.]`,
            );
        }
        const tools: any[] = held?.tools ?? [];
        const names = tools.map((t: any) => `${name}/${t.name}`);
        const roster =
            names.length > 0
                ? `${names.length} tool(s): ${names.join(', ')}${cure(ctx, ` — a kit line ("${name}/<tool>", or "${name}/*" for the whole roster) in a prompt's head wears one, called as "${name}__<tool>"`)}`
                : 'no tools (a notify-only bridge)';
        const ears =
            heard.length === 0
                ? `The MACHINE's own letters about it (a death's evidence) reach YOU as mail; its NOTIFICATIONS wait in a bounded spool until a prompt's kit wears it${cure(ctx, `: wearing (any "${name}/…" line) makes that agent its client, tools on the wire AND its letters as mail, the already-spoken ones first; put the line in the prompt of whoever should wake`)}`
                : `its notifications arrive as mail to its wearer(s) — agent(s) ${heard.join(', ')}`;
        // The reconcile marks the worn flag — wearing governs the name
        // from this boundary on (a worn stand the kit will keep).
        await ctx.reconcile(null);
        // LIFETIME, by the demand law (machine/reconcile.ts): worn —
        // the machine keeps it standing, reboots included; unworn — a
        // discovery stand, one life, and it yields its slot when a
        // worn server needs one. Said at the stand, where the cure
        // (one kit line) is cheapest. A remote's stand is journaled
        // and rises regardless — its spec has no record home (a
        // two-line recorded shim makes it kit-governed too:
        // lookup("mcp-server-skill")).
        const lifetime = remote
            ? 'It survives restarts (the journal re-stands it), its cwd persists across starts'
            : heard.length > 0
              ? 'While a live kit wears it the machine keeps it STANDING — reboots included; the last wearer leaving takes it down; its cwd persists across starts'
              : `Nobody wears it, so it stands UNWORN: one life only (it will NOT rise at the next boot), and it yields its slot when a worn server needs one${cure(ctx, ` — wear it (a "${name}/…" kit line) to make the machine keep it`)}; its cwd persists across starts`;
        return answer(
            `[resident ${name} up — MCP server ${remote ? `at ${url}` : `from ${name}@v${held?.version}`}, detached from your bursts. ${roster}. ${ears}. ${lifetime}; connect("${name}", stop: true) ends it — death arrives the same way.]`,
        );
    },
};
