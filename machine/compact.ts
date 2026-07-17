import { dressLetters } from './crossing.ts';

// Floor 1 — compaction: the checkpoint behind the live cursor.
//
// The base's CAPACITY tension: M is finite and no operation clears
// it. compaction resolves it by completing an episode, not erasing it — and it
// is data-plane only: it rewrites the context and never touches control
// flow. The agent is one and continuous; behind its cursor a checkpoint
// boundary advances; an episode is the stretch of log between
// checkpoints. The number of bursts, what prompts each burst, who may
// preempt — all identical with and without compaction. A summary must
// carry zero illocutionary force — position (never the last message),
// turn (no burst granted at the seam) and wording (past tense) all keep
// it force-free, and what enforces that is mechanics, not phrasing:
// a summary handed any of the three executes as an order.
//
// The mechanics, per docs/CONCEPT.md §6 (bulk transport is verbatim
// underneath; transformation is a skill): the seam has two ranges. The
// far past crosses as a projection — a summary written by the model
// itself, landing ONCE at the TOP of the fresh context, in the model's
// own role (its own working notes, and the model's writing needs no
// author label). The near past crosses VERBATIM — the tail after the
// cut is copied bit-for-bit, so recent actions keep their machine form
// (tool_use/tool_result pairs), whose done-ness the model trusts as it
// never trusts prose. Notes above, live conversation below: the summary
// is background, and nothing ever answers it.
//
// The cut (see cut() below) is where the seam may land, and it never
// divides an open exchange: input is never compacted away unanswered — the
// generalization of the mail rule — and results never part from their
// calls. This single invariant is what lets compaction stay out of control
// flow: after a compaction the next burst happens for the same reason any
// burst happens — unanswered input is present, and it is present
// verbatim, in the tail.
//
// The projection instruction is S-register material — protocol, not
// content. It is delivered as an EPHEMERAL block in the request only and
// never lands on any log. (An API bend: without a trailing user block the
// model would prefill-continue its own last message instead of writing
// the seed.) The projection burst reads the departing prefix whole
// (reading is free — the ratchet) and runs off the log: under the same
// system prompt, without tools, never preempted. The prefix is NEVER
// mutated — no funeral rites land on it, so a memory episode is the
// stretch exactly as lived. When to compact, and whether the projection
// runs in the background (the assembled machine's way — see
// machine/compacting.ts) or inline (the two-floor demo's), is the caller's
// policy.
//
// stop divides M into messages; compaction divides the machine's trajectory
// into episodes.  message : episode = episode : trajectory.  In
// dynamical terms compaction is a dissipation event: the projection contracts
// the compacted prefix onto one seed, irreversibly. Whatever the seed omits
// survives only in memory — generations under irreversible loss, the
// machine's name working literally (Muller's ratchet).

// The projection text is the machine's first skill — a boot-volume
// record (boot/compact.md, read by machine/boot.ts), bound in the
// registry at boot under the name 'compact', an artifact like any
// other: versionable, readable, on the record. No prompt text lives
// in code: the file is the source, its head carries the SOURCE
// identity (metadata.identity, CANON §4 — bump on ANY edit of the
// file; the registry's own version counts REBINDS within one life
// and cannot carry this), and machine/boot.ts reads both out as
// PROJECTION / PROJECTION_ID.
//
// The text asks for a SUMMARY and nothing but: past tense, description
// only. No "next step" — the next step is visible in the verbatim tail,
// not narrated; a summary that points at actions is an order wearing a
// summary's clothes, and orders get executed twice.
//
// The fact rules the text encodes: a note that names a fact's CATEGORY
// without its VALUE reads as knowledge already held and gets completed
// from priors — so exact values or silence; and a re-condensed note
// loses its numbers at the second hop — so notes carry forward
// verbatim, never re-summarized. Notes are a WORKING SET, not an
// archive: a fact already recorded in the registry may carry as one
// line, name AND current value; a fact not on the record carries word
// for word. The notes close on the dialogue's standing state (what the
// user last asked or was given — description, still zero force), and
// they wear no headers: the machine's bookkeeping is never a fact
// (the seed lands pure; the machine's own lines ride the crossing
// note, §6).

