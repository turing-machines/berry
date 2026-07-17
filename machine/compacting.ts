import { createHash } from 'node:crypto';
import { compact, cut } from './compact.ts';
import { PROJECTION, PROJECTION_ID } from './boot.ts';
import { frontmatter } from '../core/tools/index.ts';
import { afterHead } from '../core/registry/index.ts';
import { messageText } from '../core/memory/index.ts';
import { pack } from '../core/vector/index.ts';
import { EPISODE, ADDRESS } from '../core/store/index.ts';
import { canonical } from '../core/std/index.ts';
import type { CompactCtx } from './ctx.ts';

// The compaction TRANSPORT — the machine's half of floor 1 (compact.ts holds the
// skill and the cut rule; this module performs the act): the snapshot
// takes the write intent at a boundary, the projection and the
// addressing run off the log in the background, and the swap commits.
// Every function here works over the machine's open form (the ctx the
// Machine hands its own organs) plus the one agent it acts on.

// A message's plain text — content only, NO author tags (a transcript
// line inside a rider seeds transcript roleplay).
export function plainText({ content }: any) {
    if (typeof content === 'string') return content;
    return content
        .filter((block: any) => block.type === 'text')
        .map((block: any) => block.text)
        .join('\n');
}

// The exact-value subset of a seed the loss detector watches (see
// swap): digit-bearing tokens — numbers, dates, ports, codenames,
// versioned ids. Partial BY DESIGN and said so: a pure-name fact
// (a person, a vendor) is invisible to this net.
// The machine's OWN forms are stripped first — bookkeeping, not carried
// facts, and each is recoverable by construction so its "loss" is
// definitionally false: the provenance suffix (episode numbers), blob
// addresses (content-addressed — the plane holds them; sha256:… and the
// same hash undressed), and version pins (@vN — the registry's line,
// lookup answers any of it forever); unstripped, they are noise that
// trains the reader to skip the one warning built to be read.
export function seedValues(text: any) {
    const bare = text
        .toLowerCase()
        .replace(/\(episode \d+[^)]*\)/g, '')
        .replace(/sha256:[0-9a-f]+/g, '')
        .replace(/\b[0-9a-f]{40,64}\b/g, '')
        .replace(/@v\d+\b/g, '');
    // Pure one-or-two-digit integers are counting dust — episode numbers,
    // list indexes, retry counts — not standing facts: dust beside the
    // one warning built to be read is how the warning stops being read.
    // The net is partial BY DESIGN and says so; this names one more hole.
    return new Set(
        (bare.match(/[\w./:-]*\d[\w./:-]*/g) ?? []).filter((token: any) => token.length > 1 && !/^\d{1,2}$/.test(token)),
    );
}

// The loss comparison — ONE definition for the detector and its tests:
// exact values the PRIOR notes carried that the whole POST-SWAP WINDOW
// dropped. The window is the new seed plus the verbatim tail (§5
// honesty, not a heuristic): a value still standing in the tail is not
// lost, and an alarm over it is false.
export function lostValues(prior: any, window: any): string[] {
    const carried = seedValues(window);
    return [...seedValues(prior)].filter((value): value is string => !carried.has(value));
}

