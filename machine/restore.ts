import { compactKey, spanKey, SEED_MARK } from './compacting.ts';
import { sealLetter } from './crossing.ts';
import { Agent } from '../core/agent/index.ts';
import { Port } from '../core/port/index.ts';
import { MESSAGE, EPISODE, BIND, SPAWN, EXIT, FOCUS, PARK, FAULT, SUBSCRIBE, UNSUBSCRIBE, ADDRESS, DAEMON, RETRACT, sameSpace } from '../core/store/index.ts';
import { textPlane } from '../core/blob/index.ts';
import { unpack } from '../core/vector/index.ts';
import type { RestoreCtx } from './ctx.ts';

// The resurrection — replay the archive into the run's carriers.
// The journal rebuilds memory and the registry through their ordinary
// writes (the caches derive themselves), the counters resume past
// everything the archive has seen — episode numbers, trajectory
// coordinates, agent ids — and the agent table wakes from its PARK
// records (latest per agent): same identity, same context with the
// coordinates every message was born with, same episode-in-progress.
// An agent never exits; it parks through power-off. Boot bindings
// are not in the journal (they precede the trajectory and are
// rebound at every boot), so replayed versions land exactly as they
// were. Idempotence lives with the caller (the machine memoizes the
// one replay); this function is the single pass itself.
export async function restore(ctx: RestoreCtx) {
    let episodes = 0;
    let bindings = 0;
    let woken = 0;
    let strays = 0; // bound carriers the crash-cut journal left in no view — claimed below, counted on the glass
    let focus = null; // the LAST focus fact in journal order — newer outvotes stale
    // The replay is one pass over the journal into one transient
    // TABLE of the trajectory (seq -> message) — MESSAGE records
    // feed it directly, old-dialect EPISODE/PARK copies feed it too,
    // so mixed archives dereference uniformly. Everything else is
    // cursors over that table (CANON §8).
    const table = new Map(); // seq -> {role, content}: the trajectory, transient to this replay
    const lines = new Map(); // agent -> [{seq, at}]: own WAL entries, stream-ordered
    const births = new Map(); // agent -> SPAWN record
    const anchors = new Map(); // agent -> {at, window, park}: the latest context cursor
    const parked = new Map(); // agent -> latest PARK record (shutdown metadata)
    const exits = new Set(); // agents whose life ENDED — one EXIT settles it forever (ids never reuse)
    const residents = new Map(); // name -> latest DAEMON record still standing (a tombstone clears it)
    const bound = new Set<number>(); // every trajectory coordinate a BIND ever named — the carrier refill reads it
    const texts = new Set<string>(); // every content-plane text ref already refilled — one fetch per ref
    const derivations = new Map(); // n -> {key, adoptKey, seed}: staged realisation rows — applied after the replay, MINUS the retracted (§10: a retracted episode's seed never adopts at cost zero)
    const retracted = new Set<number>(); // episodes whose LATEST retract/restore toggle left them retracted
    const LOST = Object.freeze({ role: 'user', content: '[a message lost to a degraded archive]' }); // §5: the loss is said
    // Old-dialect records carry their messages VERBATIM (the pre-WAL
    // dialect — old journals hold it forever, §10); replay splices them
    // back into the transient table
    // at the seqs they were born with, so a mixed archive dereferences
    // uniformly. EPISODE spells the array `episode`, PARK spells it
    // `messages` — one splice, two field names, one home.
    const hydrate = (messages: any, seqs: any) => {
        if (!messages) return;
        seqs?.forEach((seq: any, i: any) => {
            if (seq !== null) table.set(seq, messages[i]);
        });
    };
    let at = 0;
    if (ctx.store) {
        for await (const record of ctx.store.replay()) {
            at++;
            // A GUEST record is a tenancy log the machine WITNESSED
            // (the harness socket's foreign plane), never a native life
            // this driver computed: its seqs are a foreign plane's own
            // coordinates — folded here they would collide with the
            // native table (one seq, two messages) and inflate the id
            // clock. The foreign readers (backlog(plane), the planes
            // rail) replay it themselves.
            if (record.guest === true) continue;
            if (record.kind === MESSAGE) {
                // The message's meta rides back with it (§10 growth): `stop`
                // keeps a budget-cut turn OWED across the boundary, `note`
                // keeps a seed classified without prose, `model` keeps WHICH
                // model spoke the burst (§8/§15 — the prior plane's resolver
                // identity), `letter` keeps a world line's provenance so a
                // resurrected letter never reads as the operator's own.
                // Absent on old rows — the old meaning: a plain message, an
                // unknown model.
                const meta = {
                    ...(record.stop ? { stop: record.stop } : {}),
                    ...(record.note ? { note: record.note } : {}),
                    ...(record.model ? { model: record.model } : {}),
                    ...(record.letter ? { letter: record.letter } : {}),
                };
                table.set(record.seq, { role: record.role, content: record.content, ...(Object.keys(meta).length > 0 ? { meta } : {}) });
                if (!lines.has(record.agent)) lines.set(record.agent, []);
                lines.get(record.agent).push({ seq: record.seq, at });
                ctx.bumpSeq(record.seq);
            } else if (record.kind === EPISODE) {
                hydrate(record.episode, record.seqs);
                const segment = record.episode ?? (record.seqs ?? []).map((seq: any) => table.get(seq) ?? LOST);
                // Foreign-space vectors never serve: addresses embedded
                // by a DIFFERENT embedder — or under NO stamp at all (a
                // legacy space, read fail-closed: core/store sameSpace,
                // CANON §15) — degrade to 'committed unaddressed':
                // readable, re-addressable by the repair pass, never
                // silently wrong.
                const same = sameSpace(record, ctx.embedder?.id ?? null);
                // unpack reads every dialect the journal ever spoke —
                // packed 'i8:' strings and the float-era arrays alike
                const addresses = same ? (record.addresses ?? []).map(unpack) : (record.addresses ?? []).map(() => null);
                if (!same) ctx.on('foreign-addresses', { n: record.n, embedder: record.embedder ?? null });
                ctx.memory.commit(record.n, segment, addresses, record.by, record.seqs ?? null);
                ctx.bumpEpisodes(record.n);
                for (const seq of record.seqs ?? []) ctx.bumpSeq(seq);
                if (record.window) {
                    anchors.set(record.by, { at, window: record.window });
                    for (const seq of record.window) ctx.bumpSeq(seq);
                }
                // The journal row is the realisation row (CANON §4): a
                // keyed compaction resurrects as a paid derivation. The
                // window's head realises the key ONLY when it IS a seed —
                // known by its META first (the note the rebase stamped),
                // by SEED_MARK for pre-note archives (§10's aging reader,
                // the swap's own prior-seed test). After an EMPTY
                // projection the head is a plain world line, and adopting
                // it would hand the world's words seed provenance (§6);
                // a CUT projection (record.cut, §2's honest stop) never
                // realises either — a truncated seed must not replay as
                // the paid answer. Staged, not applied: a RETRACT later
                // in the journal kills the row (§10 — a retracted
                // episode's seed never adopts at cost zero).
                if (record.skill && record.model && record.window && !record.cut) {
                    const head = table.get(record.window[0]);
                    const seed = head?.content;
                    const isSeed =
                        head?.role === 'assistant' &&
                        typeof seed === 'string' &&
                        seed !== '' &&
                        (head.meta?.note?.kind === 'seed' || SEED_MARK.test(seed));
                    if (isSeed) {
                        derivations.set(record.n, {
                            key: compactKey(record.skill, record.model, record.seqs, record.system ?? null),
                            adoptKey: spanKey(record.skill, record.model, segment, record.system ?? null),
                            seed,
                        });
                    }
                }
                episodes++;
            } else if (record.kind === ADDRESS) {
                // The amendment: a repair pass re-addressed an episode
                // that committed unaddressed. Journal order puts it
                // after the EPISODE row it amends, and readdress only
                // fills gaps — a live address is never overwritten.
                // Same foreign-space law as EPISODE: a different
                // embedder's vectors never serve; the gap stays, and
                // this run's own repair pays it in today's space.
                if (sameSpace(record, ctx.embedder?.id ?? null)) ctx.memory.readdress(record.n, (record.addresses ?? []).map(unpack));
                else ctx.on('foreign-addresses', { n: record.n, embedder: record.embedder });
            } else if (record.kind === RETRACT) {
                // The memory tombstone replayed — latest record per n wins
                // (a restore:true lifts an earlier retract). The EPISODE it
                // names committed earlier in journal order, so the episode
                // exists by now; retract/unretract touch the index AND the
                // staged derivation rows (applied after the replay): a
                // retracted episode leaves search and the realisation
                // table together, and a restore returns both.
                if (record.restore) {
                    ctx.memory.unretract(record.n);
                    retracted.delete(record.n);
                } else {
                    ctx.memory.retract(record.n);
                    retracted.add(record.n);
                }
            } else if (record.kind === SUBSCRIBE) {
                const same = sameSpace(record, ctx.embedder?.id ?? null);
                ctx.board.stand(record.agent, { query: record.query, vector: same ? record.address : null, embedder: record.embedder });
            } else if (record.kind === UNSUBSCRIBE) {
                ctx.board.retire(record.agent, record.query);
            } else if (record.kind === BIND) {
                if (record.tombstone) ctx.registry.unbind(record.name);
                else {
                    const grown = { ...(record.by ? { by: record.by } : {}), ...(record.volume ? { volume: record.volume } : {}) };
                    ctx.registry.bind(
                        record.name,
                        record.blob
                            ? { blob: record.blob, media_type: record.media_type, ...grown }
                            : { seq: record.seq ?? null, ...(record.use ? { use: record.use } : {}), ...grown },
                    );
                    // the content carrier refills — a content-plane TEXT
                    // bind (an acquired record) holds its body in RAM
                    // again, exactly as the live bind held it; each ref
                    // fetched once, a lost blob stays a dangling the
                    // sweep below names
                    if (record.blob && textPlane(record.media_type) && !texts.has(record.blob)) {
                        texts.add(record.blob);
                        const data = ctx.store ? await ctx.store.get(record.blob) : null;
                        if (data != null) ctx.holdBlobText(record.blob, Buffer.from(data, 'base64').toString('utf8'));
                    }
                }
                if (record.seq != null) bound.add(record.seq); // every version's carrier, pins included
                ctx.bumpSeq(record.seq);
                bindings++;
            } else if (record.kind === SPAWN) {
                births.set(record.agent, record);
                ctx.bumpIds(record.agent);
                ctx.bumpEpisodes(record.episode);
            } else if (record.kind === EXIT) {
                exits.add(record.agent);
                ctx.bumpIds(record.agent);
            } else if (record.kind === DAEMON) {
                // Standing residents, like the board's interests: the
                // latest record per name wins — a tombstone (the door's
                // stop, the flood wall, a self-death) clears the name;
                // shutdown wrote none, so what stood at power-off
                // stands here again.
                if (record.tombstone) residents.delete(record.name);
                else residents.set(record.name, record);
            } else if (record.kind === FAULT) {
                // a fault's seq is a real M coordinate (driver.ts mints it
                // from the same clock) — resume past it, or the next life
                // would hand its coordinate to a message
                ctx.bumpSeq(record.seq);
            } else if (record.kind === FOCUS) {
                focus = record.agent;
            } else if (record.kind === PARK) {
                hydrate(record.messages, record.seqs);
                parked.set(record.agent, record);
                anchors.set(record.agent, { at, window: record.window ?? record.seqs ?? [], park: record });
                for (const seq of record.window ?? record.seqs ?? []) ctx.bumpSeq(seq);
                ctx.bumpEpisodes(record.episode);
                if (record.focused) focus = record.agent;
            }
        }
        // The staged realisation rows land — minus the retracted (§10:
        // retraction reaches the derivation caches; the journal's own
        // toggle order decided who survived). The value carries its
        // episode so a LIVE retract can find and drop it too
        // (machine/door-recall.ts).
        for (const [n, row] of derivations) {
            if (retracted.has(n)) continue;
            ctx.realisations.set(row.key, { seed: row.seed, n });
            ctx.adoptions.set(row.adoptKey, { seed: row.seed, n });
        }
        // Assemble the agent table: every agent the journal ever named
        // (SPAWN; a PARK alone still witnesses an agent on old-dialect
        // archives, which journal no SPAWN),
        // MINUS the dead — an EXIT is forever, so an exited agent never
        // wakes and its board interests die with it (the trajectory
        // it lived stays: memory and bindings into it still resolve).
        // A context is its latest cursor's window plus every own
        // WAL entry that landed after that cursor — a crash-cut run
        // resumes mid-stretch.
        for (const id of exits) ctx.board.drop(id);
        const ids = [...new Set([...births.keys(), ...parked.keys()])].filter(id => !exits.has(id)).sort((a, b) => a - b);
        for (const id of ids) {
            const park = parked.get(id);
            const anchor = anchors.get(id);
            const own = lines.get(id) ?? [];
            const base =
                anchor === undefined
                    ? []
                    : anchor.park?.messages
                      ? anchor.park.messages.map((message: any, i: any) => ({ ...message, seq: anchor.park.seqs?.[i] ?? null }))
                      : anchor.window.map((seq: any) => ({ ...(table.get(seq) ?? LOST), seq }));
            const tail = own
                .filter((entry: any) => anchor === undefined || entry.at > anchor.at)
                .map((entry: any) => ({ ...(table.get(entry.seq) ?? LOST), seq: entry.seq }));
            const window = [...base, ...tail];
            if (window.length === 0) continue;
            const agent = new Agent(park?.system ?? births.get(id)?.system ?? 'init', null, ctx.tick, null, ctx.meter);
            agent.id = id;
            agent.mailbox = new Port();
            for (const { role, content, seq, meta } of window) agent.m.append(role, content, seq, meta ?? null);
            agent.m.observe(ctx.wal(id)); // the tap goes live only past the replayed history
            // The tool shape survives the boundary as what it is: SPAWN's
            // birth facts re-arm the SIGCHLD (whom the child answers), the
            // park's `answered` keeps a delivered answer delivered — the
            // driver's gate reads both off the agent exactly as it did in
            // the life before. Old archives carry neither: author stays
            // undefined, the old meaning (an interactive life owes nobody).
            const birth = births.get(id);
            if (birth?.background) agent.author = birth.by;
            if (birth?.detach) agent.detached = true; // the declared standing life stands again (§17); absent on old archives — the old meaning
            agent.answered = park?.answered === true;
            // The crossing notes the machine still owed at power-off
            // (seed-loss, an empty projection) re-arm exactly as parked —
            // the resurrected agent's first bare world line rides them
            // (machine/pin.ts crossingNote). Absent on old archives: the
            // old meaning, nothing owed.
            agent.crossing = park?.crossing ?? null;
            // The in-progress episode number: a park preserved it; a
            // crash burned it at snapshot — burn another, numbers are
            // names, not density.
            agent.episode = anchor?.park
                ? anchor.park.episode
                : anchor !== undefined
                  ? ctx.nextEpisode()
                  : (births.get(id)?.episode ?? ctx.nextEpisode());
            ctx.agents.set(id, agent);
            ctx.bumpIds(id);
            woken++;
            if (ctx.fg() === undefined || id === focus) ctx.setFg(agent.id);
            ctx.on('wake', { agent: agent.id, system: agent.system, episode: agent.episode, size: agent.m.size });
        }
        // The carrier table refills — §8 total at the read side, by
        // construction: EVERY bound coordinate whose bytes the journal
        // holds lands in the machine's carrier table, exactly as a live
        // bind lands there (ctx.bind), so resolution after a resurrection
        // is the same one lookup as before it. "The body was lost with
        // its carrier" is said only when the WAL itself lost the bytes
        // (a degraded archive — the one honest dangling left). Runs
        // BEFORE the residents rise: a stdio resident's body resolves
        // through this table. The strays count on the glass:
        // how many bound carriers the crash-cut journal left
        // in NO view (no committed episode, no live window) — claimed
        // here, counted and said (§5).
        for (const seq of bound) {
            if (!table.has(seq)) continue; // the WAL truly lost it — dangling stays honest
            ctx.carriers.set(seq, table.get(seq));
            if (ctx.memory.find(seq) === null && ![...ctx.agents.values()].some((agent: any) => agent.m.indexOf(seq) >= 0)) strays++;
        }
        // The residents stand up again — AFTER the agent table, so a
        // relaunch's first lines have mailboxes to land in; an MCP
        // server at the tool's CURRENT version (the registry replayed
        // above is the one source of the body), a SERVICE at the
        // command its DAEMON record carries (the journal is the one
        // source of the line — a standing service outlives the power
        // boundary exactly as its MCP siblings do). A miss — a retired
        // or dangling tool, a dead command, an unreachable remote, a
        // computer that cannot hold residents — is said to the WEARERS
        // as mail (the ears follow the kit — theirs just went deaf) and
        // named on the glass, never fatal: a machine must boot past its
        // lost ears.
        for (const record of residents.values()) {
            // The recorded DOOR and GROUND ride the spec whole: a
            // service that served the world re-claims ITS port (the
            // lease is the journal's fact, order-proof), never a fresh
            // draw that would shuffle public addresses at every reboot,
            // and re-stands on the SAME ground it stood on. Absence
            // reads as the old meaning (§10): portless, and the
            // per-name cwd of records written before the ground.
            const spec = record.url
                ? { url: record.url }
                : record.command
                  ? { command: record.command, args: record.args ?? [], ...(typeof record.door === 'number' ? { door: record.door } : {}), ...(typeof record.ground === 'string' ? { ground: record.ground } : {}) }
                  : { args: record.args ?? [] };
            const stood = await ctx.attach(record.name, spec, record.by, { journal: false });
            if (!stood.stood) {
                ctx.on('resident-down', { name: record.name });
                // The MACHINE's own words about a resident, zero outside
                // bytes — so it rides via 'machine' (trust self), never
                // 'resident' (trust external): a machine letter drawn
                // with the prompt-injection caution mark is exactly
                // the blur the trust axis exists to prevent. `from`
                // still names the resident the letter is ABOUT.
                const letter = sealLetter(
                    { via: 'machine', from: record.name },
                    `[resident ${record.name} did not rise at restore — its source no longer resolves to code, its command died as it started, its remote is unreachable, or this machine's computer cannot hold residents; record the tool again or start it anew]`,
                );
                for (const to of ctx.ears(record.name)) to.mailbox.put(letter);
            }
        }
    }
    // THE DEMAND PASS at the power boundary — the kit is the start
    // config: what the live kits wear (every woken agent's prompt,
    // and the boot prompt even before its agent is born) STANDS
    // before any burst — the machine's eyes exist from power-on, no
    // second manifest to drift (machine/reconcile.ts — the same law
    // every later boundary holds: spawn, kill/exit, and each registry
    // act). Runs AFTER the journal's own residents rose, so a
    // replayed stand is never doubled; prior demand is empty at a
    // boot, so every worn name is an entry and stands — a failed
    // stand retries at every boot, said each time (§5). The stand is
    // NOT journaled: existence derives from the kit at every boot,
    // so a stripped line stands nothing tomorrow, and a deliberate
    // stop holds for one life (the kit is configuration, a stop is a
    // runtime act — the human's lasting veto is the kit edit, one
    // record, GOAL.md). No archive gate: an ephemeral machine is
    // virgin at every boot, and its furniture stands the same way.
    await ctx.reconcile(null);
    // The boot resolution sweep (§5 at the power boundary): every head
    // the registry lists must dereference, and one that does not is
    // COUNTED AND NAMED here, at the boundary, not discovered one lookup
    // at a time in a view days later.
    // Boot texts (seq null) resolve from the boot table, media heads
    // live on the blob plane — both outside this sweep's question; a
    // content-plane TEXT head (an acquired record) is in it — its body
    // must have refilled above, or the archive lost the bytes.
    const dangling = ctx.registry.names.filter((name: any) => {
        const head = ctx.registry.lookup(name);
        if (head === null) return false;
        if (head.blob) return textPlane(head.media_type) && ctx.read(name) === null;
        return head.seq !== null && ctx.read(name) === null;
    });
    // Strays are counted and said (§5): a nonzero count names how many
    // bound carriers the crash-cut journal left in no view — claimed
    // here, not lost.
    ctx.on('restore', {
        episodes,
        bindings,
        agents: woken,
        ...(strays > 0 ? { strays } : {}),
        ...(dangling.length > 0 ? { dangling } : {}),
    });
    return { episodes, bindings, agents: woken };
}