// The voluntary compaction door — the machine's own operation in the frozen
// descriptor table. Calling it never loads the projection text: it
// requests the compaction transport at this boundary — compaction's executor is the
// machine, as the model is for loaded text and the computer is for
// #! code. The projection stays a registry artifact ('compact', bound
// at boot): lookup reads it, record iterates it, this operation runs it.
export const compactTool = Object.freeze({
    name: 'compact',
    description:
        'Compact now: the conversation up to this boundary commits to memory whole ' +
        'and a summary takes its place; the recent exchange stays verbatim and ' +
        'work continues uninterrupted. The compaction policy also fires this on its ' +
        'own past the threshold.',
    input_schema: { type: 'object', properties: {} },
});

// The cut: the largest index k such that compacting M[0..k) divides no open
// exchange. Two rules, walked back from the end until both hold:
//
//   (a) input is never compacted away unanswered — if the prefix would end
//       with a user message not yet consumed by a burst, the cut recedes
//       past it (the generalization of "mail is never compacted unread");
//   (b) results never part from their calls — the tail never begins with
//       tool_results whose tool_use sits in the prefix (semantically the
//       tail would answer a question that no longer exists; mechanically
//       the API refuses orphan results).
//
// And deliberately NO rule about pointers: the cut moves no addresses.
// A message's address is its trajectory coordinate (seq), assigned at
// append and carried verbatim across the seam — an episode is a range
// of the trajectory, so re-segmenting it cannot strand a pointer. (An
// earlier form addressed by episode:index and needed a third rule
// pinning bind sites out of the tail — the classic tell of addressing
// by segment in a log whose segmentation is decided late. The
// foundation fix removed the rule, not the symptom.)
//
// Returns 0 when the whole context is one open exchange — nothing
// compactable yet; the caller waits for a quieter boundary.
export function cut(messages: any) {
    let k = messages.length;
    while (k > 0) {
        const last = messages[k - 1];
        const next = messages[k];
        if (last.role === 'user' && next?.role !== 'assistant') {
            k--; // rule (a): unanswered input stays in the tail
            continue;
        }
        if (next?.role === 'user' && hasToolResult(next)) {
            k--; // rule (b): the results ride with their calls
            continue;
        }
        break;
    }
    return k;
}

function hasToolResult(message: any) {
    return Array.isArray(message.content) && message.content.some((block: any) => block.type === 'tool_result');
}

// The projection: one burst over the departing prefix, returning the
// seed text WITH its stop — a projection the budget cut is not an
// accepted write-back (CANON §2's honest stop), and only the caller can
// act on that (retry, name the truncation). Pure transport plus one
// skill — the caller owns everything stateful: choosing the cut,
// committing the prefix to memory, and assembling the fresh context as
// [seed] + tail-verbatim (the seed in the 'assistant' role — the
// model's own notes; same-author neighbours merge at the wire, so a
// tail that begins mid-thought continues seamlessly under the notes).
export async function compact(model: any, prefix: any, onToken: any, system: any, projection: any, blobs: any = undefined) {
    // The projection reads the prefix exactly as the burst would — each
    // letter under its provenance header (crossing.ts
    // dressLetters), so the seed keeps who-said-what straight.
    const message = await model.complete([...dressLetters(prefix), { role: 'user', content: projection }], {
        system,
        onToken,
        blobs, // the projection re-sees the prefix's media, refs rehydrated at the wire
    });
    const seed = message.content
        .filter((block: any) => block.type === 'text')
        .map((block: any) => block.text)
        .join('');
    return { seed, stop: message.stop_reason ?? null };
}