// The seed's provenance mark — the "(episode N …)" suffix old-dialect
// seeds carry. An AGING READER only: no writer stamps it (§6: the seed
// lands pure — the machine adds no words in the model's role;
// provenance is META), but old archives replay
// forever (§10), and their seeds are known by nothing else. Readers: the
// window's seed classifier (machine/crossing.ts noteOf) and swap's
// prior-seed test. No `g` flag — stateless, safe to share.
export const SEED_MARK = /\(episode (\d+) /;

// The compaction skill's identity for the derivation key (CANON §4): the
// RUNNING text's own ledger while the boot binding stands — a mounted
// volume's compact journals the identity its OWN head declares, never
// the shipped file's (two texts must never share one identity); a head
// that declares none is identified by its content digest — a digest
// cannot be forgotten to bump. A runtime rebind is a different skill
// and says so by registry version.
export function skillId(ctx: Pick<CompactCtx, 'registry' | 'resolve'>) {
    const held = ctx.registry.lookup('compact');
    const version = held?.version ?? 1;
    if (version !== 1) return `compact@v${version}`;
    const body = held === null ? null : ctx.resolve(held);
    if (body === null) return PROJECTION_ID; // a dangling binding degrades to the shipped projection (snapshot) — the shipped ledger tells its truth
    const declared = (frontmatter(body) as any)?.metadata?.identity;
    return typeof declared === 'string' ? declared : `compact#${createHash('sha256').update(body).digest('hex').slice(0, 12)}`;
}

// The declared derivation key of one compaction: what is being condensed
// (the span's trajectory coordinates), by which skill text, on which
// model, under which SYSTEM (its digest — the projection runs under the
// agent's S, and a seed projected under one self must not replay under
// another). Computable BEFORE the burst — that is what makes replay a
// lookup, not a hope. Canonically encoded (core/canonical.ts): a key has
// one byte-form, ever. `system` absent reads as the old key form (§10
// growth) — old journal rows keep realising under the key they declared.
export function compactKey(skill: any, model: any, seqs: any, system: any = null) {
    return canonical({ skill, model, seqs: seqs ?? [], ...(system ? { system } : {}) });
}

// One message's identity line for the span digest: role plus content —
// prose whitespace-collapsed, TOOL TRAFFIC in its canonical byte-form
// (two spans differing only in tool calls or results are two different
// worlds and must not adopt one seed).
const spanLine = (message: any) =>
    `${message.role}: ${
        typeof message.content === 'string'
            ? message.content.toLowerCase().replace(/\s+/g, ' ').trim()
            : canonical(message.content)
    }`;

// The span's CONTENT identity: the departing prefix digested whole —
// roles, prose and tool traffic — what adoption matches on, under the
// same (skill, model, system) world as the realisation key.
export function spanKey(skill: any, model: any, prefix: any, system: any = null) {
    const text = prefix.map(spanLine).join('\n');
    return canonical({ skill, model, span: createHash('sha256').update(text).digest('hex'), ...(system ? { system } : {}) });
}

// The snapshot — compaction's write intent, taken at a boundary. A
// snapshot is a pointer (the ratchet: the prefix is immutable
// forever, no copy-on-write needed): the cut index divides the
// context into a departing prefix and a live tail. The agent's
// episode number advances NOW — the tail is already the next
// episode — and the projection and the addressing run off the log,
// in the background: the agent keeps working, the world is never
// blocked. The registry never hears about any of this: addresses
// are trajectory coordinates, and the cut moves none of them.
// Refused when the whole context is one open exchange (nothing
// compactable yet).
export function snapshot(ctx: CompactCtx, agent: any) {
    // The model is part of the compaction's DECLARED key (CANON §4);
    // a machine without one projects nothing — the policy re-samples at
    // the next boundary, honestly and forever.
    const model = ctx.model;
    if (model === undefined) return;
    const messages = agent.m.read();
    const at = cut(messages);
    if (at === 0) return;
    const compacting: Record<string, any> = {
        episode: agent.episode,
        cut: at,
        prefix: messages.slice(0, at),
        seqs: agent.m.seqs().slice(0, at), // the departing range of the trajectory
        seed: null,
        addresses: null,
        error: null,
        settled: null,
    };
    agent.compacting = compacting;
    agent.episode = ctx.nextEpisode(); // write intent: the tail is the next episode already
    ctx.on('compact', {
        agent: agent.id,
        episode: compacting.episode,
        size: agent.m.size,
        cut: at,
        of: messages.length,
        version: ctx.registry.lookup('compact').version,
    });
    // The projection runs the 'compact' artifact as a skill over the
    // prefix — a burst off the log, under the same system prompt,
    // without tools; the addressing runs beside it. Models are
    // conjured per burst, so the background work contends with
    // nothing. The swap lands right here, in the continuation: the
    // context keeps its identity across a rebase (core/messages.ts),
    // so the swap is safe at any moment of the driver's schedule —
    // parked, mid-dispatch, with a burst in flight. settled never
    // rejects: a projection fault parks in compacting.error and is
    // thrown by the driver at its next boundary, on the machine's
    // clock. After shutdown the swap is skipped: the flush commits
    // the whole context instead (see the machine's park).
    const system = ctx.system(agent);
    // A dangling compaction artifact degrades to the boot projection — the
    // machine's first skill is also its fallback. The head is a
    // declaration, never orders: what the model executes is the body
    // below it (afterHead — the same law every exec point obeys).
    const projection = afterHead(ctx.resolve(ctx.registry.lookup('compact'))) ?? PROJECTION;
    const skill = skillId(ctx);
    compacting.skill = skill;
    compacting.model = model.id; // the declared identity — swap journals THIS, not whatever hardware stands later
    // S is part of the declared key (CANON §4): the projection runs
    // under the agent's system, and a seed projected under one self
    // must not replay or adopt under another. The digest, not the
    // text — the key stays one canonical line.
    compacting.system = createHash('sha256').update(system.join('\n')).digest('hex');
    compacting.key = compactKey(skill, model.id, compacting.seqs, compacting.system);
    const project = () =>
        compact(model, compacting.prefix, (token: any) => ctx.on('seed', { agent: agent.id, token }), system, projection, ctx.store);
    compacting.settled = (async () => {
        try {
            // The spreadsheet property (CANON §4): a key already paid
            // replays its seed as a lookup — no burst. Addressing
            // still runs (vectors are a different derivation).
            const adoptKey = spanKey(skill, model.id, compacting.prefix, compacting.system);
            compacting.adoptKey = adoptKey;
            const prior = ctx.realisations.get(compacting.key) ?? ctx.adoptions.get(adoptKey);
            if (prior !== undefined) {
                ctx.on(ctx.realisations.has(compacting.key) ? 'compact-replayed' : 'compact-adopted', {
                    agent: agent.id,
                    episode: compacting.episode,
                });
            }
            let [projected, addresses] = await Promise.all([
                prior !== undefined ? Promise.resolve({ seed: prior.seed, stop: null }) : project(),
                address(ctx, agent, compacting.prefix),
            ]);
            compacting.addresses = addresses;
            // CANON §2 (write-back): a projection is ACCEPTED only on a
            // non-empty seed with an honest stop. EMPTY (the model spent
            // its burst without one visible token) and CUT (the budget
            // ended the projection mid-line) are both unaccepted —
            // retried once, never tolerated. Eviction without write-back
            // is the one failure a memory hierarchy may never commit
            // silently; what survives a failed retry is said, not
            // hoped (§5): the swap queues the crossing note.
            if (projected.seed === '' || projected.stop === 'max_tokens') {
                ctx.on('recompact', { agent: agent.id, episode: compacting.episode, ...(projected.stop === 'max_tokens' ? { cut: true } : {}) });
                projected = await project();
            }
            compacting.seed = projected.seed;
            // A seed still cut after the retry lands (it carries more
            // than nothing) but is NAMED as cut — the crossing note says
            // it, and it never enters the realisation table: a truncated
            // seed must not replay as the paid answer.
            compacting.cutSeed = projected.stop === 'max_tokens';
            if (!ctx.down()) swap(ctx, agent);
            // A proven embedder contact pays old addressing debts too:
            // any vector landing above means the embedder is back —
            // the repair pass re-addresses what earlier compactions lost.
            if (compacting.addresses.some((vector: any) => vector !== null)) void repair(ctx);
        } catch (err: any) {
            compacting.error = err;
        }
    })();
}

// The addressing half of the background compaction. The commit must land
// even when the embedder is down, or every pointer into the episode
// dangles and the machine dies of a lost address. Null addresses
// mean "committed unaddressed": physically readable, invisible to
// recall's meaning search — a DEBT the repair pass below pays, not a
// terminal state. embedAll settles per message (the adapter contract),
// so one slow embed costs its own address, never the batch; whatever
// is lost is counted and said (§5), and the try/catch stays as the
// wall against a non-conforming embedder.
export async function address(ctx: CompactCtx, agent: any, prefix: any) {
    ctx.on('addressing', { agent: agent.id, messages: prefix.length });
    if (ctx.embedder === null) {
        ctx.on('embed-down', { agent: agent.id, op: 'commit', lost: prefix.length, of: prefix.length });
        return prefix.map(() => null); // committed unaddressed: readable, invisible to meaning search
    }
    try {
        const addresses = await ctx.embedder.embedAll(prefix.map(messageText));
        const lost = addresses.filter((vector: any) => vector === null).length;
        if (lost > 0) ctx.on('embed-down', { agent: agent.id, op: 'commit', lost, of: prefix.length });
        return addresses;
    } catch {
        ctx.on('embed-down', { agent: agent.id, op: 'commit', lost: prefix.length, of: prefix.length });
        return prefix.map(() => null);
    }
}

// The repair pass — write-back for the addressing debt (CANON §2's
// spirit at the address plane: eviction landed, but part of its
// write-back is still owed). Every proven embedder contact —
// a compaction's addressing, a pin, a recall — triggers this pass: it
// re-embeds exactly the missing messages (memory still holds their
// text), fills the gaps through memory.readdress (live addresses are
// never overwritten), and journals the ADDRESS amendment so the
// repair survives the power boundary. Restore's foreign-space
// degrade feeds the same door: vectors nulled at boot are re-owed in
// today's space. A faltering embedder stops the pass — the next
// contact resumes it.
// ONE pass in flight per machine, the #booted precedent (machine.ts):
// every contact joins the same memoized promise (ctx.repairing), so
// "one repair at a time" is not a flag anyone must set and clear in
// the right order — it is the only shape the code can express.
export function repair(ctx: Pick<CompactCtx, 'embedder' | 'memory' | 'journal' | 'on' | 'down' | 'repairing'>) {
    if (ctx.embedder === null || ctx.down()) return Promise.resolve();
    return (ctx.repairing ??= pay(ctx).finally(() => {
        ctx.repairing = null;
    }));
}

async function pay(ctx: Pick<CompactCtx, 'embedder' | 'memory' | 'journal' | 'on' | 'down' | 'repairing'>) {
    const embedder = ctx.embedder;
    if (embedder === null) return; // repair() guards this; the capture narrows the closures below
    const owed = ctx.memory.gaps();
    try {
        for (const { n, missing } of owed) {
            if (ctx.down()) return;
            const episode = ctx.memory.read(n);
            const vectors = await embedder.embedAll(missing.map((index: any) => messageText(episode[index])));
            const sparse = episode.map(() => null);
            missing.forEach((index: any, at: any) => {
                sparse[index] = vectors[at];
            });
            const { repaired, addresses } = ctx.memory.readdress(n, sparse);
            if (repaired > 0) {
                // the amendment rests packed like the EPISODE row it
                // amends; held int8 columns re-pack losslessly (their
                // max is ±127 by quantize's own construction)
                ctx.journal({ kind: ADDRESS, n, addresses: (addresses as any[]).map(pack), embedder: embedder.id });
                ctx.on('readdress', { n, messages: repaired, of: missing.length });
            }
            if (vectors.some((vector: any) => vector === null)) {
                ctx.on('embed-down', { op: 'repair', n, lost: vectors.filter((vector: any) => vector === null).length, of: missing.length });
                return; // the embedder faltered again — stop here, the next contact resumes
            }
        }
    } catch {
        ctx.on('embed-down', { op: 'repair' }); // a non-conforming embedder threw — same fault, same resumption
    }
}

// The swap — compaction's commit point. The prefix commits to memory
// whole under the number it was assigned at ITS birth, tagged with
// the agent that lived it (once lives interleave, commit order
// stops being the family chain — the lineage tag keeps it); then
// the context rebases IN PLACE — the seed (the model's own notes,
// a fresh message of the trajectory) takes the prefix's place at
// the top, the tail stays put with the coordinates it was born
// with. Same object, so nothing anywhere holds a stale context,
// and NOT a control-flow event: no burst is granted, nothing
// answers the seed; the driver's schedule does not know it
// happened.
export function swap(ctx: CompactCtx, agent: any) {
    const compacting = agent.compacting;
    ctx.memory.commit(compacting.episode, compacting.prefix, compacting.addresses, agent.id, compacting.seqs);
    // The seed-loss detector (§5): exact values the PRIOR notes
    // carried that the POST-SWAP WINDOW dropped (a notes restructure
    // that drops standing facts, a decision reversal that vanishes and
    // leaves the stale value answering). The
    // comparison reads the WHOLE window — new notes plus the verbatim
    // tail (lostValues above) — because a value still standing in the
    // tail is not lost, and a false alarm is worse than none: the reader
    // who has seen dust stops reading the one warning built to be read.
    // Supersessions still show up — that is honest noise, capped: the
    // reader sees "17:00 not carried" beside notes that say 10:00 and
    // moves on.
    const prior = compacting.prefix[0];
    // A prior seed is known by its META first — the mark the rebase
    // below stamps in structure; the SEED_MARK regex stays only as the
    // aging reader for windows resurrected from pre-note archives.
    const priorSeed =
        prior?.role === 'assistant' &&
        typeof prior.content === 'string' &&
        (prior.meta?.note?.kind === 'seed' || SEED_MARK.test(prior.content));
    let lost: any[] = [];
    if (compacting.seed && priorSeed) {
        const tail = agent.m.read().slice(compacting.cut).map(plainText).join('\n');
        lost = lostValues(prior.content, `${compacting.seed}\n${tail}`);
        if (lost.length > 0) ctx.on('seed-loss', { agent: agent.id, episode: compacting.episode, lost: lost.slice(0, 8) });
    }
    // The seed lands PURE — the model's own words and not one of the
    // machine's (CANON §6, total at this seam: machine prose in the
    // model's role breeds the mimicry cascade §6 names; the register
    // law in the projection text sheds what old notes still carry).
    // The seed's provenance
    // is META at its birth — structure, not prose (CANON §8): the note
    // rides the message and its MESSAGE record, and every classifier (the
    // look back, the prior-seed test above) reads the field. The episode
    // number is WHEN, never an address — recall stays meaning-addressed.
    // An empty seed that survived the §2 retry lands NO message at all:
    // the window just moves, and the loss is SAID (§5) through the same
    // machine channel as everything the machine tells the model.
    agent.m.rebase(
        compacting.seed || null,
        compacting.cut,
        compacting.seed ? { note: { kind: 'seed', episode: compacting.episode } } : null,
    );
    // What the machine must SAY about this crossing — a dropped value,
    // a projection that returned empty twice — is the machine's line,
    // and the machine's lines to the model ride the REQUEST, ephemeral
    // and USER-tagged (§6; the pin and the sentry are the precedent),
    // never the seed's mouth. The swap QUEUES a note here; the crossing
    // reflex (machine/pin.ts crossingNote) rides the whole queue on the
    // next bare world line, so two compactions before a world line lose
    // nothing. The queue crosses power-off on the PARK record (like
    // `answered` — §10 growth), and it is BOUNDED: past eight pending
    // notes the oldest folds into a counter the rider itself reports —
    // the drop is counted and said (§5), and the journal keeps every
    // EPISODE record and seed-loss event regardless.
    if (!compacting.seed || lost.length > 0 || compacting.cutSeed) {
        const note = !compacting.seed
            ? { episode: compacting.episode, kind: 'empty' }
            : compacting.cutSeed
              ? { episode: compacting.episode, kind: 'cut' } // §2's honest stop, said: the notes end mid-line
              : { episode: compacting.episode, kind: 'loss', lost: lost.slice(0, 8), more: lost.length > 8 };
        const crossing = (agent.crossing ??= { notes: [], dropped: 0 });
        crossing.notes.push(note);
        if (crossing.notes.length > 8) {
            crossing.notes.shift();
            crossing.dropped++;
        }
    }
    // The compaction on the journal is a CURSOR, not a copy (CANON §8):
    // the segment's coordinates and the window standing after the
    // swap — the messages themselves rode the WAL when they were
    // lived, the seed a moment ago via the rebase tap. Journaled
    // after the rebase so the window is the post-swap context;
    // the append chain keeps every MESSAGE ahead of it. skill and
    // model complete the declared derivation key (CANON §4): the
    // row on the journal IS the realisation table's row.
    ctx.journal({
        kind: EPISODE,
        n: compacting.episode,
        by: agent.id,
        seqs: compacting.seqs,
        // the address plane rests PACKED (core/vector pack — int8 in
        // base64, ~7× lighter than the float JSON it replaces): the
        // addresses were the journal's dominant weight, and cosine is
        // scale-invariant so recall ranks identically over the packed
        // form; replay unpacks (restore.ts), old float rows keep
        // replaying forever (the eternity law)
        addresses: compacting.addresses.map(pack),
        window: agent.m.seqs(),
        skill: compacting.skill,
        model: compacting.model,
        system: compacting.system, // the key's fourth coordinate (§4) — absent on old rows, the old key form
        ...(compacting.cutSeed ? { cut: true } : {}), // §2's honest stop on the journal: restore never realises a truncated seed
        embedder: ctx.embedder?.id ?? null,
    });
    // The realisation rows carry their episode so retraction reaches
    // them (§10 — machine/door-recall.ts drops the rows of a retracted
    // n). A CUT seed never enters: a truncated projection must not
    // replay as the paid answer.
    if (compacting.seed && !compacting.cutSeed) {
        ctx.realisations.set(compacting.key, { seed: compacting.seed, n: compacting.episode });
        if (compacting.adoptKey) ctx.adoptions.set(compacting.adoptKey, { seed: compacting.seed, n: compacting.episode });
    }
    // Bloat is SAID, never trimmed (§5): a seed past half the compaction
    // threshold means the notes are eating the window the compaction
    // exists to free — the projection text owns the diet,
    // the machine owns the honesty.
    const girth = ctx.meter.tokens(compacting.seed ?? '');
    if (girth > (ctx.policy.COMPACT_THRESHOLD ?? 4000) / 2) {
        ctx.on('seed-bloat', { agent: agent.id, episode: compacting.episode, tokens: girth });
    }
    agent.compacting = null;
    ctx.on('begin', {
        agent: agent.id,
        episode: agent.episode,
        size: agent.m.size,
        episodes: ctx.memory.count,
    });
}
